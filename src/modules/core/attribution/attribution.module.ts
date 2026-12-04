import { Module } from '@nestjs/common';
import { FxModule } from '@core/fx/fx.module';
import { WorkspacesModule } from '@core/workspaces/workspaces.module';
import { AttributionController } from './attribution.controller';
import { JobRunner } from '@common/jobs/job-runner';
import {
    ATTRIBUTION_QUEUE,
    InProcessAttributionQueue,
    PgBossAttributionQueue,
} from './attribution.queue';
import { AttributionService } from './attribution.service';
import { IngestKeyGuard } from './ingest-key.guard';
import { IngestController } from './ingest.controller';
import { IngestService } from './ingest.service';
import { ReportsService } from './reports.service';
import { AttributionSettingsService } from './settings.service';

@Module({
    imports: [WorkspacesModule, FxModule],
    controllers: [AttributionController, IngestController],
    providers: [
        AttributionService,
        InProcessAttributionQueue,
        PgBossAttributionQueue,
        {
            provide: ATTRIBUTION_QUEUE,
            inject: [
                JobRunner,
                InProcessAttributionQueue,
                PgBossAttributionQueue,
            ],
            useFactory: (
                jobs: JobRunner,
                local: InProcessAttributionQueue,
                durable: PgBossAttributionQueue,
            ) => (jobs.durable ? durable : local),
        },
        IngestKeyGuard,
        IngestService,
        ReportsService,
        AttributionSettingsService,
    ],
    exports: [ATTRIBUTION_QUEUE, ReportsService],
})
export class AttributionModule {}
