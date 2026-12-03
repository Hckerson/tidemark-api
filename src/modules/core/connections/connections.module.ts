import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { WorkspacesModule } from '@core/workspaces/workspaces.module';
import { CONNECTORS } from './connector.port';
import { ConnectorRegistry } from './connector.registry';
import { CsvConnector, SandboxConnector } from './connectors';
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
import { InProcessSyncQueue, SYNC_QUEUE } from './sync.queue';
import {
    WorkspaceSpendController,
    WorkspacesHealthController,
} from './workspace-spend.controller';

@Module({
    imports: [WorkspacesModule],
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
        {
            provide: CONNECTORS,
            inject: [ConfigService, SandboxConnector, CsvConnector],
            useFactory: (
                config: ConfigService,
                sandbox: SandboxConnector,
                csv: CsvConnector,
            ) =>
                config.get<boolean>('CONNECTORS_SANDBOX')
                    ? [sandbox, csv]
                    : [csv],
        },
        ConnectorRegistry,
        CredentialVault,
        ConsentService,
        ConnectionsService,
        SpendService,
        SyncExecutor,
        InProcessSyncQueue,
        { provide: SYNC_QUEUE, useExisting: InProcessSyncQueue },
    ],
})
export class ConnectionsModule {}
