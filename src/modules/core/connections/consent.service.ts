import { randomUUID } from 'node:crypto';
import {
    BadRequestException,
    ConflictException,
    ForbiddenException,
    Injectable,
    Logger,
    NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ConnectionStatus } from 'generated/prisma/enums';
import { CacheService } from '@common/cache/cache.service';
import {
    ATTEMPT_PREFIX,
    AUTHORISATION_NOT_FOUND,
    AUTHORISATION_NOT_GRANTED,
    callbackPath,
    CONNECT_FALLBACK_PATH,
    CONNECTION_NOT_FOUND,
    connectPath,
    ConsentOutcome,
    CONSENT_NOT_NEEDED,
    OAUTH_ATTEMPT_TTL_SECONDS,
    RECONNECT_NOT_PERMITTED,
    STATE_PREFIX,
    STATUS_CHANGE_REFUSED,
} from '@common/enums/connections';
import { ConnectionRepo } from '@common/repos/connection.repo';
import type { AuthUser } from '@common/security';
import { hashToken, newToken } from '@lib/token';
import { API_PREFIX } from '../../../openapi';
import { can } from '@core/workspaces/permissions';
import { notPermitted } from '@core/workspaces/refusals';
import type { WorkspaceScope } from '@core/workspaces/workspace.types';
import type { Connector, Grant, ProviderAccount } from './connector.port';
import { ConnectorRegistry } from './connector.registry';
import { pkceChallenge } from './connectors';
import { CredentialVault, type Sealed } from './credential-vault';
import type { StartAuthorisationDto } from './dto';
import { scopesWithReasons } from './mappers';

export interface Attempt {
    id: string;
    workspaceId: string;
    userId: string;
    provider: Connector['provider'];
    verifier: string;
    returnPath: string;
    connectionId: string | null;
    backfillDays: number;
    outcome: ConsentOutcome;
    missingScopes: string[];
    grant: Sealed | null;
    expiresAt: string;
}

export interface GrantedAttempt {
    attempt: Attempt;
    connector: Connector;
    grant: Grant;
    accounts: ProviderAccount[];
}

const RECONNECTABLE: readonly ConnectionStatus[] = [
    ConnectionStatus.EXPIRED,
    ConnectionStatus.ERROR,
];

const outcomeUrl = (
    base: string,
    path: string,
    query: Record<string, string>,
) => `${base}${path}?${new URLSearchParams(query).toString()}`;

/** IC37: the consent round trip. Tokens stay server side; the attempt lives in the cache. */
@Injectable()
export class ConsentService {
    private readonly logger = new Logger(ConsentService.name);

    constructor(
        private readonly cache: CacheService,
        private readonly config: ConfigService,
        private readonly registry: ConnectorRegistry,
        private readonly vault: CredentialVault,
        private readonly connections: ConnectionRepo,
    ) {}

    async start(
        { workspace, membership }: WorkspaceScope,
        caller: AuthUser,
        dto: StartAuthorisationDto,
    ) {
        const connector = this.registry.get(dto.provider);
        if (connector.consent !== 'OAUTH' || !connector.authorizeUrl) {
            throw new BadRequestException(CONSENT_NOT_NEEDED);
        }
        if (dto.connectionId) {
            const connection = await this.connections.find(
                workspace.id,
                dto.connectionId,
            );
            if (!connection || connection.provider !== dto.provider) {
                throw new NotFoundException(CONNECTION_NOT_FOUND);
            }
            if (
                !can(membership.role, 'connection.reconnect', {
                    isCreator: connection.createdById === caller.id,
                })
            ) {
                throw new ForbiddenException(RECONNECT_NOT_PERMITTED);
            }
            if (!RECONNECTABLE.includes(connection.status)) {
                throw new ConflictException(STATUS_CHANGE_REFUSED);
            }
        } else if (!can(membership.role, 'connection.create')) {
            throw new ForbiddenException(notPermitted('connection.create'));
        }

        const state = newToken();
        const expiresAt = new Date(
            Date.now() + OAUTH_ATTEMPT_TTL_SECONDS * 1000,
        );
        const attempt: Attempt = {
            id: randomUUID(),
            workspaceId: workspace.id,
            userId: caller.id,
            provider: connector.provider,
            verifier: newToken(),
            returnPath: connectPath(workspace.slug),
            connectionId: dto.connectionId ?? null,
            backfillDays: Math.min(dto.backfillDays, connector.maxBackfillDays),
            outcome: ConsentOutcome.PENDING,
            missingScopes: [],
            grant: null,
            expiresAt: expiresAt.toISOString(),
        };
        await this.save(attempt);
        await this.cache.setJson(
            STATE_PREFIX + hashToken(state),
            attempt.id,
            OAUTH_ATTEMPT_TTL_SECONDS,
        );
        const url = connector.authorizeUrl({
            state,
            redirectUri: this.redirectUri(connector),
            codeChallenge: connector.supportsPkce
                ? pkceChallenge(attempt.verifier)
                : undefined,
        });
        return {
            authorisationId: attempt.id,
            url: url.toString(),
            expiresAt: attempt.expiresAt,
        };
    }

    /** The provider's redirect. Returns where to send the browser next. */
    async callback(
        provider: string,
        query: { code?: string; state?: string; error?: string },
    ): Promise<string> {
        const frontend = this.config.getOrThrow<string>('FRONTEND_URL');
        const id = query.state
            ? await this.cache.take<string>(
                  STATE_PREFIX + hashToken(query.state),
              )
            : null;
        const attempt = id ? await this.load(id) : null;
        const connector = this.registry.find(provider);
        if (
            !attempt ||
            !connector?.exchangeCode ||
            attempt.provider !== connector.provider ||
            attempt.outcome !== ConsentOutcome.PENDING
        ) {
            return outcomeUrl(frontend, CONNECT_FALLBACK_PATH, {
                outcome: ConsentOutcome.EXPIRED,
            });
        }

        attempt.outcome = await this.settle(connector, attempt, query);
        await this.save(attempt);
        return outcomeUrl(frontend, attempt.returnPath, {
            authorisation: attempt.id,
            outcome: attempt.outcome,
        });
    }

    async read(scope: WorkspaceScope, caller: AuthUser, id: string) {
        const attempt = await this.owned(scope, caller, id);
        return {
            id: attempt.id,
            provider: attempt.provider,
            outcome: attempt.outcome,
            missingScopes: scopesWithReasons(attempt.missingScopes),
            connectionId: attempt.connectionId,
            backfillDays: attempt.backfillDays,
            expiresAt: attempt.expiresAt,
        };
    }

    /** A granted attempt with its provider accounts; it stays usable until `finish`. */
    async granted(
        scope: WorkspaceScope,
        caller: AuthUser,
        id: string,
    ): Promise<GrantedAttempt> {
        const attempt = await this.owned(scope, caller, id);
        const connector = this.registry.get(attempt.provider);
        if (
            attempt.outcome !== ConsentOutcome.GRANTED ||
            !attempt.grant ||
            !connector.listAccounts
        ) {
            throw new ConflictException(AUTHORISATION_NOT_GRANTED);
        }
        const grant = JSON.parse(this.vault.open(attempt.grant)) as Grant;
        return {
            attempt,
            connector,
            grant,
            accounts: await connector.listAccounts(grant),
        };
    }

    async accounts(scope: WorkspaceScope, caller: AuthUser, id: string) {
        const { attempt, accounts } = await this.granted(scope, caller, id);
        const connected = new Set(
            (await this.connections.list(scope.workspace.id))
                .filter(
                    (c) =>
                        c.provider === attempt.provider &&
                        c.status !== ConnectionStatus.DISCONNECTED,
                )
                .map((c) => c.externalAccountId),
        );
        return accounts.map((account) => ({
            ...account,
            alreadyConnected: connected.has(account.externalId),
        }));
    }

    async finish(id: string): Promise<void> {
        await this.cache.take(ATTEMPT_PREFIX + id);
    }

    private async settle(
        connector: Connector,
        attempt: Attempt,
        query: { code?: string; error?: string },
    ): Promise<ConsentOutcome> {
        if (query.error || !query.code || !connector.exchangeCode) {
            return query.error === 'access_denied'
                ? ConsentOutcome.CANCELLED
                : ConsentOutcome.FAILED;
        }
        try {
            const grant = await connector.exchangeCode({
                code: query.code,
                redirectUri: this.redirectUri(connector),
                codeVerifier: attempt.verifier,
            });
            attempt.missingScopes = connector.requiredScopes.filter(
                (scope) => !grant.grantedScopes.includes(scope),
            );
            if (attempt.missingScopes.length)
                return ConsentOutcome.DENIED_SCOPES;
            attempt.grant = this.vault.seal(JSON.stringify(grant));
            return ConsentOutcome.GRANTED;
        } catch (error) {
            this.logger.warn(
                `Code exchange failed for ${connector.provider}: ${String(error)}`,
            );
            return ConsentOutcome.FAILED;
        }
    }

    private async owned(
        { workspace }: WorkspaceScope,
        caller: AuthUser,
        id: string,
    ): Promise<Attempt> {
        const attempt = await this.load(id);
        if (
            !attempt ||
            attempt.workspaceId !== workspace.id ||
            attempt.userId !== caller.id
        ) {
            throw new NotFoundException(AUTHORISATION_NOT_FOUND);
        }
        return attempt;
    }

    private load(id: string) {
        return this.cache.getJson<Attempt>(ATTEMPT_PREFIX + id);
    }

    private save(attempt: Attempt) {
        const ttl = Math.ceil(
            (Date.parse(attempt.expiresAt) - Date.now()) / 1000,
        );
        return this.cache.setJson(
            ATTEMPT_PREFIX + attempt.id,
            attempt,
            Math.max(ttl, 1),
        );
    }

    private redirectUri(connector: Connector) {
        return `${this.config.getOrThrow<string>('API_PUBLIC_URL')}/${API_PREFIX}${callbackPath(connector.provider)}`;
    }
}
