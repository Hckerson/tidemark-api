import { HttpStatus } from '@nestjs/common';
import request from 'supertest';
import { PasswordUtil } from '@lib/password';
import { bootTestApp, type TestAppContext } from '../apitest';

const SECRET = 'correct-horse-battery';
const EMAIL = 'ada@example.com';

describe('Sign-out revokes the token (e2e)', () => {
    let ctx: TestAppContext;

    const signIn = async () => {
        const response = await request(ctx.httpServer)
            .post('/api/auth/login')
            .send({ email: EMAIL, password: SECRET })
            .expect(HttpStatus.OK);
        return (response.body as { data: { accessToken: string } }).data
            .accessToken;
    };

    const me = (token: string) =>
        request(ctx.httpServer)
            .get('/api/users/me')
            .set('Authorization', `Bearer ${token}`);

    const logout = (token?: string) => {
        const call = request(ctx.httpServer).post('/api/auth/logout');
        return token ? call.set('Authorization', `Bearer ${token}`) : call;
    };

    beforeAll(async () => {
        ctx = await bootTestApp({ inMemory: true });
        ctx.userRepo?.seed({
            fullName: 'Ada Lovelace',
            email: EMAIL,
            passwordHash: await PasswordUtil.hash(SECRET),
        });
    });

    afterAll(async () => {
        await ctx?.close();
    });

    it('refuses the signed-out token and keeps other sessions signed in', async () => {
        const laptop = await signIn();
        const phone = await signIn();
        expect(laptop).not.toBe(phone);

        await me(laptop).expect(HttpStatus.OK);
        await logout(laptop).expect(HttpStatus.NO_CONTENT);

        await me(laptop).expect(HttpStatus.UNAUTHORIZED);
        await logout(laptop).expect(HttpStatus.UNAUTHORIZED);
        await me(phone).expect(HttpStatus.OK);
    });

    it('swaps a token for a fresh one and retires the old one', async () => {
        const old = await signIn();
        const refreshed = await request(ctx.httpServer)
            .post('/api/auth/refresh')
            .set('Authorization', `Bearer ${old}`)
            .expect(HttpStatus.OK);
        const fresh = (refreshed.body as { data: { accessToken: string } }).data
            .accessToken;

        await me(fresh).expect(HttpStatus.OK);
        await me(old).expect(HttpStatus.UNAUTHORIZED);
    });

    it('refuses a sign-out without a token', async () => {
        await logout().expect(HttpStatus.UNAUTHORIZED);
    });
});
