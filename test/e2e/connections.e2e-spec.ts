import { HttpStatus } from '@nestjs/common';
import request from 'supertest';
import { PasswordUtil } from '@lib/password';
import { addDays, dayIn } from '@lib/calendar-day';
import { ConnectorErrorCode } from '@common/enums/connections';
import { INVITE_PATH } from '@common/enums/workspace';
import { SandboxConnector } from '@core/connections/connectors';
import { InProcessSyncQueue } from '@core/connections/sync.queue';
import { SyncScheduler } from '@core/connections/sync.scheduler';
import { bootTestApp, type TestAppContext } from '../apitest';

const SECRET = 'correct-horse-battery';
const WS = '/workspaces/acme';

interface Envelope<T> {
    data: T;
    message: string;
    errors?: Record<string, string[]>;
}

interface ConnectionBody {
    id: string;
    status: string;
    kind: string;
    activity: { daysDone: number; daysTotal: number } | null;
    isConversionSource: boolean;
    purgeAfter: string | null;
}

type Person = 'owner' | 'admin' | 'editor' | 'editor2' | 'viewer' | 'outsider';

const bodyOf = <T>(response: request.Response) =>
    (response.body as Envelope<T>).data;

const pathOf = (url: string) => {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search}`;
};

const CSV = [
    'date,campaign_id,campaign_name,ad_group_name,ad_name,spend,impressions,clicks',
    '2026-11-01,c-1,Brand,UK,Video A,10.50,1000,20',
    '2026-11-15,c-1,Brand,UK,Video A,20.00,2000,40',
    '2026-11-30,c-2,Search,EU,Text B,5.25,500,5',
].join('\n');

describe('Connections, consent and spend (e2e)', () => {
    let ctx: TestAppContext;
    let sandbox: SandboxConnector;
    let queue: InProcessSyncQueue;
    const tokens = {} as Record<Person, string>;
    const ids = {} as Record<Person, string>;
    let sandboxId = '';

    const as = (person: Person) => {
        const auth = (req: request.Test) =>
            req.set('Authorization', `Bearer ${tokens[person]}`);
        return {
            get: (path: string) =>
                auth(request(ctx.httpServer).get(`/api${path}`)),
            post: (path: string, body: object = {}) =>
                auth(request(ctx.httpServer).post(`/api${path}`)).send(body),
            patch: (path: string, body: object) =>
                auth(request(ctx.httpServer).patch(`/api${path}`)).send(body),
            delete: (path: string) =>
                auth(request(ctx.httpServer).delete(`/api${path}`)),
            csv: (path: string, csv: string) =>
                auth(request(ctx.httpServer).post(`/api${path}`))
                    .set('Content-Type', 'text/csv')
                    .send(csv),
        };
    };

    /** Runs IC37 through the sandbox consent page and the real callback. */
    const consent = async (
        person: Person,
        decision: 'allow' | 'deny' | 'partial',
        extra: object = {},
    ) => {
        const started = await as(person)
            .post(`${WS}/connections/authorisations`, {
                provider: 'SANDBOX',
                backfillDays: 90,
                ...extra,
            })
            .expect(HttpStatus.CREATED);
        const { authorisationId, url } = bodyOf<{
            authorisationId: string;
            url: string;
        }>(started);
        const page = await request(ctx.httpServer)
            .get(`${pathOf(url)}&decision=${decision}`)
            .expect(HttpStatus.SEE_OTHER);
        const callback = pathOf(page.headers.location);
        const back = await request(ctx.httpServer)
            .get(callback)
            .expect(HttpStatus.SEE_OTHER);
        return { authorisationId, callback, location: back.headers.location };
    };

    const connection = async (id: string) =>
        bodyOf<ConnectionBody>(
            await as('owner')
                .get(`${WS}/connections/${id}`)
                .expect(HttpStatus.OK),
        );

    beforeAll(async () => {
        ctx = await bootTestApp({ inMemory: true });
        sandbox = ctx.app.get(SandboxConnector);
        queue = ctx.app.get(InProcessSyncQueue);
        const passwordHash = await PasswordUtil.hash(SECRET);
        const people: Person[] = [
            'owner',
            'admin',
            'editor',
            'editor2',
            'viewer',
            'outsider',
        ];
        for (const person of people) {
            const email = `${person}@example.com`;
            ids[person] =
                ctx.userRepo?.seed({ fullName: person, email, passwordHash })
                    .id ?? '';
            const login = await request(ctx.httpServer)
                .post('/api/auth/login')
                .send({ email, password: SECRET })
                .expect(HttpStatus.OK);
            tokens[person] = bodyOf<{ accessToken: string }>(login).accessToken;
        }
        await as('owner')
            .post('/workspaces', { name: 'Acme', slug: 'acme' })
            .expect(HttpStatus.CREATED);
        const roles: [Person, string][] = [
            ['admin', 'ADMIN'],
            ['editor', 'EDITOR'],
            ['editor2', 'EDITOR'],
            ['viewer', 'VIEWER'],
        ];
        for (const [person, role] of roles) {
            const email = `${person}@example.com`;
            await as('owner')
                .post(`${WS}/invitations`, { email, role })
                .expect(HttpStatus.CREATED);
            const link = await ctx.mail.linkTo(email, INVITE_PATH);
            await as(person)
                .post(`/invitations/${link}/accept`)
                .expect(HttpStatus.OK);
        }
    });

    afterAll(async () => {
        await queue?.drain();
        await ctx?.close();
    });

    it('lists the providers this deployment can connect', async () => {
        const providers = bodyOf<{ provider: string }[]>(
            await as('viewer')
                .get('/connection-providers')
                .expect(HttpStatus.OK),
        );
        expect(providers.map((p) => p.provider)).toEqual([
            'SANDBOX',
            'CSV',
            'INGEST_API',
        ]);
    });

    it('connects a sandbox account: consent, accounts, Backfilling with progress, then Healthy', async () => {
        const { authorisationId, location } = await consent('editor', 'allow');
        expect(location).toBe(
            `http://localhost:3000/dashboard/acme/connections/new?authorisation=${authorisationId}&outcome=granted`,
        );
        const accounts = bodyOf<
            { externalId: string; alreadyConnected: boolean }[]
        >(
            await as('editor')
                .get(
                    `${WS}/connections/authorisations/${authorisationId}/accounts`,
                )
                .expect(HttpStatus.OK),
        );
        expect(accounts.map((a) => a.alreadyConnected)).toEqual([
            false,
            false,
            false,
        ]);

        const created = bodyOf<ConnectionBody[]>(
            await as('editor')
                .post(`${WS}/connections`, {
                    authorisationId,
                    accountIds: ['sbx-1001'],
                })
                .expect(HttpStatus.CREATED),
        );
        expect(created[0]).toMatchObject({
            status: 'BACKFILLING',
            activity: {
                daysDone: 0,
                daysTotal: 90,
                startedAt: null,
                progress: 0,
                coveredFrom: null,
            },
        });
        sandboxId = created[0].id;

        await queue.drain();
        expect(await connection(sandboxId)).toMatchObject({
            status: 'HEALTHY',
            activity: null,
        });

        const today = dayIn('Europe/London');
        const campaigns = bodyOf<{ items: { spendMinor: number }[] }>(
            await as('viewer')
                .get(`${WS}/campaigns?from=${addDays(today, -100)}&to=${today}`)
                .expect(HttpStatus.OK),
        ).items;
        expect(campaigns).toHaveLength(2);
        expect(campaigns.every((c) => c.spendMinor > 0)).toBe(true);
    });

    it('marks an account already connected and refuses to connect it twice', async () => {
        const { authorisationId } = await consent('editor', 'allow');
        const accounts = bodyOf<
            { externalId: string; alreadyConnected: boolean }[]
        >(
            await as('editor').get(
                `${WS}/connections/authorisations/${authorisationId}/accounts`,
            ),
        );
        expect(
            accounts.find((a) => a.externalId === 'sbx-1001')?.alreadyConnected,
        ).toBe(true);
        await as('editor')
            .post(`${WS}/connections`, {
                authorisationId,
                accountIds: ['sbx-1001'],
            })
            .expect(HttpStatus.CONFLICT);
    });

    it('treats cancel and partial consent as normal outcomes that create nothing', async () => {
        const before = bodyOf<unknown[]>(
            await as('owner').get(`${WS}/connections`),
        ).length;

        const cancelled = await consent('editor', 'deny');
        expect(cancelled.location).toContain('outcome=cancelled');

        const partial = await consent('editor', 'partial');
        expect(partial.location).toContain('outcome=denied_scopes');
        const read = bodyOf<{
            missingScopes: { scope: string; reason: string }[];
        }>(
            await as('editor').get(
                `${WS}/connections/authorisations/${partial.authorisationId}`,
            ),
        );
        expect(read.missingScopes).toEqual([
            {
                scope: 'reporting.read',
                reason: 'Without reporting access, spend cannot be read',
            },
        ]);
        await as('editor')
            .get(
                `${WS}/connections/authorisations/${partial.authorisationId}/accounts`,
            )
            .expect(HttpStatus.CONFLICT);

        expect(
            bodyOf<unknown[]>(await as('owner').get(`${WS}/connections`)),
        ).toHaveLength(before);
    });

    it('refuses a reused state, and hides an attempt from everyone but its starter', async () => {
        const { authorisationId, callback } = await consent('editor', 'allow');
        const replay = await request(ctx.httpServer)
            .get(callback)
            .expect(HttpStatus.SEE_OTHER);
        expect(replay.headers.location).toBe(
            'http://localhost:3000/dashboard?outcome=expired',
        );

        await as('admin')
            .get(`${WS}/connections/authorisations/${authorisationId}`)
            .expect(HttpStatus.NOT_FOUND);
    });

    it('keeps connections inside the workspace and the roles of BR25', async () => {
        await as('outsider')
            .get(`${WS}/connections`)
            .expect(HttpStatus.NOT_FOUND);
        await as('viewer').get(`${WS}/connections`).expect(HttpStatus.OK);
        await as('viewer')
            .post(`${WS}/connections/authorisations`, { provider: 'SANDBOX' })
            .expect(HttpStatus.FORBIDDEN);
        await as('editor')
            .patch(`${WS}/connections/${sandboxId}`, { paused: true })
            .expect(HttpStatus.FORBIDDEN);
        await as('editor')
            .delete(`${WS}/connections/${sandboxId}`)
            .expect(HttpStatus.FORBIDDEN);
    });

    it('pauses and resumes for a manager, and refuses a re-sync while paused', async () => {
        await as('admin')
            .patch(`${WS}/connections/${sandboxId}`, { paused: true })
            .expect(HttpStatus.OK);
        expect((await connection(sandboxId)).status).toBe('PAUSED');
        await as('editor')
            .post(`${WS}/connections/${sandboxId}/sync`)
            .expect(HttpStatus.CONFLICT);

        await as('admin')
            .patch(`${WS}/connections/${sandboxId}`, { paused: false })
            .expect(HttpStatus.OK);
        await queue.drain();
        expect((await connection(sandboxId)).status).toBe('HEALTHY');
    });

    it('opens hourly catch-up runs and waits out a Retry-After before trying again', async () => {
        const scheduler = ctx.app.get(SyncScheduler);
        const runsOf = () =>
            (ctx.connections?.runs ?? []).filter(
                (r) => r.connectionId === sandboxId,
            );
        sandbox.faults.set('sbx-1001', ConnectorErrorCode.RATE_LIMITED);
        expect(
            await scheduler.scheduleDue((runs) => queue.enqueue(runs)),
        ).toBeGreaterThan(0);
        await queue.drain();
        const [failed, deferred] = runsOf().slice(-2);
        expect(failed).toMatchObject({
            kind: 'SCHEDULED',
            status: 'FAILED',
            errorCode: 'RATE_LIMITED',
        });
        expect(deferred).toMatchObject({ kind: 'SCHEDULED', status: 'QUEUED' });
        expect((await connection(sandboxId)).status).toBe('HEALTHY');
        expect(await scheduler.scheduleDue((runs) => queue.enqueue(runs))).toBe(
            0,
        );

        for (
            let waited = 0;
            deferred.status === 'QUEUED' && waited < 50;
            waited += 1
        ) {
            await new Promise((resolve) => setTimeout(resolve, 100));
            await queue.drain();
        }
        expect(deferred.status).toBe('SUCCEEDED');
    });

    it('goes Expired when the platform revokes access, and only the creator Editor or a manager reconnects', async () => {
        sandbox.faults.set('sbx-1001', ConnectorErrorCode.AUTH_EXPIRED);
        await as('editor')
            .post(`${WS}/connections/${sandboxId}/sync`)
            .expect(HttpStatus.ACCEPTED);
        await queue.drain();
        expect((await connection(sandboxId)).status).toBe('EXPIRED');
        expect(
            bodyOf<{ hasFailure: boolean }[]>(
                await as('editor').get('/workspaces/health'),
            )[0].hasFailure,
        ).toBe(true);
        await as('editor')
            .post(`${WS}/connections/${sandboxId}/sync`)
            .expect(HttpStatus.CONFLICT);

        await as('editor2')
            .post(`${WS}/connections/authorisations`, {
                provider: 'SANDBOX',
                connectionId: sandboxId,
            })
            .expect(HttpStatus.FORBIDDEN);

        const { authorisationId } = await consent('editor', 'allow', {
            connectionId: sandboxId,
        });
        const reconnected = bodyOf<ConnectionBody>(
            await as('editor')
                .post(`${WS}/connections/${sandboxId}/reconnect`, {
                    authorisationId,
                })
                .expect(HttpStatus.OK),
        );
        expect(reconnected.status).toBe('BACKFILLING');
        await queue.drain();
        expect((await connection(sandboxId)).status).toBe('HEALTHY');
    });

    it('imports a month of spend to a manual connection, all or nothing', async () => {
        const manual = bodyOf<ConnectionBody>(
            await as('editor')
                .post(`${WS}/connections/manual`, {
                    kind: 'AD_ACCOUNT',
                    channel: 'META',
                    name: 'Meta (manual)',
                    currency: 'GBP',
                    timezone: 'Europe/London',
                })
                .expect(HttpStatus.CREATED),
        );
        expect(manual.status).toBe('CONNECTING');
        const imports = `${WS}/connections/${manual.id}/spend-imports`;

        const dry = bodyOf<{ dryRun: boolean; rows: number; import: unknown }>(
            await as('editor')
                .csv(`${imports}?filename=nov.csv&dryRun=true`, CSV)
                .expect(HttpStatus.CREATED),
        );
        expect(dry).toMatchObject({ dryRun: true, rows: 3, import: null });
        expect((await connection(manual.id)).status).toBe('CONNECTING');

        const bad = await as('editor')
            .csv(
                `${imports}?filename=bad.csv`,
                `${CSV}\n2026-11-02,c-1,Brand,UK,Video A,1.234,1,1`,
            )
            .expect(HttpStatus.UNPROCESSABLE_ENTITY);
        expect((bad.body as Envelope<unknown>).errors).toEqual({
            'line 5, spend': ['Use a plain amount with up to 2 decimal places'],
        });

        await as('editor')
            .csv(`${imports}?filename=nov.csv`, CSV)
            .expect(HttpStatus.CREATED);
        expect((await connection(manual.id)).status).toBe('HEALTHY');
        const again = bodyOf<{ duplicate: boolean }>(
            await as('editor')
                .csv(`${imports}?filename=nov-copy.csv`, CSV)
                .expect(HttpStatus.CREATED),
        );
        expect(again.duplicate).toBe(true);

        const campaigns = bodyOf<{
            items: { connectionId: string; name: string; spendMinor: number }[];
        }>(
            await as('viewer')
                .get(`${WS}/campaigns?from=2026-11-01&to=2026-11-30`)
                .expect(HttpStatus.OK),
        ).items.filter((c) => c.connectionId === manual.id);
        expect(campaigns.map((c) => [c.name, c.spendMinor])).toEqual([
            ['Brand', 3050],
            ['Search', 525],
        ]);
        const daily = bodyOf<{ date: string }[]>(
            await as('viewer').get(`${WS}/spend?from=2026-11-01&to=2026-11-30`),
        );
        expect(daily.map((d) => d.date)).toEqual(
            expect.arrayContaining(['2026-11-01', '2026-11-15', '2026-11-30']),
        );
        await as('editor')
            .csv(
                `${WS}/connections/${sandboxId}/spend-imports?filename=x.csv`,
                CSV,
            )
            .expect(HttpStatus.CONFLICT);
    });

    it('makes the first sale source the conversion source, which only managers change', async () => {
        const workspace = async () =>
            bodyOf<{ workspace: { deduplication: boolean } }>(
                await as('owner').get(WS),
            ).workspace;
        expect((await workspace()).deduplication).toBe(false);

        const shop = bodyOf<ConnectionBody>(
            await as('editor')
                .post(`${WS}/connections/manual`, {
                    kind: 'SALE_SOURCE',
                    name: 'Shop orders',
                    currency: 'GBP',
                    timezone: 'Europe/London',
                })
                .expect(HttpStatus.CREATED),
        );
        expect(shop.isConversionSource).toBe(true);
        expect((await workspace()).deduplication).toBe(true);

        await as('editor')
            .patch(`${WS}/conversion-source`, { connectionId: null })
            .expect(HttpStatus.FORBIDDEN);
        await as('admin')
            .patch(`${WS}/conversion-source`, { connectionId: sandboxId })
            .expect(HttpStatus.UNPROCESSABLE_ENTITY);
        await as('admin')
            .patch(`${WS}/conversion-source`, { connectionId: null })
            .expect(HttpStatus.OK);
        expect((await workspace()).deduplication).toBe(false);
    });

    it('disconnects into the 30-day recovery window and drops it from spend', async () => {
        await as('owner')
            .delete(`${WS}/connections/${sandboxId}`)
            .expect(HttpStatus.NO_CONTENT);
        const removed = await connection(sandboxId);
        expect(removed.status).toBe('DISCONNECTED');
        expect(removed.purgeAfter).not.toBeNull();

        const today = dayIn('Europe/London');
        const campaigns = bodyOf<{ items: { connectionId: string }[] }>(
            await as('viewer').get(
                `${WS}/campaigns?from=${addDays(today, -100)}&to=${today}`,
            ),
        ).items;
        expect(campaigns.some((c) => c.connectionId === sandboxId)).toBe(false);
    });

    it('purges a disconnected connection only once its recovery window has passed', async () => {
        const scheduler = ctx.app.get(SyncScheduler);
        const purgeAfter = (await connection(sandboxId)).purgeAfter as string;
        expect(
            await scheduler.purge(new Date(Date.parse(purgeAfter) - 1000)),
        ).toBe(0);
        await as('owner')
            .get(`${WS}/connections/${sandboxId}`)
            .expect(HttpStatus.OK);
        expect(
            await scheduler.purge(new Date(Date.parse(purgeAfter) + 1000)),
        ).toBe(1);
        await as('owner')
            .get(`${WS}/connections/${sandboxId}`)
            .expect(HttpStatus.NOT_FOUND);
        expect(
            ctx.connections?.runs.some((r) => r.connectionId === sandboxId),
        ).toBe(false);

        const trail = bodyOf<
            {
                action: string;
                actorKind: string;
                actorLabel: string;
                targetId: string;
            }[]
        >(
            await as('admin')
                .get(`${WS}/audit-events?limit=100`)
                .expect(HttpStatus.OK),
        );
        expect(trail.filter((e) => e.action === 'connection.purged')).toEqual([
            expect.objectContaining({
                actorKind: 'SYSTEM',
                actorLabel: 'Tidemark (scheduled job)',
                targetId: sandboxId,
            }),
        ]);
        expect(
            trail.find((e) => e.action === 'connection.removed')?.actorLabel,
        ).toBe('owner');
        await as('viewer')
            .get(`${WS}/audit-events`)
            .expect(HttpStatus.FORBIDDEN);
    });

    it('answers PG13 health in one call for my memberships only', async () => {
        const health = bodyOf<
            { slug: string; connectionsNotHealthy: number }[]
        >(await as('editor').get('/workspaces/health').expect(HttpStatus.OK));
        expect(health).toEqual([
            expect.objectContaining({
                slug: 'acme',
                connectionsNotHealthy: 1,
                hasFailure: false,
                pacing: null,
            }),
        ]);
        expect(
            bodyOf<unknown[]>(await as('outsider').get('/workspaces/health')),
        ).toEqual([]);
    });

    it('audits every connection action and never returns a credential', async () => {
        const trail = bodyOf<{ action: string }[]>(
            await as('admin')
                .get(`${WS}/audit-events?limit=100`)
                .expect(HttpStatus.OK),
        ).map((event) => event.action);
        expect(trail).toEqual(
            expect.arrayContaining([
                'connection.added',
                'connection.paused',
                'connection.resumed',
                'connection.resync_requested',
                'connection.reconnected',
                'connection.removed',
                'conversion_source.changed',
                'spend.imported',
            ]),
        );
        const listed = JSON.stringify(
            (await as('owner').get(`${WS}/connections`)).body,
        );
        expect(listed).not.toMatch(/secret|keyId|token|credential/i);
    });
});
