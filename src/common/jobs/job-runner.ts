import {
    Injectable,
    Logger,
    type OnApplicationBootstrap,
    type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { PgBoss } from 'pg-boss';
import type { Prisma } from 'generated/prisma/client';
import { NodeEnv } from '@common/enums/env';
import {
    JOB_RETRY_DELAY_SECONDS,
    JOB_RETRY_LIMIT,
    JOB_STOP_TIMEOUT_MS,
    JobRunnerKind,
    type JobPolicy,
} from '@common/enums/jobs';

export interface QueueDefinition {
    name: string;
    policy: JobPolicy;
    cron?: { expression: string; tz: string };
    handle(data: unknown): Promise<void>;
}

export interface SendOptions {
    singletonKey?: string;
    startAfter?: number;
    /** Sends inside this Prisma transaction, so a rollback drops the job too (fromPrisma). */
    tx?: Prisma.TransactionClient;
}

type PgBossModule = typeof import('pg-boss');

/**
 * Durable jobs on pg-boss (connections-and-spend.md decision 6). Feature queues define
 * their queues here; pg-boss is loaded and started only when JOB_RUNNER is pgboss.
 */
@Injectable()
export class JobRunner
    implements OnApplicationBootstrap, OnApplicationShutdown
{
    private readonly logger = new Logger(JobRunner.name);
    private readonly queues = new Map<string, QueueDefinition>();
    private lib?: PgBossModule;
    private boss?: PgBoss;

    constructor(private readonly config: ConfigService) {}

    get durable(): boolean {
        const kind =
            this.config.get<JobRunnerKind>('JOB_RUNNER') ??
            (this.config.get<NodeEnv>('NODE_ENV') === NodeEnv.TEST
                ? JobRunnerKind.IN_PROCESS
                : JobRunnerKind.PG_BOSS);
        return kind === JobRunnerKind.PG_BOSS;
    }

    define(queue: QueueDefinition): void {
        this.queues.set(queue.name, queue);
    }

    async onApplicationBootstrap(): Promise<void> {
        if (!this.durable) return;
        this.lib = await import('pg-boss');
        const boss = new this.lib.PgBoss({
            connectionString: this.config.getOrThrow<string>('DATABASE_URL'),
        });
        boss.on('error', (error: unknown) =>
            this.logger.error('pg-boss error', error),
        );
        await boss.start();
        for (const queue of this.queues.values()) {
            const options = {
                policy: queue.policy,
                retryLimit: JOB_RETRY_LIMIT,
                retryDelay: JOB_RETRY_DELAY_SECONDS,
                retryBackoff: true,
            };
            if (await boss.getQueue(queue.name))
                await boss.updateQueue(queue.name, options);
            else await boss.createQueue(queue.name, options);
            if (queue.cron) {
                await boss.schedule(
                    queue.name,
                    queue.cron.expression,
                    {},
                    { tz: queue.cron.tz },
                );
            }
            await boss.work(queue.name, async ([job]) =>
                queue.handle(job.data),
            );
        }
        this.boss = boss;
    }

    /** False when the queue's policy already holds a job for this key (pg-boss returns null). */
    async send(
        name: string,
        data: object,
        { singletonKey, startAfter, tx }: SendOptions = {},
    ) {
        if (!this.boss || !this.lib)
            throw new Error(`Job runner not started; cannot send ${name}`);
        const id = await this.boss.send(name, data, {
            singletonKey,
            startAfter,
            ...(tx && { db: this.lib.fromPrisma(tx) }),
        });
        return id !== null;
    }

    async onApplicationShutdown(): Promise<void> {
        await this.boss?.stop({ graceful: true, timeout: JOB_STOP_TIMEOUT_MS });
    }
}
