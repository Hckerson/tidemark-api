import type { Prisma } from 'generated/prisma/client';
import type { JobRunner, QueueDefinition, SendOptions } from './job-runner';
import { PgBossAttributionQueue } from '@core/attribution/attribution.queue';
import type { AttributionService } from '@core/attribution/attribution.service';
import { PgBossSyncQueue } from '@core/connections/sync.queue';
import type { SyncExecutor } from '@core/connections/sync.executor';
import type { SyncScheduler } from '@core/connections/sync.scheduler';
import { PgBossFxQueue } from '@core/fx/fx.queue';
import type { FxService } from '@core/fx/fx.service';

const fakeRunner = () => {
    const defined = new Map<string, QueueDefinition>();
    const sent: { name: string; data: object; options?: SendOptions }[] = [];
    const runner = {
        define: (queue: QueueDefinition) => defined.set(queue.name, queue),
        send: (name: string, data: object, options?: SendOptions) => {
            sent.push({ name, data, options });
            return Promise.resolve(true);
        },
    };
    return { defined, sent, jobs: runner as unknown as JobRunner };
};

const shape = (defined: Map<string, QueueDefinition>) =>
    [...defined.values()].map(({ name, policy, cron }) => ({
        name,
        policy,
        cron,
    }));

describe('pg-boss queues', () => {
    it('runs syncs exclusive per connection inside the caller transaction, and defers Retry-After as stately', async () => {
        const { defined, sent, jobs } = fakeRunner();
        const executor = {
            run: jest.fn().mockResolvedValue({
                run: { id: 'run-2', connectionId: 'c1' },
                afterSeconds: 120,
            }),
        };
        const queue = new PgBossSyncQueue(
            jobs,
            executor as unknown as SyncExecutor,
            {} as SyncScheduler,
        );
        queue.onModuleInit();
        expect(shape(defined)).toEqual([
            { name: 'sync.run', policy: 'exclusive', cron: undefined },
            { name: 'sync.deferred', policy: 'stately', cron: undefined },
            {
                name: 'sync.hourly',
                policy: 'stately',
                cron: { expression: '0 * * * *', tz: 'UTC' },
            },
            {
                name: 'connections.purge',
                policy: 'stately',
                cron: { expression: '15 3 * * *', tz: 'UTC' },
            },
        ]);

        const tx = {} as Prisma.TransactionClient;
        await queue.enqueue([{ id: 'run-1', connectionId: 'c1' }], tx);
        expect(sent[0]).toEqual({
            name: 'sync.run',
            data: { runId: 'run-1' },
            options: { singletonKey: 'c1', tx },
        });

        await defined.get('sync.run')?.handle({ runId: 'run-1' });
        expect(executor.run).toHaveBeenCalledWith('run-1');
        expect(sent[1]).toEqual({
            name: 'sync.deferred',
            data: { runId: 'run-2' },
            options: { singletonKey: 'c1', startAfter: 120 },
        });
    });

    it('dedupes sale and workspace recomputes by key and keeps customer windows apart', async () => {
        const { defined, sent, jobs } = fakeRunner();
        const attribution = { run: jest.fn().mockResolvedValue(undefined) };
        const queue = new PgBossAttributionQueue(
            jobs,
            attribution as unknown as AttributionService,
        );
        queue.onModuleInit();
        expect(shape(defined).map((q) => [q.name, q.policy])).toEqual([
            ['attribution.sale', 'stately'],
            ['attribution.workspace', 'stately'],
            ['attribution.customer', 'standard'],
        ]);
        await queue.enqueue([
            { name: 'attribution.sale', saleId: 's1' },
            { name: 'attribution.workspace', workspaceId: 'w1' },
            {
                name: 'attribution.customer',
                workspaceId: 'w1',
                customerKey: 'k',
                since: '2026-12-01T00:00:00.000Z',
            },
        ]);
        expect(sent.map((s) => [s.name, s.options?.singletonKey])).toEqual([
            ['attribution.sale', 's1'],
            ['attribution.workspace', 'w1'],
            ['attribution.customer', undefined],
        ]);
        await defined.get('attribution.sale')?.handle({ saleId: 's1' });
        expect(attribution.run).toHaveBeenCalledWith({
            name: 'attribution.sale',
            saleId: 's1',
        });
    });

    it('refreshes rates daily at 16:30 Berlin time', async () => {
        const { defined, jobs } = fakeRunner();
        const fx = { refresh: jest.fn().mockResolvedValue(3) };
        new PgBossFxQueue(jobs, fx as unknown as FxService).onModuleInit();
        expect(shape(defined)).toEqual([
            {
                name: 'fx.refresh',
                policy: 'stately',
                cron: { expression: '30 16 * * *', tz: 'Europe/Berlin' },
            },
        ]);
        await defined.get('fx.refresh')?.handle({});
        expect(fx.refresh).toHaveBeenCalled();
    });
});
