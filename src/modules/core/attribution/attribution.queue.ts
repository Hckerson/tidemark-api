import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { JOB_QUEUES } from '@common/enums/jobs';
import { JobRunner } from '@common/jobs/job-runner';
import { AttributionService, type AttributionJob } from './attribution.service';

export const ATTRIBUTION_QUEUE = Symbol('ATTRIBUTION_QUEUE');

export interface AttributionQueue {
    enqueue(jobs: readonly AttributionJob[]): Promise<void>;
}

/** Not durable: runs recompute jobs in this process. Tests only (JOB_RUNNER=inprocess). */
@Injectable()
export class InProcessAttributionQueue implements AttributionQueue {
    private readonly logger = new Logger(InProcessAttributionQueue.name);
    private readonly pending = new Set<Promise<void>>();

    constructor(private readonly attribution: AttributionService) {}

    enqueue(jobs: readonly AttributionJob[]): Promise<void> {
        for (const job of jobs) {
            const run = new Promise<void>((resolve) => setImmediate(resolve))
                .then(() => this.attribution.run(job))
                .catch((error: unknown) =>
                    this.logger.error(
                        `Attribution job ${job.name} failed`,
                        error,
                    ),
                )
                .finally(() => this.pending.delete(run));
            this.pending.add(run);
        }
        return Promise.resolve();
    }

    async drain(): Promise<void> {
        while (this.pending.size) await Promise.all([...this.pending]);
    }
}

/** The key a `stately` queue dedupes on: one waiting recompute per sale or workspace. */
const keyOf = (job: AttributionJob): string | undefined => {
    switch (job.name) {
        case 'attribution.sale':
            return job.saleId;
        case 'attribution.workspace':
            return job.workspaceId;
        case 'attribution.customer':
            return undefined;
    }
};

/**
 * pg-boss: sale and workspace recomputes are `stately`, so repeats collapse while one waits
 * and a change during a run still queues one more. Customer jobs carry their own window,
 * so they stay `standard`; every handler is safe to repeat.
 */
@Injectable()
export class PgBossAttributionQueue implements AttributionQueue, OnModuleInit {
    constructor(
        private readonly jobs: JobRunner,
        private readonly attribution: AttributionService,
    ) {}

    onModuleInit(): void {
        const queues = [
            [JOB_QUEUES.attributionSale, 'stately'],
            [JOB_QUEUES.attributionWorkspace, 'stately'],
            [JOB_QUEUES.attributionCustomer, 'standard'],
        ] as const;
        for (const [name, policy] of queues) {
            this.jobs.define({
                name,
                policy,
                handle: (data) =>
                    this.attribution.run({
                        ...(data as object),
                        name,
                    } as AttributionJob),
            });
        }
    }

    async enqueue(jobs: readonly AttributionJob[]): Promise<void> {
        for (const { name, ...data } of jobs) {
            await this.jobs.send(name, data, {
                singletonKey: keyOf({ name, ...data } as AttributionJob),
            });
        }
    }
}
