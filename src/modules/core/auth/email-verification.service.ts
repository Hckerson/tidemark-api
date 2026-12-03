import {
    ConflictException,
    GoneException,
    Inject,
    Injectable,
    Logger,
    NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
    EMAIL_ALREADY_VERIFIED,
    EMAIL_CHANGE_UNVERIFIED_ONLY,
    EMAIL_VERIFICATION_TTL_SECONDS,
    USER_NOT_FOUND,
    VERIFY_LINK_INVALID,
    VERIFY_PATH,
} from '@common/enums/auth';
import { EMAIL_VERIFICATION_KEY_PREFIX } from '@common/enums/cache';
import { MAILER, type Mailer } from '@common/mail';
import { UserAccountStatus } from 'generated/prisma/enums';
import type { AuthUser } from '@common/security';
import { UsersService } from '@core/users/users.service';
import type { SessionUser } from '@core/users/dto';
import { AUDIT_ACTIONS, AUDIT_TARGETS } from '@core/audit/audit-actions';
import { actorOf, AuditService } from '@core/audit/audit.service';
import { OneTimeTokenService } from './one-time-token.service';
import { verifyMail } from './recovery-mail';

interface VerifyGrant {
    userId: string;
    email: string;
}

export interface VerificationResult {
    emailVerifiedAt: Date;
    alreadyVerified: boolean;
}

@Injectable()
export class EmailVerificationService {
    private readonly logger = new Logger(EmailVerificationService.name);

    constructor(
        private readonly users: UsersService,
        private readonly tokens: OneTimeTokenService,
        private readonly config: ConfigService,
        @Inject(MAILER) private readonly mailer: Mailer,
        private readonly audit: AuditService,
    ) {}

    sendLater(account: VerifyGrant): void {
        void this.send(account).catch((error: Error) =>
            this.logger.error(`Verification mail failed: ${error.message}`),
        );
    }

    async send(account: VerifyGrant): Promise<void> {
        const token = await this.tokens.issue(
            EMAIL_VERIFICATION_KEY_PREFIX,
            account,
            EMAIL_VERIFICATION_TTL_SECONDS,
        );
        const link = `${this.config.get<string>('FRONTEND_URL')}${VERIFY_PATH}/${token}`;
        await this.mailer.send(verifyMail(account.email, link));
    }

    async resend(userId: string): Promise<void> {
        const account = await this.users.findForSession(userId);
        if (!account) throw new NotFoundException(USER_NOT_FOUND);
        if (account.emailVerifiedAt) {
            throw new ConflictException(EMAIL_ALREADY_VERIFIED);
        }
        await this.send({ userId: account.id, email: account.email });
    }

    async changeAddress(caller: AuthUser, email: string): Promise<SessionUser> {
        const account = await this.users.findForSession(caller.id);
        if (!account) throw new NotFoundException(USER_NOT_FOUND);
        if (
            account.emailVerifiedAt ||
            account.status !== UserAccountStatus.PENDING
        ) {
            throw new ConflictException(EMAIL_CHANGE_UNVERIFIED_ONLY);
        }

        const address = email.trim().toLowerCase();
        if (address === account.email) {
            await this.send({ userId: account.id, email: address });
            return account;
        }

        const changed = await this.users.changeUnverifiedEmail(
            account.id,
            address,
        );
        await this.audit.record({
            action: AUDIT_ACTIONS.emailChanged,
            actor: actorOf(caller),
            target: { type: AUDIT_TARGETS.user, id: account.id },
            before: { email: account.email },
            after: { email: address },
        });
        await this.send({ userId: changed.id, email: changed.email });
        return changed;
    }

    async confirm(token: string): Promise<VerificationResult> {
        const grant = await this.tokens.consume<VerifyGrant>(
            EMAIL_VERIFICATION_KEY_PREFIX,
            token,
        );
        const account =
            grant && (await this.users.findForSession(grant.userId));
        if (!account || account.email !== grant?.email) {
            throw new GoneException(VERIFY_LINK_INVALID);
        }
        if (account.emailVerifiedAt) {
            return {
                emailVerifiedAt: account.emailVerifiedAt,
                alreadyVerified: true,
            };
        }

        const verified = await this.users.markEmailVerified(account);
        await this.audit.record({
            action: AUDIT_ACTIONS.emailVerified,
            actor: actorOf(verified),
            target: { type: AUDIT_TARGETS.user, id: verified.id },
            after: { email: verified.email },
        });
        return {
            emailVerifiedAt: verified.emailVerifiedAt ?? new Date(),
            alreadyVerified: false,
        };
    }
}
