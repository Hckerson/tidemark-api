import { Module } from '@nestjs/common';
import { JobRunner } from '@common/jobs/job-runner';
import { FxRepo } from '@common/repos/fx.repo';
import { FX_QUEUE, InProcessFxQueue, PgBossFxQueue } from './fx.queue';
import { FxService } from './fx.service';

@Module({
    providers: [
        {
            provide: FxService,
            inject: [FxRepo],
            useFactory: (rates: FxRepo) => new FxService(rates),
        },
        InProcessFxQueue,
        PgBossFxQueue,
        {
            provide: FX_QUEUE,
            inject: [JobRunner, InProcessFxQueue, PgBossFxQueue],
            useFactory: (
                jobs: JobRunner,
                local: InProcessFxQueue,
                durable: PgBossFxQueue,
            ) => (jobs.durable ? durable : local),
        },
    ],
    exports: [FxService, FX_QUEUE],
})
export class FxModule {}
