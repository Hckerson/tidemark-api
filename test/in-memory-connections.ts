import { randomUUID } from 'node:crypto';
import { HttpStatus } from '@nestjs/common';
import {
    ConnectionStatus,
    Prisma,
    SyncKind,
    SyncStatus,
    type Ad,
    type AdGroup,
    type Campaign,
    type Connection,
    type ProviderCredential,
    type SpendDaily,
    type SpendImport,
    type SyncRun,
    type User,
} from 'generated/prisma/client';
import { RepoError } from '@common/errors/repo.error';
import { UNIQUE_VIOLATION } from '@common/enums/prisma';
import type { AuditDraft } from '@common/repos/audit.repo';
import {
    OPEN_RUN,
    type AccountDraft,
    type ConnectionRow,
    type CredentialDraft,
    type RunDraft,
    type Transition,
} from '@common/repos/connection.repo';
import type {
    ImportDraft,
    IngestBatch,
    SpendFilter,
} from '@common/repos/spend.repo';
import { fromDbDate, toDbDate } from '@lib/calendar-day';
import type { InMemoryTenancy } from './in-memory-tenancy';

const conflict = () =>
    new RepoError(
        'In-memory unique violation',
        HttpStatus.CONFLICT,
        new Prisma.PrismaClientKnownRequestError('Prisma', {
            code: UNIQUE_VIOLATION,
            clientVersion: 'test',
        }),
    );

type Node = Campaign | AdGroup | Ad;

const inRange = (date: Date, { from, to }: SpendFilter) =>
    fromDbDate(date) >= from && fromDbDate(date) <= to;

export class InMemoryConnections {
    readonly connections: Connection[] = [];
    readonly credentials: ProviderCredential[] = [];
    readonly runs: SyncRun[] = [];
    readonly campaigns: Campaign[] = [];
    readonly adGroups: AdGroup[] = [];
    readonly ads: Ad[] = [];
    readonly spend: SpendDaily[] = [];
    readonly imports: SpendImport[] = [];

    constructor(
        private readonly tenancy: InMemoryTenancy,
        private readonly userOf: (id: string) => User | undefined,
    ) {}

    readonly connectionRepo = {
        list: (workspaceId: string) =>
            Promise.resolve(
                this.connections
                    .filter((c) => c.workspaceId === workspaceId)
                    .map((c) => this.row(c)),
            ),
        find: (workspaceId: string, id: string) => {
            const found = this.connections.find(
                (c) => c.id === id && c.workspaceId === workspaceId,
            );
            return Promise.resolve(found ? this.row(found) : null);
        },
        connect: (
            workspaceId: string,
            input: {
                accounts: AccountDraft[];
                createdById: string;
                status: ConnectionStatus;
                credential?: CredentialDraft;
                run?: (account: AccountDraft) => RunDraft;
                audit: AuditDraft;
                conversionAudit: AuditDraft;
            },
        ) => {
            const live = input.accounts.some((a) =>
                this.connections.some(
                    (c) =>
                        c.workspaceId === workspaceId &&
                        c.provider === a.provider &&
                        c.externalAccountId === a.externalAccountId &&
                        c.status !== ConnectionStatus.DISCONNECTED,
                ),
            );
            if (live) return Promise.reject(conflict());
            const credential = input.credential
                ? this.addCredential(workspaceId, input.credential)
                : null;
            return Promise.resolve(
                input.accounts.map((account) => {
                    const patch = {
                        ...account,
                        channel: account.channel ?? null,
                        backfillFrom: account.backfillFrom ?? null,
                        status: input.status,
                        statusReason: null,
                        credentialId: credential?.id ?? null,
                        createdById: input.createdById,
                        disconnectedAt: null,
                        purgeAfter: null,
                        updatedAt: new Date(),
                    };
                    const existing = this.connections.find(
                        (c) =>
                            c.workspaceId === workspaceId &&
                            c.provider === account.provider &&
                            c.externalAccountId === account.externalAccountId,
                    );
                    const connection: Connection = existing
                        ? Object.assign(existing, patch)
                        : {
                              id: randomUUID(),
                              workspaceId,
                              lastSyncedAt: null,
                              lastSucceededAt: null,
                              createdAt: new Date(),
                              ...patch,
                          };
                    if (!existing) this.connections.push(connection);
                    if (input.run)
                        this.addRun(
                            workspaceId,
                            connection.id,
                            input.run(account),
                        );
                    this.tenancy.append({
                        ...input.audit,
                        targetId: connection.id,
                    });
                    if (account.kind === 'SALE_SOURCE') {
                        const workspace =
                            this.tenancy.workspaces.get(workspaceId);
                        if (workspace && !workspace.conversionSourceId) {
                            this.tenancy.patchWorkspace(workspaceId, {
                                conversionSourceId: connection.id,
                            });
                            this.tenancy.append({
                                ...input.conversionAudit,
                                after: { connectionId: connection.id },
                            });
                        }
                    }
                    return { ...connection };
                }),
            );
        },
        transition: (
            workspaceId: string,
            id: string,
            { from, to, patch, audit, credential, run }: Transition,
        ) => {
            const connection = this.connections.find(
                (c) =>
                    c.id === id &&
                    c.workspaceId === workspaceId &&
                    from.includes(c.status),
            );
            if (!connection) return Promise.resolve(null);
            const created = credential
                ? this.addCredential(workspaceId, credential)
                : null;
            Object.assign(connection, patch, {
                status: to,
                ...(created && { credentialId: created.id }),
            });
            if (run) this.addRun(workspaceId, id, run);
            const workspace = this.tenancy.workspaces.get(workspaceId);
            if (
                to === ConnectionStatus.DISCONNECTED &&
                workspace?.conversionSourceId === id
            ) {
                this.tenancy.patchWorkspace(workspaceId, {
                    conversionSourceId: null,
                });
            }
            if (audit) this.tenancy.append(audit);
            return Promise.resolve({ ...connection });
        },
        openRun: (
            workspaceId: string,
            connectionId: string,
            run: RunDraft,
            audit?: AuditDraft,
        ) => {
            const open = this.openRunOf(connectionId);
            if (open) return Promise.resolve({ run: open, created: false });
            if (audit) this.tenancy.append(audit);
            return Promise.resolve({
                run: this.addRun(workspaceId, connectionId, run),
                created: true,
            });
        },
        lastRun: (connectionId: string, kind: SyncKind) =>
            Promise.resolve(
                this.runs
                    .filter(
                        (r) =>
                            r.connectionId === connectionId && r.kind === kind,
                    )
                    .at(-1) ?? null,
            ),
        queuedRunIds: (workspaceId: string, connectionIds: string[]) =>
            Promise.resolve(
                this.runs
                    .filter(
                        (r) =>
                            r.workspaceId === workspaceId &&
                            connectionIds.includes(r.connectionId) &&
                            r.status === SyncStatus.QUEUED,
                    )
                    .map((r) => r.id),
            ),
        setConversionSource: (
            workspaceId: string,
            connectionId: string | null,
            audit: AuditDraft,
        ) => {
            this.tenancy.patchWorkspace(workspaceId, {
                conversionSourceId: connectionId,
            });
            this.tenancy.append(audit);
            return Promise.resolve();
        },
        forRun: (runId: string) => {
            const run = this.runs.find((r) => r.id === runId);
            const connection =
                run && this.connections.find((c) => c.id === run.connectionId);
            if (!run || !connection) return Promise.resolve(null);
            return Promise.resolve({
                ...run,
                connection: {
                    ...connection,
                    credential:
                        this.credentials.find(
                            (c) => c.id === connection.credentialId,
                        ) ?? null,
                },
            });
        },
        startRun: (runId: string, at: Date) => {
            const run = this.runs.find(
                (r) => r.id === runId && r.status === SyncStatus.QUEUED,
            );
            if (run)
                Object.assign(run, {
                    status: SyncStatus.RUNNING,
                    startedAt: at,
                });
            return Promise.resolve(Boolean(run));
        },
        progress: (runId: string, daysDone: number, rowsUpserted: number) => {
            const run = this.runs.find((r) => r.id === runId) as SyncRun;
            Object.assign(run, { daysDone, rowsUpserted });
            return Promise.resolve(run);
        },
        finishRun: (
            run: SyncRun,
            outcome: { status: SyncStatus; errorCode?: string; at: Date },
            connection?: Transition,
        ) => {
            Object.assign(this.runs.find((r) => r.id === run.id) as SyncRun, {
                status: outcome.status,
                errorCode: outcome.errorCode ?? null,
                finishedAt: outcome.at,
            });
            const target = this.connections.find(
                (c) => c.id === run.connectionId,
            );
            if (
                connection &&
                target &&
                connection.from.includes(target.status)
            ) {
                Object.assign(target, connection.patch, {
                    status: connection.to,
                });
            }
            return Promise.resolve();
        },
        healthFor: (userId: string) => {
            const mine = new Set(
                this.tenancy.memberships
                    .filter((m) => m.userId === userId)
                    .map((m) => m.workspaceId),
            );
            return Promise.resolve(
                this.connections.filter(
                    (c) =>
                        mine.has(c.workspaceId) &&
                        c.status !== ConnectionStatus.DISCONNECTED,
                ),
            );
        },
    };

    readonly spendRepo = {
        ingest: (connection: Connection, batch: IngestBatch) =>
            Promise.resolve(this.write(connection, batch)),
        findImport: (connectionId: string, sha256: string) =>
            Promise.resolve(
                this.imports.find(
                    (i) =>
                        i.connectionId === connectionId && i.sha256 === sha256,
                ) ?? null,
            ),
        listImports: (workspaceId: string, connectionId: string) =>
            Promise.resolve(
                this.imports
                    .filter(
                        (i) =>
                            i.workspaceId === workspaceId &&
                            i.connectionId === connectionId,
                    )
                    .reverse(),
            ),
        importFile: (
            connection: Connection,
            draft: ImportDraft,
            audit: AuditDraft,
        ) => {
            const run = this.addRun(connection.workspaceId, connection.id, {
                kind: SyncKind.IMPORT,
                from: toDbDate(draft.from),
                to: toDbDate(draft.to),
                daysTotal: draft.daysTotal,
                requestedById: draft.uploadedById,
            });
            const rowsUpserted = this.write(connection, {
                structure: draft.structure,
                rows: draft.rows,
                syncRunId: run.id,
                provisionalFrom: null,
            });
            Object.assign(run, {
                status: SyncStatus.SUCCEEDED,
                daysDone: draft.daysTotal,
                rowsUpserted,
                finishedAt: draft.at,
            });
            Object.assign(
                this.connections.find(
                    (c) => c.id === connection.id,
                ) as Connection,
                {
                    status: ConnectionStatus.HEALTHY,
                    lastSyncedAt: draft.at,
                    lastSucceededAt: draft.at,
                },
            );
            const created: SpendImport = {
                id: randomUUID(),
                workspaceId: connection.workspaceId,
                connectionId: connection.id,
                syncRunId: run.id,
                uploadedById: draft.uploadedById,
                filename: draft.filename,
                sha256: draft.sha256,
                rows: draft.rows.length,
                rowsUpserted,
                createdAt: new Date(),
            };
            this.imports.push(created);
            this.tenancy.append({ ...audit, targetId: created.id });
            return Promise.resolve(created);
        },
        campaigns: (workspaceId: string, filter: SpendFilter) =>
            Promise.resolve(this.campaignTotals(workspaceId, filter)),
        campaign: (workspaceId: string, id: string, filter: SpendFilter) => {
            const campaign = this.campaignTotals(workspaceId, filter).find(
                (c) => c.id === id,
            );
            if (!campaign) return Promise.resolve(null);
            const ads = this.adGroups
                .filter((g) => g.campaignId === id)
                .flatMap((g) =>
                    this.ads
                        .filter((a) => a.adGroupId === g.id)
                        .map((a) => ({
                            id: a.id,
                            name: a.name,
                            status: a.status,
                            adGroupId: g.id,
                            adGroupName: g.name,
                            ...this.total(
                                this.spend.filter(
                                    (s) =>
                                        s.adId === a.id &&
                                        inRange(s.date, filter),
                                ),
                            ),
                        })),
                );
            return Promise.resolve({ campaign, ads });
        },
        daily: (workspaceId: string, filter: SpendFilter) => {
            const live = new Set(
                this.liveAdIds(workspaceId, filter.campaignId),
            );
            const byDay = new Map<string, SpendDaily[]>();
            for (const row of this.spend.filter(
                (s) => live.has(s.adId) && inRange(s.date, filter),
            )) {
                const key = `${fromDbDate(row.date)}|${row.currency}`;
                byDay.set(key, [...(byDay.get(key) ?? []), row]);
            }
            return Promise.resolve(
                [...byDay.entries()].sort().map(([key, rows]) => {
                    const [date, currency] = key.split('|');
                    return { date, currency, ...this.total(rows) };
                }),
            );
        },
    };

    private row(connection: Connection): ConnectionRow {
        const user = this.userOf(connection.createdById);
        const open = this.openRunOf(connection.id);
        const workspace = this.tenancy.workspaces.get(connection.workspaceId);
        return {
            ...connection,
            createdBy: {
                id: connection.createdById,
                fullName: user?.fullName ?? '',
            },
            syncRuns: open ? [open] : [],
            conversionFor:
                workspace?.conversionSourceId === connection.id
                    ? { id: workspace.id }
                    : null,
        };
    }

    private openRunOf(connectionId: string) {
        return this.runs.find(
            (r) =>
                r.connectionId === connectionId && OPEN_RUN.includes(r.status),
        );
    }

    private addCredential(workspaceId: string, draft: CredentialDraft) {
        const credential: ProviderCredential = {
            id: randomUUID(),
            workspaceId,
            provider: draft.provider,
            secret: draft.secret,
            keyId: draft.keyId,
            scopes: (draft.scopes as string[] | undefined) ?? [],
            expiresAt: (draft.expiresAt as Date | null | undefined) ?? null,
            grantedById: draft.grantedById,
            createdAt: new Date(),
        };
        this.credentials.push(credential);
        return credential;
    }

    private addRun(workspaceId: string, connectionId: string, draft: RunDraft) {
        const run: SyncRun = {
            id: randomUUID(),
            workspaceId,
            connectionId,
            kind: draft.kind,
            status: SyncStatus.QUEUED,
            from: draft.from as Date,
            to: draft.to as Date,
            daysTotal: draft.daysTotal,
            daysDone: 0,
            rowsUpserted: 0,
            errorCode: null,
            requestedById: draft.requestedById ?? null,
            createdAt: new Date(),
            startedAt: null,
            finishedAt: null,
        };
        this.runs.push(run);
        return run;
    }

    private upsert<T extends Node>(
        list: T[],
        connection: Connection,
        node: { externalId: string; name: string; status: T['status'] },
        extra: Partial<T>,
    ): T {
        const existing = list.find(
            (n) =>
                n.connectionId === connection.id &&
                n.externalId === node.externalId,
        );
        if (existing)
            return Object.assign(
                existing,
                { name: node.name, status: node.status },
                extra,
            );
        const created = {
            id: randomUUID(),
            workspaceId: connection.workspaceId,
            connectionId: connection.id,
            externalId: node.externalId,
            name: node.name,
            status: node.status,
            createdAt: new Date(),
            ...extra,
        } as T;
        list.push(created);
        return created;
    }

    private write(
        connection: Connection,
        { structure, rows, syncRunId, provisionalFrom }: IngestBatch,
    ): number {
        const adIds = new Map<string, string>();
        for (const c of structure) {
            const campaign = this.upsert(this.campaigns, connection, c, {});
            for (const g of c.adGroups) {
                const group = this.upsert(this.adGroups, connection, g, {
                    campaignId: campaign.id,
                });
                for (const a of g.ads) {
                    adIds.set(
                        a.externalId,
                        this.upsert(this.ads, connection, a, {
                            adGroupId: group.id,
                        }).id,
                    );
                }
            }
        }
        for (const r of rows) {
            const adId = adIds.get(r.adExternalId) as string;
            const values = {
                spendMinor: r.spendMinor,
                currency: connection.currency,
                impressions: r.impressions,
                clicks: r.clicks,
                provisional:
                    provisionalFrom !== null && r.date >= provisionalFrom,
                syncRunId,
            };
            const existing = this.spend.find(
                (s) => s.adId === adId && fromDbDate(s.date) === r.date,
            );
            if (existing) Object.assign(existing, values);
            else
                this.spend.push({
                    id: randomUUID(),
                    workspaceId: connection.workspaceId,
                    adId,
                    date: toDbDate(r.date),
                    ...values,
                });
        }
        return rows.length;
    }

    private liveAdIds(workspaceId: string, campaignId?: string) {
        const live = new Set(
            this.connections
                .filter(
                    (c) =>
                        c.workspaceId === workspaceId &&
                        c.status !== ConnectionStatus.DISCONNECTED,
                )
                .map((c) => c.id),
        );
        const groups = new Set(
            this.adGroups
                .filter((g) => !campaignId || g.campaignId === campaignId)
                .map((g) => g.id),
        );
        return this.ads
            .filter((a) => live.has(a.connectionId) && groups.has(a.adGroupId))
            .map((a) => a.id);
    }

    private total(rows: SpendDaily[]) {
        return {
            spendMinor: rows.reduce((sum, r) => sum + Number(r.spendMinor), 0),
            impressions: rows.reduce((sum, r) => sum + r.impressions, 0),
            clicks: rows.reduce((sum, r) => sum + r.clicks, 0),
        };
    }

    private campaignTotals(workspaceId: string, filter: SpendFilter) {
        return this.campaigns
            .filter((c) => c.workspaceId === workspaceId)
            .map((c) => {
                const connection = this.connections.find(
                    (k) => k.id === c.connectionId,
                ) as Connection;
                const ads = new Set(this.liveAdIds(workspaceId, c.id));
                return {
                    id: c.id,
                    connectionId: c.connectionId,
                    name: c.name,
                    status: c.status,
                    currency: connection.currency,
                    status_: connection.status,
                    ...this.total(
                        this.spend.filter(
                            (s) => ads.has(s.adId) && inRange(s.date, filter),
                        ),
                    ),
                };
            })
            .filter((c) => c.status_ !== ConnectionStatus.DISCONNECTED)
            .map(({ status_: _hidden, ...rest }) => rest)
            .sort(
                (a, b) =>
                    b.spendMinor - a.spendMinor || a.name.localeCompare(b.name),
            );
    }
}
