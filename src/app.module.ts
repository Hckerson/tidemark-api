import { Module } from '@nestjs/common';
import { MailModule } from '@common/mail';
import { AuditModule } from '@core/audit/audit.module';
import { APP_GUARD } from '@nestjs/core';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AuthModule } from '@core/auth/auth.module';
import { UsersModule } from '@core/users/users.module';
import { WorkspacesModule } from '@core/workspaces/workspaces.module';
import { ConnectionsModule } from '@core/connections/connections.module';
import { FxModule } from '@core/fx/fx.module';
import { StatsModule } from '@core/stats/stats.module';
import { HealthModule } from '@core/health/health.module';
import { RepoModule } from '@common/repos/repo.module';
import { JobsModule } from '@common/jobs/jobs.module';
import { PrismaModule } from '@common/database/prisma.module';
import { ObservabilityModule } from '@common/observability/observability.module';
import { CacheModule } from '@common/cache/cache.module';
import { RedisThrottlerStorage } from '@common/cache/throttler.storage';
import { THROTTLE_TTL_MS } from '@common/enums/cache';
import { validateEnv } from '@common/config/env.validation';

@Module({
    imports: [
        ConfigModule.forRoot({
            isGlobal: true,
            ignoreEnvFile: process.env.NODE_ENV === 'test',
            validate: validateEnv,
        }),
        PrismaModule,
        ObservabilityModule,
        CacheModule,
        MailModule,
        AuditModule,
        ThrottlerModule.forRootAsync({
            inject: [ConfigService, RedisThrottlerStorage],
            useFactory: (
                config: ConfigService,
                storage: RedisThrottlerStorage,
            ) => ({
                throttlers: [
                    {
                        name: 'default',
                        ttl: THROTTLE_TTL_MS,
                        limit: config.getOrThrow<number>('THROTTLE_LIMIT'),
                    },
                ],
                storage,
            }),
        }),
        RepoModule,
        JobsModule,
        FxModule,
        AuthModule,
        UsersModule,
        // Before WorkspacesModule so GET /workspaces/health is routed ahead of /workspaces/:slug
        ConnectionsModule,
        WorkspacesModule,
        HealthModule,
        StatsModule,
    ],
    providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}
