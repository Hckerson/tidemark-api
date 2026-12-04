import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { WorkspacesModule } from '@core/workspaces/workspaces.module';
import { CONNECTORS } from './connector.port';
import { ConnectorRegistry } from './connector.registry';
import { CsvConnector, IngestConnector, SandboxConnector } from './connectors';
import { AttributionModule } from '@core/attribution/attribution.module';
import { ConnectionsController } from './connections.controller';
import { ConnectionsService } from './connections.service';
import { ConsentService } from './consent.service';
import { CredentialVault } from './credential-vault';
import {
    ConnectionProvidersController,
    OAuthController,
} from './oauth.controller';
import { SpendService } from './spend.service';
import { SyncExecutor } from './sync.executor';
import { JobRunner } from '@common/jobs/job-runner';
import { InProcessSyncQueue, PgBossSyncQueue, SYNC_QUEUE } from './sync.queue';
import { SyncScheduler } from './sync.scheduler';
import {
    WorkspaceSpendController,
    WorkspacesHealthController,
} from './workspace-spend.controller';

@Module({
    imports: [WorkspacesModule, AttributionModule],
    controllers: [
        WorkspacesHealthController,
        ConnectionProvidersController,
        OAuthController,
        ConnectionsController,
        WorkspaceSpendController,
    ],
    providers: [
        SandboxConnector,
        CsvConnector,
        IngestConnector,
        {
            provide: CONNECTORS,
            inject: [
                ConfigService,
                SandboxConnector,
                CsvConnector,
                IngestConnector,
            ],
            useFactory: (
                config: ConfigService,
                sandbox: SandboxConnector,
                csv: CsvConnector,
                ingest: IngestConnector,
            ) =>
                config.get<boolean>('CONNECTORS_SANDBOX')
                    ? [sandbox, csv, ingest]
                    : [csv, ingest],
        },
        ConnectorRegistry,
        CredentialVault,
        ConsentService,
        ConnectionsService,
        SpendService,
        SyncExecutor,
        SyncScheduler,
        InProcessSyncQueue,
        PgBossSyncQueue,
        {
            provide: SYNC_QUEUE,
            inject: [JobRunner, InProcessSyncQueue, PgBossSyncQueue],
            useFactory: (
                jobs: JobRunner,
                local: InProcessSyncQueue,
                durable: PgBossSyncQueue,
            ) => (jobs.durable ? durable : local),
        },
    ],
})
export class ConnectionsModule {}
