import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { FX_REFRESH_CRON, FX_REFRESH_TIMEZONE } from '@common/enums/fx';
import { JOB_QUEUES } from '@common/enums/jobs';
import { JobRunner } from '@common/jobs/job-runner';
import { FxService } from './fx.service';

export const FX_QUEUE = Symbol('FX_QUEUE');

export interface FxQueue {
    /** Runs `fx.refresh` now, outside its daily cron. */
    refreshNow(): Promise<void>;
}

/** Not durable and no cron: tests only (JOB_RUNNER=inprocess). */
@Injectable()
export class InProcessFxQueue implements FxQueue {
    private readonly logger = new Logger(InProcessFxQueue.name);
    private readonly pending = new Set<Promise<void>>();

    constructor(private readonly fx: FxService) {}

    refreshNow(): Promise<void> {
        const run = new Promise<void>((resolve) => setImmediate(resolve))
            .then(() => this.fx.refresh())
            .then((stored) =>
                this.logger.log(`fx.refresh stored ${stored} rates`),
            )
            .catch((error: unknown) =>
                this.logger.error('fx.refresh failed', error),
            )
            .finally(() => this.pending.delete(run));
        this.pending.add(run);
        return Promise.resolve();
    }

    async drain(): Promise<void> {
        while (this.pending.size) await Promise.all([...this.pending]);
    }
}

/** pg-boss: one `fx.refresh` at a time, daily after the ECB publishes; a failed run retries. */
@Injectable()
export class PgBossFxQueue implements FxQueue, OnModuleInit {
    constructor(
        private readonly jobs: JobRunner,
        private readonly fx: FxService,
    ) {}

    onModuleInit(): void {
        this.jobs.define({
            name: JOB_QUEUES.fxRefresh,
            policy: 'stately',
            cron: { expression: FX_REFRESH_CRON, tz: FX_REFRESH_TIMEZONE },
            handle: () => this.fx.refresh().then(() => undefined),
        });
    }

    async refreshNow(): Promise<void> {
        await this.jobs.send(JOB_QUEUES.fxRefresh, {});
    }
}
