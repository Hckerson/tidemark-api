import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { Prisma, SyncRun } from 'generated/prisma/client';
import {
    CRON_TIMEZONE_UTC,
    JOB_QUEUES,
    PURGE_CRON,
    SYNC_HOURLY_CRON,
} from '@common/enums/jobs';
import { JobRunner } from '@common/jobs/job-runner';
import { SyncExecutor, type Deferral } from './sync.executor';
import { SyncScheduler } from './sync.scheduler';

export const SYNC_QUEUE = Symbol('SYNC_QUEUE');

export type QueuedRun = Pick<SyncRun, 'id' | 'connectionId'>;

export interface SyncQueue {
    /** With `tx`, the job is written in that transaction and commits or rolls back with the run. */
    enqueue(
        runs: readonly QueuedRun[],
        tx?: Prisma.TransactionClient,
    ): Promise<void>;
}

/**
 * Not durable: runs each queued SyncRun in this process. Tests only (JOB_RUNNER=inprocess);
 * a Retry-After deferral becomes a timer.
 */
@Injectable()
export class InProcessSyncQueue implements SyncQueue {
    private readonly logger = new Logger(InProcessSyncQueue.name);
    private readonly pending = new Set<Promise<void>>();

    constructor(private readonly executor: SyncExecutor) {}

    enqueue(runs: readonly QueuedRun[]): Promise<void> {
        for (const { id } of runs) {
            const job = new Promise<void>((resolve) => setImmediate(resolve))
                .then(() => this.executor.run(id))
                .then((deferral) => deferral && this.defer(deferral))
                .catch((error: unknown) =>
                    this.logger.error(`Sync run ${id} crashed`, error),
                )
                .finally(() => this.pending.delete(job));
            this.pending.add(job);
        }
        return Promise.resolve();
    }

    /** Resolves once every queued run has finished (tests and shutdown). */
    async drain(): Promise<void> {
        while (this.pending.size) await Promise.all([...this.pending]);
    }

    private defer({ run, afterSeconds }: Deferral) {
        setTimeout(() => void this.enqueue([run]), afterSeconds * 1000).unref();
    }
}

/**
 * pg-boss (decision 6): `exclusive` per connection for runs, `stately` plus `startAfter`
 * for Retry-After, and crons for the hourly sync and the daily purge.
 */
@Injectable()
export class PgBossSyncQueue implements SyncQueue, OnModuleInit {
    constructor(
        private readonly jobs: JobRunner,
        private readonly executor: SyncExecutor,
        private readonly scheduler: SyncScheduler,
    ) {}

    onModuleInit(): void {
        const run = async (data: unknown) => {
            const deferral = await this.executor.run(
                (data as { runId: string }).runId,
            );
            if (deferral) {
                await this.jobs.send(
                    JOB_QUEUES.syncDeferred,
                    { runId: deferral.run.id },
                    {
                        singletonKey: deferral.run.connectionId,
                        startAfter: deferral.afterSeconds,
                    },
                );
            }
        };
        this.jobs.define({
            name: JOB_QUEUES.syncRun,
            policy: 'exclusive',
            handle: run,
        });
        this.jobs.define({
            name: JOB_QUEUES.syncDeferred,
            policy: 'stately',
            handle: run,
        });
        this.jobs.define({
            name: JOB_QUEUES.syncHourly,
            policy: 'stately',
            cron: { expression: SYNC_HOURLY_CRON, tz: CRON_TIMEZONE_UTC },
            handle: () =>
                this.scheduler
                    .scheduleDue((runs, tx) => this.enqueue(runs, tx))
                    .then(() => undefined),
        });
        this.jobs.define({
            name: JOB_QUEUES.connectionsPurge,
            policy: 'stately',
            cron: { expression: PURGE_CRON, tz: CRON_TIMEZONE_UTC },
            handle: () => this.scheduler.purge().then(() => undefined),
        });
    }

    async enqueue(
        runs: readonly QueuedRun[],
        tx?: Prisma.TransactionClient,
    ): Promise<void> {
        for (const run of runs) {
            await this.jobs.send(
                JOB_QUEUES.syncRun,
                { runId: run.id },
                { singletonKey: run.connectionId, tx },
            );
        }
    }
}
