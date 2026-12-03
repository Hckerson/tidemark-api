import { GoneException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { CacheService } from '@common/cache/cache.service';
import type { Mailer, MailMessage } from '@common/mail';
import type { ReadinessService } from '@common/observability/readiness.service';
import type { UsersService } from '@core/users/users.service';
import type { AuditService } from '@core/audit/audit.service';
import type { AuthService } from './auth.service';
import { OneTimeTokenService } from './one-time-token.service';
import { PasswordResetService } from './password-reset.service';

const account = {
    id: 'usr_1',
    email: 'ada@example.com',
    fullName: 'Ada',
    sessionVersion: 0,
};

const setup = () => {
    const holder = { ...account };
    const sent: MailMessage[] = [];
    const resetPassword = jest.fn(() => {
        holder.sessionVersion += 1;
        return Promise.resolve(holder);
    });
    const users = {
        findByEmail: jest.fn((email: string) =>
            Promise.resolve(email === holder.email ? holder : null),
        ),
        findForSession: jest.fn(() => Promise.resolve(holder)),
        resetPassword,
    } as unknown as UsersService;
    const auth = {
        issue: jest.fn(() => ({ user: {}, accessToken: 'new.jwt' })),
    } as unknown as AuthService;
    const config = {
        get: (key: string) =>
            key === 'FRONTEND_URL' ? 'http://app.test' : undefined,
    } as unknown as ConfigService;
    const readiness = { register: jest.fn() } as unknown as ReadinessService;
    const tokens = new OneTimeTokenService(new CacheService(config, readiness));
    const mailer: Mailer = {
        send: (message) => {
            sent.push(message);
            return Promise.resolve();
        },
    };
    const resets = new PasswordResetService(
        users,
        auth,
        tokens,
        config,
        mailer,
        { record: jest.fn() } as unknown as AuditService,
    );
    const tokenFrom = () =>
        sent.at(-1)?.text.match(/\/auth\/reset\/([\w-]+)/)?.[1] ?? '';
    return { resets, resetPassword, sent, tokenFrom };
};

describe('PasswordResetService', () => {
    it('mails a one-hour reset link to a known email', async () => {
        const { resets, sent, tokenFrom } = setup();

        await resets.dispatch(account.email);

        expect(sent).toHaveLength(1);
        expect(sent[0].to).toBe(account.email);
        expect(sent[0].text).toContain('http://app.test/auth/reset/');
        expect(sent[0].text).toContain('1 hour');
        await expect(resets.status(tokenFrom())).resolves.toMatchObject({
            email: account.email,
        });
    });

    it('sends nothing for an unknown email, and says nothing about it', async () => {
        const { resets, sent } = setup();

        await expect(resets.dispatch('nobody@example.com')).resolves.toBe(
            undefined,
        );
        expect(sent).toHaveLength(0);
    });

    it('sets the password, ends other sessions and signs in once', async () => {
        const { resets, resetPassword, tokenFrom } = setup();
        await resets.dispatch(account.email);
        const token = tokenFrom();

        await expect(resets.confirm(token, 'new-password')).resolves.toEqual({
            user: {},
            accessToken: 'new.jwt',
        });
        expect(resetPassword).toHaveBeenCalledTimes(1);
        await expect(resets.confirm(token, 'again')).rejects.toBeInstanceOf(
            GoneException,
        );
    });

    it('kills older reset links once a reset has gone through', async () => {
        const { resets, tokenFrom } = setup();
        await resets.dispatch(account.email);
        const older = tokenFrom();
        await resets.dispatch(account.email);
        await resets.confirm(tokenFrom(), 'new-password');

        await expect(resets.status(older)).rejects.toBeInstanceOf(
            GoneException,
        );
    });

    it('refuses an unknown token', async () => {
        const { resets } = setup();
        await expect(resets.status('made-up')).rejects.toBeInstanceOf(
            GoneException,
        );
    });
});
