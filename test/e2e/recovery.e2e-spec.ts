import { HttpStatus } from '@nestjs/common';
import request from 'supertest';
import { UserAccountStatus } from 'generated/prisma/enums';
import { PasswordUtil } from '@lib/password';
import {
    EMAIL_ALREADY_VERIFIED,
    RESET_LINK_INVALID,
    RESET_PATH,
    VERIFY_PATH,
} from '@common/enums/auth';
import { bootTestApp, type TestAppContext } from '../apitest';

const OLD_SECRET = 'correct-horse-battery';
const NEW_SECRET = 'staple-battery-horse';

interface Envelope<T> {
    data: T;
    message: string;
    errors?: Record<string, string[]>;
}

interface Account {
    status: UserAccountStatus;
    emailVerifiedAt: string | null;
}

const bodyOf = <T>(response: request.Response) => response.body as Envelope<T>;

describe('Password reset and email verification (e2e)', () => {
    let ctx: TestAppContext;

    const http = () => request(ctx.httpServer);
    const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
    const signIn = (email: string, password: string) =>
        http().post('/api/auth/login').send({ email, password });
    const tokenOf = (response: request.Response) =>
        (response.body as Envelope<{ accessToken: string }>).data.accessToken;

    beforeAll(async () => {
        ctx = await bootTestApp({ inMemory: true });
    });

    afterAll(async () => {
        await ctx?.close();
    });

    it('verifies a new account from the emailed link', async () => {
        const email = 'grace@example.com';
        const registered = await http()
            .post('/api/auth/register')
            .send({
                fullName: 'Grace',
                email,
                password: OLD_SECRET,
                termsVersion: '2026-12-01',
            })
            .expect(HttpStatus.CREATED);
        const session = tokenOf(registered);
        const userId = (registered.body as Envelope<{ user: { id: string } }>)
            .data.user.id;
        expect(ctx.userRepo?.byId(userId)).toMatchObject({
            termsVersion: '2026-12-01',
        });
        const noTerms = await http()
            .post('/api/auth/register')
            .send({
                fullName: 'No Terms',
                email: 'nt@example.com',
                password: OLD_SECRET,
            })
            .expect(HttpStatus.UNPROCESSABLE_ENTITY);
        expect(bodyOf<unknown>(noTerms).errors).toHaveProperty('termsVersion');

        const pending = await http()
            .get('/api/users/me')
            .set(bearer(session))
            .expect(HttpStatus.OK);
        expect(bodyOf<Account>(pending).data).toMatchObject({
            status: UserAccountStatus.PENDING,
            emailVerifiedAt: null,
        });

        await http()
            .post('/api/auth/verify-email/resend')
            .set(bearer(session))
            .expect(HttpStatus.ACCEPTED);

        const token = await ctx.mail.linkTo(email, VERIFY_PATH);
        const confirmed = await http()
            .post(`/api/auth/verify-email/${token}`)
            .expect(HttpStatus.OK);
        expect(bodyOf<unknown>(confirmed).data).toMatchObject({
            alreadyVerified: false,
        });

        const active = await http().get('/api/users/me').set(bearer(session));
        expect(bodyOf<Account>(active).data.status).toBe(
            UserAccountStatus.ACTIVE,
        );
        expect(bodyOf<Account>(active).data.emailVerifiedAt).not.toBeNull();

        await http()
            .post(`/api/auth/verify-email/${token}`)
            .expect(HttpStatus.GONE);
        const resend = await http()
            .post('/api/auth/verify-email/resend')
            .set(bearer(session))
            .expect(HttpStatus.CONFLICT);
        expect(bodyOf<unknown>(resend).message).toBe(EMAIL_ALREADY_VERIFIED);
    });

    it('corrects a mistyped address before verification', async () => {
        const typo = 'lin@exmaple.com';
        const fixed = 'lin@example.com';
        const registered = await http()
            .post('/api/auth/register')
            .send({
                fullName: 'Lin',
                email: typo,
                password: OLD_SECRET,
                termsVersion: '2026-12-01',
            })
            .expect(HttpStatus.CREATED);
        const oldLink = await ctx.mail.linkTo(typo, VERIFY_PATH);

        const changed = await http()
            .patch('/api/auth/verify-email/address')
            .set(bearer(tokenOf(registered)))
            .send({ email: fixed })
            .expect(HttpStatus.OK);
        const session = tokenOf(changed);
        expect(
            bodyOf<{ user: { email: string } }>(changed).data.user.email,
        ).toBe(fixed);

        await http()
            .post(`/api/auth/verify-email/${oldLink}`)
            .expect(HttpStatus.GONE);
        const newLink = await ctx.mail.linkTo(fixed, VERIFY_PATH);
        await http()
            .post(`/api/auth/verify-email/${newLink}`)
            .expect(HttpStatus.OK);

        await http()
            .patch('/api/auth/verify-email/address')
            .set(bearer(session))
            .send({ email: 'again@example.com' })
            .expect(HttpStatus.CONFLICT);
        expect(
            ctx.tenancy?.audit.find((e) => e.action === 'auth.email_changed'),
        ).toMatchObject({ before: { email: typo }, after: { email: fixed } });
    });

    it('refuses a resend without a session', async () => {
        await http()
            .post('/api/auth/verify-email/resend')
            .expect(HttpStatus.UNAUTHORIZED);
    });

    it('resets a password, ending every other session', async () => {
        const email = 'ada@example.com';
        ctx.userRepo?.seed({
            fullName: 'Ada',
            email,
            passwordHash: await PasswordUtil.hash(OLD_SECRET),
        });
        const laptop = tokenOf(
            await signIn(email, OLD_SECRET).expect(HttpStatus.OK),
        );

        await http()
            .post('/api/auth/password-reset')
            .send({ email })
            .expect(HttpStatus.ACCEPTED);
        const token = await ctx.mail.linkTo(email, RESET_PATH);

        await http()
            .get(`/api/auth/password-reset/${token}`)
            .expect(HttpStatus.OK);
        const reset = await http()
            .post(`/api/auth/password-reset/${token}`)
            .send({ password: NEW_SECRET })
            .expect(HttpStatus.OK);
        const fresh = tokenOf(reset);

        await http()
            .get('/api/users/me')
            .set(bearer(laptop))
            .expect(HttpStatus.UNAUTHORIZED);
        await http()
            .get('/api/users/me')
            .set(bearer(fresh))
            .expect(HttpStatus.OK);
        await signIn(email, OLD_SECRET).expect(HttpStatus.UNAUTHORIZED);
        await signIn(email, NEW_SECRET).expect(HttpStatus.OK);

        const reused = await http()
            .post(`/api/auth/password-reset/${token}`)
            .send({ password: OLD_SECRET })
            .expect(HttpStatus.GONE);
        expect(bodyOf<unknown>(reused).message).toBe(RESET_LINK_INVALID);
    });

    it('answers an unknown email exactly like a known one', async () => {
        const before = ctx.mail.sent.length;
        const response = await http()
            .post('/api/auth/password-reset')
            .send({ email: 'nobody@example.com' })
            .expect(HttpStatus.ACCEPTED);

        expect(bodyOf<unknown>(response).data).toEqual({ accepted: true });
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(ctx.mail.sent.length).toBe(before);
    });

    it('rejects a weak new password with field errors', async () => {
        const response = await http()
            .post('/api/auth/password-reset/anything')
            .send({ password: 'short' })
            .expect(HttpStatus.UNPROCESSABLE_ENTITY);
        expect(bodyOf<unknown>(response).errors).toHaveProperty('password');
    });

    it('rate-limits reset requests', async () => {
        const ask = () =>
            http()
                .post('/api/auth/password-reset')
                .send({ email: 'x@example.com' });
        await ask();
        const statuses = [(await ask()).status, (await ask()).status];
        expect(statuses).toContain(HttpStatus.TOO_MANY_REQUESTS);
    });
});
