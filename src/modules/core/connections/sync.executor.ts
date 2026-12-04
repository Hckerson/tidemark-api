import { Injectable, Logger } from '@nestjs/common';
import { ConnectionStatus, SyncStatus } from 'generated/prisma/enums';
import type { SyncRun } from 'generated/prisma/client';
import {
    BACKFILL_WINDOW_DAYS,
    ConnectorErrorCode,
    PROVISIONAL_DAYS,
} from '@common/enums/connections';
import { ConnectionRepo } from '@common/repos/connection.repo';
import { SpendRepo } from '@common/repos/spend.repo';
import { addDays, dayIn, daysInclusive, fromDbDate } from '@lib/calendar-day';
import { sourcesOf, STATUS_ON_FAILURE } from './connection-status';
import { ConnectorError, type DateRange, type Grant } from './connector.port';
import { ConnectorRegistry } from './connector.registry';
import { CredentialVault } from './credential-vault';

const SKIPPED = 'SKIPPED';
const RUNNABLE: readonly ConnectionStatus[] = [
    ConnectionStatus.BACKFILLING,
    ConnectionStatus.HEALTHY,
    ConnectionStatus.ERROR,
];

/** Newest window first, so recent spend lands before older history. */
export const windowsOf = ({ from, to }: DateRange): DateRange[] => {
    const windows: DateRange[] = [];
    for (let end = to; end >= from; end = addDays(end, -BACKFILL_WINDOW_DAYS)) {
        const start = addDays(end, -(BACKFILL_WINDOW_DAYS - 1));
        windows.push({ from: start < from ? from : start, to: end });
    }
    return windows;
};

/** A rate-limited run reopened for later: the queue sends it again after `afterSeconds`. */
export interface Deferral {
    run: Pick<SyncRun, 'id' | 'connectionId'>;
    afterSeconds: number;
}

/** Runs one SyncRun to the end. The job runner (stackcraft decision 6) decides when. */
@Injectable()
export class SyncExecutor {
    private readonly logger = new Logger(SyncExecutor.name);

    constructor(
        private readonly connections: ConnectionRepo,
        private readonly spend: SpendRepo,
        private readonly registry: ConnectorRegistry,
        private readonly vault: CredentialVault,
    ) {}

    async run(runId: string): Promise<Deferral | undefined> {
        const run = await this.connections.forRun(runId);
        if (!run || run.status !== SyncStatus.QUEUED) return;
        const { connection } = run;
        const connector = this.registry.find(connection.provider);
        if (
            !RUNNABLE.includes(connection.status) ||
            !connection.credential ||
            !connector?.structure ||
            !connector.spend
        ) {
            await this.connections.finishRun(run, {
                status: SyncStatus.FAILED,
                errorCode: SKIPPED,
                at: new Date(),
            });
            return;
        }
        if (!(await this.connections.startRun(run.id, new Date()))) return;

        try {
            const grant = JSON.parse(
                this.vault.open(connection.credential),
            ) as Grant;
            const account = connection.externalAccountId;
            const structure = await connector.structure(grant, account);
            const provisionalFrom = addDays(
                dayIn(connection.timezone),
                -PROVISIONAL_DAYS,
            );
            let days = 0;
            let rows = 0;
            for (const window of windowsOf({
                from: fromDbDate(run.from),
                to: fromDbDate(run.to),
            })) {
                rows += await this.spend.ingest(connection, {
                    structure,
                    rows: await connector.spend(grant, account, window),
                    syncRunId: run.id,
                    provisionalFrom,
                });
                days += daysInclusive(window.from, window.to);
                await this.connections.progress(run.id, days, rows);
            }
            const at = new Date();
            await this.connections.finishRun(
                run,
                { status: SyncStatus.SUCCEEDED, at },
                {
                    from: RUNNABLE,
                    to: ConnectionStatus.HEALTHY,
                    patch: {
                        lastSyncedAt: at,
                        lastSucceededAt: at,
                        statusReason: null,
                    },
                },
            );
        } catch (error) {
            const code =
                error instanceof ConnectorError
                    ? error.code
                    : ConnectorErrorCode.TRANSIENT;
            if (!(error instanceof ConnectorError)) {
                this.logger.error(`Sync run ${run.id} failed`, error);
            }
            const to = STATUS_ON_FAILURE[code];
            const at = new Date();
            await this.connections.finishRun(
                run,
                { status: SyncStatus.FAILED, errorCode: code, at },
                to
                    ? {
                          from: sourcesOf(to).filter(
                              (status) => status !== ConnectionStatus.PAUSED,
                          ),
                          to,
                          patch: { statusReason: code, lastSyncedAt: at },
                      }
                    : undefined,
            );
            return this.deferral(run, error);
        }
    }

    /** Retry-After (decision 6): the failed run is closed and a fresh one waits out the platform's delay. */
    private async deferral(
        run: SyncRun,
        error: unknown,
    ): Promise<Deferral | undefined> {
        if (
            !(error instanceof ConnectorError) ||
            error.code !== ConnectorErrorCode.RATE_LIMITED ||
            !error.retryAfterSeconds
        ) {
            return undefined;
        }
        const { run: next, created } = await this.connections.openRun(
            run.workspaceId,
            run.connectionId,
            {
                kind: run.kind,
                from: run.from,
                to: run.to,
                daysTotal: run.daysTotal,
                requestedById: run.requestedById,
            },
        );
        return created
            ? { run: next, afterSeconds: error.retryAfterSeconds }
            : undefined;
    }
}
