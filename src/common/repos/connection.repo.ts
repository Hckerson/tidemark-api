import { Injectable } from '@nestjs/common';
import {
    ConnectionKind,
    ConnectionStatus,
    Prisma,
    SyncStatus,
    type Connection,
    type ProviderCredential,
    type SyncRun,
} from 'generated/prisma/client';
import { PrismaService } from '@common/database/prisma.service';
import { UNIQUE_VIOLATION } from '@common/enums/prisma';
import { repoCall } from './repo-call';
import type { AuditDraft } from './audit.repo';

type Tx = Prisma.TransactionClient;

export const OPEN_RUN: SyncStatus[] = [SyncStatus.QUEUED, SyncStatus.RUNNING];

/** Called inside the transaction that opened the runs, so the job commits with them. */
export type RunEnqueuer = (runs: SyncRun[], tx: Tx) => Promise<void>;

export interface DueConnection {
    id: string;
    workspaceId: string;
    timezone: string;
    lastSucceededAt: Date | null;
}

export type ConnectionRow = Connection & {
    createdBy: { id: string; fullName: string };
    syncRuns: SyncRun[];
    conversionFor: { id: string } | null;
    /** IC08: the earliest day with spend or sales, or null before any data. */
    dataFrom: string | null;
};

export type CredentialDraft = Omit<
    Prisma.ProviderCredentialUncheckedCreateInput,
    'workspaceId'
>;

export type RunDraft = Omit<
    Prisma.SyncRunUncheckedCreateInput,
    'workspaceId' | 'connectionId' | 'status'
>;

export interface AccountDraft {
    kind: ConnectionKind;
    provider: Connection['provider'];
    channel: Connection['channel'];
    externalAccountId: string;
    name: string;
    currency: string;
    timezone: string;
    backfillFrom?: Date;
}

export interface Transition {
    from: readonly ConnectionStatus[];
    to: ConnectionStatus;
    patch?: Prisma.ConnectionUncheckedUpdateManyInput;
    audit?: AuditDraft;
    credential?: CredentialDraft;
    run?: RunDraft;
    enqueue?: RunEnqueuer;
}

export type RunWithConnection = SyncRun & {
    connection: Connection & { credential: ProviderCredential | null };
};

export interface HealthRow {
    workspaceId: string;
    status: ConnectionStatus;
    provider: Connection['provider'];
    lastSucceededAt: Date | null;
}

const withRow = {
    createdBy: { select: { id: true, fullName: true } },
    syncRuns: { where: { status: { in: OPEN_RUN } }, take: 1 },
    conversionFor: { select: { id: true } },
} satisfies Prisma.ConnectionInclude;

const isUniqueViolation = (error: unknown) =>
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === UNIQUE_VIOLATION;

@Injectable()
export class ConnectionRepo {
    constructor(private readonly prisma: PrismaService) {}

    list(workspaceId: string): Promise<ConnectionRow[]> {
        return repoCall('Failed to list connections', async () => {
            const [rows, from] = await Promise.all([
                this.prisma.connection.findMany({
                    where: { workspaceId },
                    include: withRow,
                    orderBy: { createdAt: 'asc' },
                }),
                this.dataFrom(workspaceId),
            ]);
            return rows.map((row) => ({
                ...row,
                dataFrom: from.get(row.id) ?? null,
            }));
        });
    }

    find(workspaceId: string, id: string): Promise<ConnectionRow | null> {
        return repoCall('Failed to find connection', async () => {
            const [row, from] = await Promise.all([
                this.prisma.connection.findFirst({
                    where: { id, workspaceId },
                    include: withRow,
                }),
                this.dataFrom(workspaceId),
            ]);
            return row && { ...row, dataFrom: from.get(row.id) ?? null };
        });
    }

    /** Earliest spend or sale day per connection in a workspace. */
    private async dataFrom(workspaceId: string): Promise<Map<string, string>> {
        const rows = await this.prisma.$queryRaw<{ id: string; day: string }[]>`
            SELECT id, to_char(MIN(day), 'YYYY-MM-DD') AS day FROM (
                SELECT a."connectionId" AS id, MIN(s.date) AS day
                FROM "SpendDaily" s JOIN "Ad" a ON a.id = s."adId"
                WHERE s."workspaceId" = ${workspaceId}
                GROUP BY a."connectionId"
                UNION ALL
                SELECT "connectionId" AS id, MIN(day) AS day
                FROM "Sale" WHERE "workspaceId" = ${workspaceId}
                GROUP BY "connectionId"
            ) d GROUP BY id`;
        return new Map(rows.map((r) => [r.id, r.day]));
    }

    connect(
        workspaceId: string,
        input: {
            accounts: AccountDraft[];
            createdById: string;
            status: ConnectionStatus;
            credential?: CredentialDraft;
            run?: (account: AccountDraft) => RunDraft;
            audit: AuditDraft;
            conversionAudit: AuditDraft;
            enqueue?: RunEnqueuer;
        },
    ): Promise<Connection[]> {
        return repoCall('Failed to connect', () =>
            this.prisma.$transaction(async (tx) => {
                const credential = input.credential
                    ? await tx.providerCredential.create({
                          data: { ...input.credential, workspaceId },
                      })
                    : null;
                const connections: Connection[] = [];
                const runs: SyncRun[] = [];
                for (const account of input.accounts) {
                    const data = {
                        ...account,
                        status: input.status,
                        statusReason: null,
                        credentialId: credential?.id ?? null,
                        createdById: input.createdById,
                        disconnectedAt: null,
                        purgeAfter: null,
                    };
                    const restored = await tx.connection.updateMany({
                        where: {
                            workspaceId,
                            provider: account.provider,
                            externalAccountId: account.externalAccountId,
                            status: ConnectionStatus.DISCONNECTED,
                        },
                        data,
                    });
                    const connection = restored.count
                        ? await tx.connection.findUniqueOrThrow({
                              where: {
                                  workspaceId_provider_externalAccountId: {
                                      workspaceId,
                                      provider: account.provider,
                                      externalAccountId:
                                          account.externalAccountId,
                                  },
                              },
                          })
                        : await tx.connection.create({
                              data: { ...data, workspaceId },
                          });
                    if (input.run) {
                        runs.push(
                            await tx.syncRun.create({
                                data: {
                                    ...input.run(account),
                                    status: SyncStatus.QUEUED,
                                    workspaceId,
                                    connectionId: connection.id,
                                },
                            }),
                        );
                    }
                    await tx.auditEvent.create({
                        data: { ...input.audit, targetId: connection.id },
                    });
                    if (account.kind === ConnectionKind.SALE_SOURCE) {
                        await this.claimConversionSource(
                            tx,
                            workspaceId,
                            connection.id,
                            input.conversionAudit,
                        );
                    }
                    connections.push(connection);
                }
                if (runs.length) await input.enqueue?.(runs, tx);
                return connections;
            }),
        );
    }

    transition(
        workspaceId: string,
        id: string,
        { from, to, patch, audit, credential, run, enqueue }: Transition,
    ): Promise<Connection | null> {
        return repoCall('Failed to change connection', () =>
            this.prisma.$transaction(async (tx) => {
                const created = credential
                    ? await tx.providerCredential.create({
                          data: { ...credential, workspaceId },
                      })
                    : null;
                const { count } = await tx.connection.updateMany({
                    where: { id, workspaceId, status: { in: [...from] } },
                    data: {
                        ...patch,
                        status: to,
                        ...(created && { credentialId: created.id }),
                    },
                });
                if (count !== 1) {
                    if (created)
                        await tx.providerCredential.delete({
                            where: { id: created.id },
                        });
                    return null;
                }
                if (run) {
                    const opened = await tx.syncRun.create({
                        data: {
                            ...run,
                            status: SyncStatus.QUEUED,
                            workspaceId,
                            connectionId: id,
                        },
                    });
                    await enqueue?.([opened], tx);
                }
                if (to === ConnectionStatus.DISCONNECTED) {
                    await tx.workspace.updateMany({
                        where: { id: workspaceId, conversionSourceId: id },
                        data: { conversionSourceId: null },
                    });
                }
                if (audit) await tx.auditEvent.create({ data: audit });
                return tx.connection.findUniqueOrThrow({ where: { id } });
            }),
        );
    }

    /** Opens a run, or returns the one already open (one per connection, partial unique index). */
    async openRun(
        workspaceId: string,
        connectionId: string,
        run: RunDraft,
        audit?: AuditDraft,
        enqueue?: RunEnqueuer,
    ): Promise<{ run: SyncRun; created: boolean }> {
        try {
            const created = await this.prisma.$transaction(async (tx) => {
                const row = await tx.syncRun.create({
                    data: {
                        ...run,
                        status: SyncStatus.QUEUED,
                        workspaceId,
                        connectionId,
                    },
                });
                if (audit) await tx.auditEvent.create({ data: audit });
                await enqueue?.([row], tx);
                return row;
            });
            return { run: created, created: true };
        } catch (error) {
            if (!isUniqueViolation(error)) throw error;
            const open = await this.prisma.syncRun.findFirstOrThrow({
                where: { connectionId, status: { in: OPEN_RUN } },
            });
            return { run: open, created: false };
        }
    }

    lastRun(connectionId: string, kind: SyncRun['kind']) {
        return repoCall('Failed to read runs', () =>
            this.prisma.syncRun.findFirst({
                where: { connectionId, kind },
                orderBy: { createdAt: 'desc' },
            }),
        );
    }

    queuedRunIds(workspaceId: string, connectionIds: string[]) {
        return repoCall('Failed to read runs', () =>
            this.prisma.syncRun
                .findMany({
                    where: {
                        workspaceId,
                        connectionId: { in: connectionIds },
                        status: SyncStatus.QUEUED,
                    },
                    select: { id: true },
                })
                .then((rows) => rows.map((row) => row.id)),
        );
    }

    setConversionSource(
        workspaceId: string,
        connectionId: string | null,
        audit: AuditDraft,
    ): Promise<void> {
        return repoCall('Failed to set conversion source', () =>
            this.prisma.$transaction(async (tx) => {
                await tx.workspace.update({
                    where: { id: workspaceId },
                    data: { conversionSourceId: connectionId },
                });
                await tx.auditEvent.create({ data: audit });
            }),
        );
    }

    forRun(runId: string): Promise<RunWithConnection | null> {
        return repoCall('Failed to load run', () =>
            this.prisma.syncRun.findUnique({
                where: { id: runId },
                include: { connection: { include: { credential: true } } },
            }),
        );
    }

    startRun(runId: string, at: Date): Promise<boolean> {
        return repoCall('Failed to start run', () =>
            this.prisma.syncRun
                .updateMany({
                    where: { id: runId, status: SyncStatus.QUEUED },
                    data: { status: SyncStatus.RUNNING, startedAt: at },
                })
                .then(({ count }) => count === 1),
        );
    }

    progress(runId: string, daysDone: number, rowsUpserted: number) {
        return repoCall('Failed to record progress', () =>
            this.prisma.syncRun.update({
                where: { id: runId },
                data: { daysDone, rowsUpserted },
            }),
        );
    }

    finishRun(
        run: SyncRun,
        outcome: { status: SyncStatus; errorCode?: string; at: Date },
        connection?: Transition,
    ): Promise<void> {
        return repoCall('Failed to finish run', () =>
            this.prisma.$transaction(async (tx) => {
                await tx.syncRun.update({
                    where: { id: run.id },
                    data: {
                        status: outcome.status,
                        errorCode: outcome.errorCode,
                        finishedAt: outcome.at,
                    },
                });
                if (connection) {
                    await tx.connection.updateMany({
                        where: {
                            id: run.connectionId,
                            status: { in: [...connection.from] },
                        },
                        data: { ...connection.patch, status: connection.to },
                    });
                }
            }),
        );
    }

    /** Live connections a scheduled sync should pull (decision 6: hourly, HEALTHY only). */
    dueForSync(providers: Connection['provider'][]): Promise<DueConnection[]> {
        return repoCall('Failed to read due connections', () =>
            this.prisma.connection.findMany({
                where: {
                    status: ConnectionStatus.HEALTHY,
                    provider: { in: providers },
                    workspace: { deletedAt: null },
                },
                select: {
                    id: true,
                    workspaceId: true,
                    timezone: true,
                    lastSucceededAt: true,
                },
            }),
        );
    }

    /** BR19: removes disconnected connections past `purgeAfter` (cascading to their data) and orphaned credentials. */
    purgeExpired(
        now: Date,
        auditOf: (connection: Connection) => AuditDraft,
    ): Promise<number> {
        return repoCall('Failed to purge connections', () =>
            this.prisma.$transaction(async (tx) => {
                const expired = await tx.connection.findMany({
                    where: {
                        status: ConnectionStatus.DISCONNECTED,
                        purgeAfter: { lte: now },
                    },
                });
                if (!expired.length) return 0;
                await tx.auditEvent.createMany({ data: expired.map(auditOf) });
                await tx.connection.deleteMany({
                    where: { id: { in: expired.map((c) => c.id) } },
                });
                const credentials = expired.flatMap((c) =>
                    c.credentialId ? [c.credentialId] : [],
                );
                await tx.providerCredential.deleteMany({
                    where: {
                        id: { in: credentials },
                        connections: { none: {} },
                    },
                });
                return expired.length;
            }),
        );
    }

    healthFor(userId: string): Promise<HealthRow[]> {
        return repoCall('Failed to read workspace health', () =>
            this.prisma.connection.findMany({
                where: {
                    status: { not: ConnectionStatus.DISCONNECTED },
                    workspace: {
                        deletedAt: null,
                        memberships: { some: { userId } },
                    },
                },
                select: {
                    workspaceId: true,
                    status: true,
                    provider: true,
                    lastSucceededAt: true,
                },
            }),
        );
    }

    private async claimConversionSource(
        tx: Tx,
        workspaceId: string,
        connectionId: string,
        audit: AuditDraft,
    ) {
        const { count } = await tx.workspace.updateMany({
            where: { id: workspaceId, conversionSourceId: null },
            data: { conversionSourceId: connectionId },
        });
        if (count === 1)
            await tx.auditEvent.create({
                data: { ...audit, after: { connectionId } },
            });
    }
}
