import { GoneException, Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
    PASSWORD_RESET_TTL_SECONDS,
    RESET_LINK_INVALID,
    RESET_PATH,
} from '@common/enums/auth';
import { PASSWORD_RESET_KEY_PREFIX } from '@common/enums/cache';
import { MAILER, type Mailer } from '@common/mail';
import { UsersService } from '@core/users/users.service';
import type { SessionUser } from '@core/users/dto';
import { AUDIT_ACTIONS, AUDIT_TARGETS } from '@core/audit/audit-actions';
import {
    actorOf,
    ANONYMOUS_ACTOR,
    AuditService,
} from '@core/audit/audit.service';
import { AuthService } from './auth.service';
import { OneTimeTokenService } from './one-time-token.service';
import { resetMail } from './recovery-mail';
import type { AuthResponse } from './types/auth.types';

interface ResetGrant {
    userId: string;
    version: number;
    expiresAt: string;
}

@Injectable()
export class PasswordResetService {
    private readonly logger = new Logger(PasswordResetService.name);

    constructor(
        private readonly users: UsersService,
        private readonly auth: AuthService,
        private readonly tokens: OneTimeTokenService,
        private readonly config: ConfigService,
        @Inject(MAILER) private readonly mailer: Mailer,
        private readonly audit: AuditService,
    ) {}

    request(email: string): void {
        void this.dispatch(email).catch((error: Error) =>
            this.logger.error(`Reset mail failed: ${error.message}`),
        );
    }

    async dispatch(email: string): Promise<void> {
        const account = await this.users.findByEmail(email);
        if (!account) return;

        const grant: ResetGrant = {
            userId: account.id,
            version: account.sessionVersion,
            expiresAt: new Date(
                Date.now() + PASSWORD_RESET_TTL_SECONDS * 1000,
            ).toISOString(),
        };
        const token = await this.tokens.issue(
            PASSWORD_RESET_KEY_PREFIX,
            grant,
            PASSWORD_RESET_TTL_SECONDS,
        );
        const link = `${this.config.get<string>('FRONTEND_URL')}${RESET_PATH}/${token}`;
        await this.mailer.send(resetMail(account.email, link));
        await this.audit.record({
            action: AUDIT_ACTIONS.passwordResetRequested,
            actor: ANONYMOUS_ACTOR,
            target: { type: AUDIT_TARGETS.user, id: account.id },
        });
    }

    async status(token: string): Promise<{ expiresAt: string; email: string }> {
        const { grant, holder } = await this.verified(
            await this.tokens.peek<ResetGrant>(
                PASSWORD_RESET_KEY_PREFIX,
                token,
            ),
        );
        return { expiresAt: grant.expiresAt, email: holder.email };
    }

    async confirm(token: string, password: string): Promise<AuthResponse> {
        const grant = await this.tokens.consume<ResetGrant>(
            PASSWORD_RESET_KEY_PREFIX,
            token,
        );
        const { holder } = await this.verified(grant);
        const updated = await this.users.resetPassword(holder, password);
        await this.audit.record({
            action: AUDIT_ACTIONS.passwordResetCompleted,
            actor: actorOf(updated),
            target: { type: AUDIT_TARGETS.user, id: updated.id },
        });
        return this.auth.issue(updated);
    }

    private async verified(
        grant: ResetGrant | null,
    ): Promise<{ grant: ResetGrant; holder: SessionUser }> {
        const holder = grant && (await this.users.findForSession(grant.userId));
        if (!grant || !holder || holder.sessionVersion !== grant.version) {
            throw new GoneException(RESET_LINK_INVALID);
        }
        return { grant, holder };
    }
}
