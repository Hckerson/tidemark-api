import { randomUUID } from 'node:crypto';
import {
    ConflictException,
    ForbiddenException,
    HttpException,
    HttpStatus,
    Inject,
    Injectable,
    NotFoundException,
    UnprocessableEntityException,
} from '@nestjs/common';
import {
    AdChannel,
    ConnectionKind,
    ConnectionProvider,
    ConnectionStatus,
    SyncKind,
} from 'generated/prisma/enums';
import type { Connection as ConnectionModel } from 'generated/prisma/client';
import {
    ACCOUNT_ALREADY_CONNECTED,
    ACCOUNT_NOT_VISIBLE,
    CONNECTION_NOT_FOUND,
    INGEST_SALE_SOURCE_ONLY,
    NOT_A_SALE_SOURCE,
    RECONNECT_NOT_PERMITTED,
    RECOVERY_WINDOW_MS,
    RESYNC_THROTTLE_MS,
    RESYNC_TOO_SOON,
    STATUS_CHANGE_REFUSED,
} from '@common/enums/connections';
import {
    ConnectionRepo,
    type RunEnqueuer,
} from '@common/repos/connection.repo';
import { WorkspaceRepo } from '@common/repos/workspace.repo';
import type { AuthUser } from '@common/security';
import { addDays, toDbDate } from '@lib/calendar-day';
import { AUDIT_ACTIONS, AUDIT_TARGETS } from '@core/audit/audit-actions';
import { actorOf, AuditService } from '@core/audit/audit.service';
import { can } from '@core/workspaces/permissions';
import type { WorkspaceScope } from '@core/workspaces/workspace.types';
import { DELAYED, effectiveStatus } from './connection-status';
import { ConnectorRegistry } from './connector.registry';
import { ConsentService, type GrantedAttempt } from './consent.service';
import type {
    ConnectAccountsDto,
    CreateManualConnectionDto,
    ReconnectDto,
} from './dto';
import { scopesWithReasons, toConnection, toSyncRun } from './mappers';
import { SYNC_QUEUE, type SyncQueue } from './sync.queue';
import { backfillRun, catchUpRun, yesterday } from './sync-runs';

const FAILED: readonly ConnectionStatus[] = [
    ConnectionStatus.EXPIRED,
    ConnectionStatus.ERROR,
];

const snapshot = ({
    status,
    name,
}: Pick<ConnectionModel, 'status' | 'name'>) => ({
    status,
    name,
});

@Injectable()
export class ConnectionsService {
    constructor(
        private readonly connections: ConnectionRepo,
        private readonly workspaces: WorkspaceRepo,
        private readonly registry: ConnectorRegistry,
        private readonly consent: ConsentService,
        private readonly audit: AuditService,
        @Inject(SYNC_QUEUE) private readonly queue: SyncQueue,
    ) {}

    providers() {
        return this.registry.all().map((connector) => ({
            provider: connector.provider,
            label: connector.label,
            kinds: [...connector.kinds],
            channel: connector.channel,
            consent: connector.consent,
            scopes: scopesWithReasons(connector.requiredScopes),
            maxBackfillDays: connector.maxBackfillDays,
        }));
    }

    async list({ workspace }: WorkspaceScope) {
        const now = new Date();
        return (await this.connections.list(workspace.id)).map((row) =>
            toConnection(row, now),
        );
    }

    async get({ workspace }: WorkspaceScope, id: string) {
        return toConnection(await this.require(workspace.id, id));
    }

    async connect(
        scope: WorkspaceScope,
        caller: AuthUser,
        dto: ConnectAccountsDto,
    ) {
        const granted = await this.consent.granted(
            scope,
            caller,
            dto.authorisationId,
        );
        const { attempt, connector, accounts } = granted;
        if (attempt.connectionId)
            throw new ConflictException(STATUS_CHANGE_REFUSED);
        const chosen = accounts.filter((a) =>
            dto.accountIds.includes(a.externalId),
        );
        if (chosen.length !== dto.accountIds.length) {
            throw new ConflictException(ACCOUNT_NOT_VISIBLE);
        }
        const live = (await this.connections.list(scope.workspace.id)).filter(
            (c) =>
                c.provider === connector.provider &&
                c.status !== ConnectionStatus.DISCONNECTED &&
                dto.accountIds.includes(c.externalAccountId),
        );
        if (live.length) {
            throw new ConflictException({
                message: ACCOUNT_ALREADY_CONNECTED,
                connectionIds: live.map((c) => c.id),
            });
        }

        const actor = actorOf(caller);
        const [kind] = connector.kinds;
        const created = await this.connections.connect(scope.workspace.id, {
            accounts: chosen.map((account) => ({
                kind,
                provider: connector.provider,
                channel: connector.channel,
                externalAccountId: account.externalId,
                name: account.name,
                currency: account.currency,
                timezone: account.timezone,
                backfillFrom: toDbDate(
                    addDays(
                        yesterday(account.timezone),
                        -(attempt.backfillDays - 1),
                    ),
                ),
            })),
            createdById: caller.id,
            status: ConnectionStatus.BACKFILLING,
            credential: this.credentialOf(granted, caller),
            run: (account) =>
                backfillRun(account.timezone, attempt.backfillDays, caller.id),
            audit: this.draft(scope, actor, AUDIT_ACTIONS.connectionAdded, '', {
                after: { provider: connector.provider },
            }),
            conversionAudit: this.conversionDraft(scope, actor),
            enqueue: this.enqueueRuns,
        });
        await this.consent.finish(attempt.id);
        return this.rowsOf(scope, created);
    }

    async createManual(
        scope: WorkspaceScope,
        caller: AuthUser,
        dto: CreateManualConnectionDto,
    ) {
        if (
            dto.provider === ConnectionProvider.INGEST_API &&
            dto.kind !== ConnectionKind.SALE_SOURCE
        ) {
            throw new UnprocessableEntityException({
                message: INGEST_SALE_SOURCE_ONLY,
                errors: { provider: [INGEST_SALE_SOURCE_ONLY] },
            });
        }
        const actor = actorOf(caller);
        const created = await this.connections.connect(scope.workspace.id, {
            accounts: [
                {
                    kind: dto.kind,
                    provider: dto.provider,
                    channel:
                        dto.kind === ConnectionKind.AD_ACCOUNT
                            ? (dto.channel ?? AdChannel.OTHER)
                            : null,
                    externalAccountId: randomUUID(),
                    name: dto.name,
                    currency: dto.currency,
                    timezone: dto.timezone,
                },
            ],
            createdById: caller.id,
            status: ConnectionStatus.CONNECTING,
            audit: this.draft(scope, actor, AUDIT_ACTIONS.connectionAdded, '', {
                after: { provider: dto.provider, kind: dto.kind },
            }),
            conversionAudit: this.conversionDraft(scope, actor),
        });
        const [row] = await this.rowsOf(scope, created);
        return row;
    }

    async setPaused(
        scope: WorkspaceScope,
        caller: AuthUser,
        id: string,
        paused: boolean,
    ) {
        const current = await this.require(scope.workspace.id, id);
        const to = paused ? ConnectionStatus.PAUSED : ConnectionStatus.HEALTHY;
        const oauth = current.provider !== ConnectionProvider.CSV;
        const changed = await this.connections.transition(
            scope.workspace.id,
            id,
            {
                from: paused
                    ? [ConnectionStatus.BACKFILLING, ConnectionStatus.HEALTHY]
                    : [ConnectionStatus.PAUSED],
                to,
                run:
                    !paused && oauth
                        ? catchUpRun(current, SyncKind.SCHEDULED, caller.id)
                        : undefined,
                audit: this.draft(
                    scope,
                    actorOf(caller),
                    paused
                        ? AUDIT_ACTIONS.connectionPaused
                        : AUDIT_ACTIONS.connectionResumed,
                    id,
                    { before: snapshot(current), after: { status: to } },
                ),
                enqueue: this.enqueueRuns,
            },
        );
        if (!changed) throw new ConflictException(STATUS_CHANGE_REFUSED);
        return this.get(scope, id);
    }

    async disconnect(scope: WorkspaceScope, caller: AuthUser, id: string) {
        const current = await this.require(scope.workspace.id, id);
        const at = new Date();
        const changed = await this.connections.transition(
            scope.workspace.id,
            id,
            {
                from: [
                    ConnectionStatus.CONNECTING,
                    ConnectionStatus.BACKFILLING,
                    ConnectionStatus.HEALTHY,
                    ConnectionStatus.PAUSED,
                    ConnectionStatus.EXPIRED,
                    ConnectionStatus.ERROR,
                ],
                to: ConnectionStatus.DISCONNECTED,
                patch: {
                    disconnectedAt: at,
                    purgeAfter: new Date(at.getTime() + RECOVERY_WINDOW_MS),
                },
                audit: this.draft(
                    scope,
                    actorOf(caller),
                    AUDIT_ACTIONS.connectionRemoved,
                    id,
                    { before: snapshot(current) },
                ),
            },
        );
        if (!changed) throw new ConflictException(STATUS_CHANGE_REFUSED);
    }

    async resync(scope: WorkspaceScope, caller: AuthUser, id: string) {
        const current = await this.require(scope.workspace.id, id);
        const status = effectiveStatus(current);
        if (
            current.provider === ConnectionProvider.CSV ||
            ![
                ConnectionStatus.HEALTHY,
                DELAYED,
                ConnectionStatus.ERROR,
            ].includes(status)
        ) {
            throw new ConflictException(STATUS_CHANGE_REFUSED);
        }
        const [open] = current.syncRuns;
        if (open) return toSyncRun(open);
        const last = await this.connections.lastRun(id, SyncKind.RESYNC);
        if (
            last &&
            Date.now() - last.createdAt.getTime() < RESYNC_THROTTLE_MS
        ) {
            throw new HttpException(
                RESYNC_TOO_SOON,
                HttpStatus.TOO_MANY_REQUESTS,
            );
        }
        const { run } = await this.connections.openRun(
            scope.workspace.id,
            id,
            catchUpRun(current, SyncKind.RESYNC, caller.id),
            this.draft(
                scope,
                actorOf(caller),
                AUDIT_ACTIONS.connectionResyncRequested,
                id,
            ),
            this.enqueueRuns,
        );
        return toSyncRun(run);
    }

    async reconnect(
        scope: WorkspaceScope,
        caller: AuthUser,
        id: string,
        dto: ReconnectDto,
    ) {
        const current = await this.require(scope.workspace.id, id);
        if (
            !can(scope.membership.role, 'connection.reconnect', {
                isCreator: current.createdById === caller.id,
            })
        ) {
            throw new ForbiddenException(RECONNECT_NOT_PERMITTED);
        }
        const granted = await this.consent.granted(
            scope,
            caller,
            dto.authorisationId,
        );
        const { attempt, accounts } = granted;
        if (attempt.connectionId !== id) {
            throw new ConflictException(STATUS_CHANGE_REFUSED);
        }
        if (!accounts.some((a) => a.externalId === current.externalAccountId)) {
            throw new ConflictException(ACCOUNT_NOT_VISIBLE);
        }
        const changed = await this.connections.transition(
            scope.workspace.id,
            id,
            {
                from: [ConnectionStatus.EXPIRED, ConnectionStatus.ERROR],
                to: ConnectionStatus.BACKFILLING,
                patch: { statusReason: null },
                credential: this.credentialOf(granted, caller),
                run: catchUpRun(current, SyncKind.BACKFILL, caller.id),
                audit: this.draft(
                    scope,
                    actorOf(caller),
                    AUDIT_ACTIONS.connectionReconnected,
                    id,
                    {
                        before: snapshot(current),
                        after: { status: ConnectionStatus.BACKFILLING },
                    },
                ),
                enqueue: this.enqueueRuns,
            },
        );
        if (!changed) throw new ConflictException(STATUS_CHANGE_REFUSED);
        await this.consent.finish(attempt.id);
        return this.get(scope, id);
    }

    async setConversionSource(
        scope: WorkspaceScope,
        caller: AuthUser,
        connectionId: string | null,
    ) {
        const { workspace } = scope;
        if (connectionId) {
            const source = await this.connections.find(
                workspace.id,
                connectionId,
            );
            if (
                !source ||
                source.kind !== ConnectionKind.SALE_SOURCE ||
                source.status === ConnectionStatus.DISCONNECTED
            ) {
                throw new UnprocessableEntityException({
                    message: NOT_A_SALE_SOURCE,
                    errors: { connectionId: [NOT_A_SALE_SOURCE] },
                });
            }
        }
        if (workspace.conversionSourceId !== connectionId) {
            await this.connections.setConversionSource(
                workspace.id,
                connectionId,
                this.draft(
                    scope,
                    actorOf(caller),
                    AUDIT_ACTIONS.conversionSourceChanged,
                    workspace.id,
                    {
                        before: { connectionId: workspace.conversionSourceId },
                        after: { connectionId },
                    },
                    AUDIT_TARGETS.workspace,
                ),
            );
        }
        return this.list(scope);
    }

    async health(caller: AuthUser) {
        const now = new Date();
        const [memberships, rows] = await Promise.all([
            this.workspaces.listForUser(caller.id),
            this.connections.healthFor(caller.id),
        ]);
        return memberships.map(({ workspace }) => {
            const own = rows.filter((row) => row.workspaceId === workspace.id);
            const last = own
                .map((row) => row.lastSucceededAt?.getTime() ?? 0)
                .reduce((a, b) => Math.max(a, b), 0);
            return {
                slug: workspace.slug,
                name: workspace.name,
                connectionsNotHealthy: own.filter(
                    (row) =>
                        effectiveStatus(row, now) !== ConnectionStatus.HEALTHY,
                ).length,
                lastDataAt: last ? new Date(last).toISOString() : null,
                hasFailure: own.some((row) => FAILED.includes(row.status)),
                pacing: null,
                activeAlerts: null,
            };
        });
    }

    private async require(workspaceId: string, id: string) {
        const row = await this.connections.find(workspaceId, id);
        if (!row) throw new NotFoundException(CONNECTION_NOT_FOUND);
        return row;
    }

    private async rowsOf(scope: WorkspaceScope, created: ConnectionModel[]) {
        const ids = new Set(created.map((c) => c.id));
        return (await this.list(scope)).filter((row) => ids.has(row.id));
    }

    private readonly enqueueRuns: RunEnqueuer = (runs, tx) =>
        this.queue.enqueue(runs, tx);

    private credentialOf({ attempt, grant }: GrantedAttempt, caller: AuthUser) {
        const sealed = attempt.grant as NonNullable<typeof attempt.grant>;
        return {
            provider: attempt.provider,
            secret: sealed.secret,
            keyId: sealed.keyId,
            scopes: grant.grantedScopes,
            expiresAt: grant.expiresAt ? new Date(grant.expiresAt) : null,
            grantedById: caller.id,
        };
    }

    private conversionDraft(
        scope: WorkspaceScope,
        actor: ReturnType<typeof actorOf>,
    ) {
        return this.draft(
            scope,
            actor,
            AUDIT_ACTIONS.conversionSourceChanged,
            scope.workspace.id,
            { before: { connectionId: null } },
            AUDIT_TARGETS.workspace,
        );
    }

    private draft(
        { workspace }: WorkspaceScope,
        actor: ReturnType<typeof actorOf>,
        action: (typeof AUDIT_ACTIONS)[keyof typeof AUDIT_ACTIONS],
        targetId: string,
        change: { before?: object; after?: object } = {},
        type: (typeof AUDIT_TARGETS)[keyof typeof AUDIT_TARGETS] = AUDIT_TARGETS.connection,
    ) {
        return this.audit.draft({
            action,
            actor,
            target: { type, id: targetId },
            workspaceId: workspace.id,
            before: change.before,
            after: change.after,
        });
    }
}
