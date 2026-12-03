import { ConflictException, GoneException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { CacheService } from '@common/cache/cache.service';
import type { Mailer, MailMessage } from '@common/mail';
import type { ReadinessService } from '@common/observability/readiness.service';
import type { UsersService } from '@core/users/users.service';
import type { AuditService } from '@core/audit/audit.service';
import { EmailVerificationService } from './email-verification.service';
import { OneTimeTokenService } from './one-time-token.service';

const setup = () => {
    const account = {
        id: 'usr_1',
        email: 'ada@example.com',
        emailVerifiedAt: null as Date | null,
        status: 'PENDING' as string,
    };
    const sent: MailMessage[] = [];
    const markEmailVerified = jest.fn(() => {
        account.emailVerifiedAt = new Date('2026-12-02T12:00:00Z');
        return Promise.resolve(account);
    });
    const users = {
        findForSession: jest.fn(() => Promise.resolve(account)),
        markEmailVerified,
        changeUnverifiedEmail: jest.fn((_id: string, email: string) => {
            account.email = email;
            return Promise.resolve(account);
        }),
    } as unknown as UsersService;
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
    const verification = new EmailVerificationService(
        users,
        tokens,
        config,
        mailer,
        { record: jest.fn() } as unknown as AuditService,
    );
    const tokenFrom = () =>
        sent.at(-1)?.text.match(/\/auth\/verify\/([\w-]+)/)?.[1] ?? '';
    return { verification, account, sent, tokenFrom, markEmailVerified };
};

describe('EmailVerificationService', () => {
    it('mails a verify link and marks the email verified from it', async () => {
        const { verification, account, sent, tokenFrom } = setup();

        await verification.send({ userId: account.id, email: account.email });
        expect(sent[0].text).toContain('http://app.test/auth/verify/');

        const result = await verification.confirm(tokenFrom());
        expect(result.alreadyVerified).toBe(false);
        expect(account.emailVerifiedAt).not.toBeNull();
    });

    it('says an already verified email is verified rather than failing', async () => {
        const { verification, account, tokenFrom, markEmailVerified } = setup();
        await verification.send({ userId: account.id, email: account.email });
        await verification.send({ userId: account.id, email: account.email });
        const second = tokenFrom();
        account.emailVerifiedAt = new Date();

        await expect(verification.confirm(second)).resolves.toMatchObject({
            alreadyVerified: true,
        });
        expect(markEmailVerified).not.toHaveBeenCalled();
    });

    it('refuses a used or unknown link', async () => {
        const { verification, account, tokenFrom } = setup();
        await verification.send({ userId: account.id, email: account.email });
        const token = tokenFrom();
        await verification.confirm(token);

        await expect(verification.confirm(token)).rejects.toBeInstanceOf(
            GoneException,
        );
        await expect(verification.confirm('made-up')).rejects.toBeInstanceOf(
            GoneException,
        );
    });

    it('refuses a link sent to an address the account no longer uses', async () => {
        const { verification, account, tokenFrom } = setup();
        await verification.send({ userId: account.id, email: account.email });
        account.email = 'new@example.com';

        await expect(verification.confirm(tokenFrom())).rejects.toBeInstanceOf(
            GoneException,
        );
    });

    it('refuses a resend once the email is verified', async () => {
        const { verification, account } = setup();
        account.emailVerifiedAt = new Date();

        await expect(verification.resend(account.id)).rejects.toBeInstanceOf(
            ConflictException,
        );
    });

    describe('correcting a mistyped address', () => {
        const caller = {
            id: 'usr_1',
            email: 'ada@example.com',
            name: 'Ada',
            role: 'USER',
        } as never;

        it('moves the address, mails the new one and kills the old link', async () => {
            const { verification, account, sent, tokenFrom } = setup();
            await verification.send({
                userId: account.id,
                email: account.email,
            });
            const oldLink = tokenFrom();

            await verification.changeAddress(caller, ' Ada.L@Example.com ');

            expect(account.email).toBe('ada.l@example.com');
            expect(sent.at(-1)?.to).toBe('ada.l@example.com');
            await expect(verification.confirm(oldLink)).rejects.toBeInstanceOf(
                GoneException,
            );
            await expect(
                verification.confirm(tokenFrom()),
            ).resolves.toMatchObject({ alreadyVerified: false });
        });

        it('refuses once the email is verified', async () => {
            const { verification, account } = setup();
            account.emailVerifiedAt = new Date();

            await expect(
                verification.changeAddress(caller, 'other@example.com'),
            ).rejects.toBeInstanceOf(ConflictException);
        });

        it('refuses an account that is not pending', async () => {
            const { verification, account } = setup();
            account.status = 'ACTIVE';

            await expect(
                verification.changeAddress(caller, 'other@example.com'),
            ).rejects.toBeInstanceOf(ConflictException);
        });
    });
});
