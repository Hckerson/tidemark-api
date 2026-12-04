import { HttpStatus } from '@nestjs/common';
import request from 'supertest';
import { PasswordUtil } from '@lib/password';
import { INVITE_PATH } from '@common/enums/workspace';
import { InProcessAttributionQueue } from '@core/attribution/attribution.queue';
import { InProcessSyncQueue } from '@core/connections/sync.queue';
import { bootTestApp, type TestAppContext } from '../apitest';

const SECRET = 'correct-horse-battery';
const WS = '/workspaces/acme';
const NOV = 'from=2026-11-01&to=2026-11-30';
const MODELS = [
    'FIRST_TOUCH',
    'LAST_TOUCH',
    'LINEAR',
    'POSITION_BASED',
] as const;

type Person = 'owner' | 'viewer' | 'outsider';
type Model = (typeof MODELS)[number];

interface Envelope<T> {
    data: T;
    errors?: Record<string, string[]>;
}

interface Receipt {
    netMinor: number;
    credited: boolean;
    startedBy: { name: string } | null;
    closedBy: { name: string } | null;
    touches: {
        campaign: { name: string };
        ad: { name: string } | null;
        credit: Record<Model, number>;
    }[];
}

const bodyOf = <T>(response: request.Response) =>
    (response.body as Envelope<T>).data;

const SPEND = [
    'date,campaign_id,campaign_name,ad_group_name,ad_name,spend,impressions,clicks,conversions,conversion_value',
    '2026-11-10,c-1,Brand,UK,Video A,30.50,1000,20,2,150.00',
    '2026-11-12,c-2,Search,EU,Text B,5.25,500,5,1,80.00',
].join('\n');

const customer = { email: 'Shopper@Example.com' };
const touch = (id: string, occurredAt: string, utm: object) => ({
    id,
    occurredAt,
    customer,
    utm,
});
const TOUCHES = [
    touch('t1', '2026-11-10T09:00:00Z', { id: 'c-1', content: 'Video A' }),
    touch('t2', '2026-11-12T09:00:00Z', { campaign: 'brand' }),
    touch('t3', '2026-11-14T09:00:00Z', { campaign: 'Search' }),
    touch('t4', '2026-11-14T10:00:00Z', { campaign: 'Unknown' }),
    { id: 't5', occurredAt: '2026-11-14T10:00:00Z', customer: {} },
];
const SALE = {
    id: 'order-1',
    occurredAt: '2026-11-15T12:00:00Z',
    amount: '100.01',
    currency: 'GBP',
    customer,
};

describe('Sales, touchpoints and attribution (e2e)', () => {
    let ctx: TestAppContext;
    let attribution: InProcessAttributionQueue;
    const tokens = {} as Record<Person, string>;
    let sourceId = '';
    let key = '';
    let saleId = '';

    const as = (person: Person) => {
        const auth = (req: request.Test) =>
            req.set('Authorization', `Bearer ${tokens[person]}`);
        const server = () => request(ctx.httpServer);
        return {
            get: (path: string) => auth(server().get(`/api${path}`)),
            post: (path: string, body: object = {}) =>
                auth(server().post(`/api${path}`)).send(body),
            patch: (path: string, body: object) =>
                auth(server().patch(`/api${path}`)).send(body),
            delete: (path: string) => auth(server().delete(`/api${path}`)),
            csv: (path: string, csv: string) =>
                auth(server().post(`/api${path}`))
                    .set('Content-Type', 'text/csv')
                    .send(csv),
        };
    };
    const ingest = (path: string, body: object, bearer = key) =>
        request(ctx.httpServer)
            .post(`/api/ingest/${path}`)
            .set('Authorization', `Bearer ${bearer}`)
            .send(body);
    const manual = async (person: Person, slug: string, body: object) =>
        bodyOf<{ id: string; isConversionSource: boolean }>(
            await as(person)
                .post(`/workspaces/${slug}/connections/manual`, {
                    currency: 'GBP',
                    timezone: 'UTC',
                    ...body,
                })
                .expect(HttpStatus.CREATED),
        );
    const receipt = async () =>
        bodyOf<Receipt>(
            await as('viewer')
                .get(`${WS}/conversions/${saleId}`)
                .expect(HttpStatus.OK),
        );
    const creditOf = (r: Receipt, model: Model) =>
        r.touches.map((t) => t.credit[model]);

    beforeAll(async () => {
        ctx = await bootTestApp({ inMemory: true });
        attribution = ctx.app.get(InProcessAttributionQueue);
        const passwordHash = await PasswordUtil.hash(SECRET);
        for (const person of ['owner', 'viewer', 'outsider'] as Person[]) {
            const email = `${person}@example.com`;
            ctx.userRepo?.seed({ fullName: person, email, passwordHash });
            const login = await request(ctx.httpServer)
                .post('/api/auth/login')
                .send({ email, password: SECRET })
                .expect(HttpStatus.OK);
            tokens[person] = bodyOf<{ accessToken: string }>(login).accessToken;
        }
        for (const [person, slug] of [
            ['owner', 'acme'],
            ['outsider', 'other'],
        ] as const) {
            await as(person)
                .post('/workspaces', {
                    name: slug,
                    slug,
                    currency: 'GBP',
                    timezone: 'UTC',
                })
                .expect(HttpStatus.CREATED);
        }
        await as('owner')
            .post(`${WS}/invitations`, {
                email: 'viewer@example.com',
                role: 'VIEWER',
            })
            .expect(HttpStatus.CREATED);
        const link = await ctx.mail.linkTo('viewer@example.com', INVITE_PATH);
        await as('viewer')
            .post(`/invitations/${link}/accept`)
            .expect(HttpStatus.OK);

        const ads = await manual('owner', 'acme', {
            kind: 'AD_ACCOUNT',
            channel: 'META',
            name: 'Meta',
        });
        await as('owner')
            .csv(
                `${WS}/connections/${ads.id}/spend-imports?filename=nov.csv`,
                SPEND,
            )
            .expect(HttpStatus.CREATED);
    });

    afterAll(async () => {
        await attribution?.drain();
        await ctx?.app.get(InProcessSyncQueue).drain();
        await ctx?.close();
    });

    it('reports platform claims with no credit until a conversion source exists', async () => {
        const recon = bodyOf<{
            deduplication: boolean;
            converted: boolean;
            totals: object[];
        }>(
            await as('viewer')
                .get(`${WS}/attribution/reconciliation?${NOV}`)
                .expect(HttpStatus.OK),
        );
        expect(recon).toMatchObject({
            deduplication: false,
            converted: true,
            currency: 'GBP',
        });
        expect(recon.totals).toEqual([
            {
                currency: 'GBP',
                claimedRevenueMinor: 23000,
                deduplicatedSalesMinor: null,
                overClaimedMinor: null,
            },
        ]);
        const campaigns = bodyOf<{
            items: { creditedRevenueMinor: number | null }[];
            totals: object;
        }>(
            await as('viewer')
                .get(`${WS}/campaigns?${NOV}`)
                .expect(HttpStatus.OK),
        );
        expect(campaigns.totals).toEqual({
            currency: 'GBP',
            converted: true,
            spendMinor: 3575,
            creditedRevenueMinor: null,
            impressions: 1500,
            clicks: 25,
            unconverted: [],
        });
        expect(
            campaigns.items.every((c) => c.creditedRevenueMinor === null),
        ).toBe(true);
    });

    it('creates an API sale source and a key shown once, for managers only', async () => {
        await as('owner')
            .post(`${WS}/connections/manual`, {
                kind: 'AD_ACCOUNT',
                provider: 'INGEST_API',
                name: 'x',
                currency: 'GBP',
                timezone: 'UTC',
            })
            .expect(HttpStatus.UNPROCESSABLE_ENTITY);
        const source = await manual('owner', 'acme', {
            kind: 'SALE_SOURCE',
            provider: 'INGEST_API',
            name: 'Shop API',
        });
        expect(source.isConversionSource).toBe(true);
        sourceId = source.id;
        const keys = `${WS}/connections/${sourceId}/ingest-keys`;
        await as('viewer').post(keys).expect(HttpStatus.FORBIDDEN);
        const created = bodyOf<{ key: string; prefix: string }>(
            await as('owner').post(keys).expect(HttpStatus.CREATED),
        );
        expect(created.key).toMatch(/^tmk_/);
        expect(created.key.startsWith(created.prefix)).toBe(true);
        key = created.key;
        const listed = bodyOf<object[]>(
            await as('owner').get(keys).expect(HttpStatus.OK),
        );
        expect(listed).toHaveLength(1);
        expect(listed[0]).not.toHaveProperty('key');
    });

    it('refuses ingest without a live key', async () => {
        await ingest('sales', { sales: [SALE] }, 'tmk_not-a-key').expect(
            HttpStatus.UNAUTHORIZED,
        );
        await request(ctx.httpServer)
            .post('/api/ingest/sales')
            .send({ sales: [SALE] })
            .expect(HttpStatus.UNAUTHORIZED);
    });

    it('ingests touchpoints and a sale, reporting invalid items by index', async () => {
        const touches = bodyOf<{
            accepted: number;
            rejected: { index: number }[];
        }>(
            await ingest('touchpoints', { touchpoints: TOUCHES }).expect(
                HttpStatus.ACCEPTED,
            ),
        );
        expect(touches).toMatchObject({
            accepted: 4,
            rejected: [{ index: 4 }],
        });
        const sales = bodyOf<{ accepted: number; duplicates: number }>(
            await ingest('sales', { sales: [SALE] }).expect(
                HttpStatus.ACCEPTED,
            ),
        );
        expect(sales).toMatchObject({ accepted: 1, duplicates: 0 });
        const again = bodyOf<{ duplicates: number }>(
            await ingest('sales', { sales: [SALE] }).expect(
                HttpStatus.ACCEPTED,
            ),
        );
        expect(again.duplicates).toBe(1);
        await attribution.drain();
    });

    it('lists the sale and shows its receipt: started by, closed by, credit summing to the sale', async () => {
        const page = bodyOf<{
            deduplication: boolean;
            items: { id: string; credited: boolean; touches: number }[];
        }>(
            await as('viewer')
                .get(`${WS}/conversions?${NOV}`)
                .expect(HttpStatus.OK),
        );
        expect(page.deduplication).toBe(true);
        expect(page.items).toHaveLength(1);
        saleId = page.items[0].id;

        const detail = bodyOf<{ dataFrom: string | null }>(
            await as('viewer').get(WS).expect(HttpStatus.OK),
        );
        expect(detail.dataFrom).toBe('2026-11-10');
        const source = bodyOf<{ dataFrom: string | null }>(
            await as('viewer')
                .get(`${WS}/connections/${sourceId}`)
                .expect(HttpStatus.OK),
        );
        expect(source.dataFrom).toBe('2026-11-15');
        const r = await receipt();
        expect(r).toMatchObject({
            netMinor: 10001,
            credited: true,
            startedBy: { name: 'Brand' },
            closedBy: { name: 'Search' },
        });
        expect(
            r.touches.map((t) => [t.campaign.name, t.ad?.name ?? null]),
        ).toEqual([
            ['Brand', 'Video A'],
            ['Brand', null],
            ['Search', null],
        ]);
        for (const model of MODELS) {
            expect(creditOf(r, model).reduce((a, b) => a + b, 0)).toBe(10001);
        }
        expect(creditOf(r, 'FIRST_TOUCH')).toEqual([10001, 0, 0]);
        expect(creditOf(r, 'LINEAR')).toEqual([3335, 3333, 3333]);
        expect(creditOf(r, 'POSITION_BASED')).toEqual([4001, 2000, 4000]);
        await as('outsider')
            .get(`${WS}/conversions/${saleId}`)
            .expect(HttpStatus.NOT_FOUND);
    });

    it('credits campaigns, models and reconciliation from the conversion source', async () => {
        type Page = {
            items: {
                name: string;
                creditedRevenueMinor: number;
                returnRatio: number;
            }[];
            total: number;
            nextCursor: string | null;
            totals: { creditedRevenueMinor: number };
        };
        const page = async (query: string) =>
            bodyOf<Page>(
                await as('viewer')
                    .get(`${WS}/campaigns?${NOV}&model=LINEAR${query}`)
                    .expect(HttpStatus.OK),
            );
        const campaigns = (await page('')).items;
        expect(campaigns.map((c) => [c.name, c.creditedRevenueMinor])).toEqual([
            ['Brand', 6668],
            ['Search', 3333],
        ]);
        expect(campaigns[0].returnRatio).toBeCloseTo(6668 / 3050);

        const first = await page('&sort=name&dir=desc&limit=1');
        expect(first).toMatchObject({
            total: 2,
            totals: { creditedRevenueMinor: 10001 },
        });
        expect(first.items.map((c) => c.name)).toEqual(['Search']);
        const second = await page(
            `&sort=name&dir=desc&limit=1&cursor=${first.nextCursor}`,
        );
        expect(second.items.map((c) => c.name)).toEqual(['Brand']);
        expect(second.nextCursor).toBeNull();
        await as('viewer')
            .get(`${WS}/campaigns?${NOV}&sort=colour`)
            .expect(HttpStatus.UNPROCESSABLE_ENTITY);

        const models = bodyOf<{
            rows: { key: string; credit: Record<Model, number> }[];
        }>(
            await as('viewer')
                .get(`${WS}/attribution/models?${NOV}&by=channel`)
                .expect(HttpStatus.OK),
        );
        expect(models.rows).toEqual([
            expect.objectContaining({
                key: 'META',
                credit: Object.fromEntries(MODELS.map((m) => [m, 10001])),
            }),
        ]);

        const recon = bodyOf<{ totals: object[]; platforms: object[] }>(
            await as('viewer')
                .get(`${WS}/attribution/reconciliation?${NOV}`)
                .expect(HttpStatus.OK),
        );
        expect(recon.totals).toEqual([
            {
                currency: 'GBP',
                claimedRevenueMinor: 23000,
                deduplicatedSalesMinor: 10001,
                overClaimedMinor: 12999,
            },
        ]);
        expect(recon.platforms).toEqual([
            expect.objectContaining({
                channel: 'META',
                claimedConversions: 3,
                creditedMinor: 10001,
            }),
        ]);
    });

    it('shapes the overview per home view', async () => {
        const view = async (variant: string) =>
            bodyOf<Record<string, unknown>>(
                await as('viewer')
                    .get(`${WS}/overview?${NOV}&variant=${variant}`)
                    .expect(HttpStatus.OK),
            );
        const marketer = await view('MARKETER');
        expect(marketer.totals).toEqual([
            expect.objectContaining({
                currency: 'GBP',
                spendMinor: 3575,
                creditedMinor: 10001,
            }),
        ]);
        expect(marketer).toHaveProperty('campaigns');
        expect(marketer.prior).toEqual({
            from: '2026-10-02',
            to: '2026-10-31',
        });
        expect(Object.keys(await view('FINANCE'))).toEqual(
            expect.arrayContaining(['channels', 'connections']),
        );
        expect(await view('GROWTH_LEAD')).toHaveProperty(
            'connectionsNotHealthy',
        );
        expect(await view('EXECUTIVE')).not.toHaveProperty('channels');
    });

    it('recomputes credit when the lookback window changes', async () => {
        await as('viewer')
            .patch(`${WS}/attribution/settings`, { lookbackDays: 3 })
            .expect(HttpStatus.FORBIDDEN);
        await as('owner')
            .patch(`${WS}/attribution/settings`, { lookbackDays: 0 })
            .expect(HttpStatus.UNPROCESSABLE_ENTITY);
        await as('owner')
            .patch(`${WS}/attribution/settings`, { lookbackDays: 3 })
            .expect(HttpStatus.OK);
        await attribution.drain();
        const r = await receipt();
        expect(r).toMatchObject({
            startedBy: { name: 'Search' },
            closedBy: { name: 'Search' },
        });
        expect(creditOf(r, 'LINEAR')).toEqual([10001]);
    });

    it('imports sales and touchpoints from CSV, all or nothing, to a non-credited source', async () => {
        const shop = await manual('owner', 'acme', {
            kind: 'SALE_SOURCE',
            name: 'Shop CSV',
        });
        expect(shop.isConversionSource).toBe(false);
        const path = `${WS}/connections/${shop.id}/sales-imports`;
        const rows =
            'order_id,occurred_at,amount,currency,customer_email\no-1,2026-11-20T10:00:00Z,12.00,GBP,a@b.co';
        const bad = await as('owner')
            .csv(path, `${rows}\no-2,2026-11-21T10:00:00Z,1.234,GBP,a@b.co`)
            .expect(HttpStatus.UNPROCESSABLE_ENTITY);
        expect((bad.body as Envelope<unknown>).errors).toEqual({
            'line 3, amount': ['Use up to 2 decimal places'],
        });
        expect(
            bodyOf<{ accepted: number }>(
                await as('owner').csv(path, rows).expect(HttpStatus.CREATED),
            ).accepted,
        ).toBe(1);
        expect(
            bodyOf<{ duplicates: number }>(
                await as('owner').csv(path, rows).expect(HttpStatus.CREATED),
            ).duplicates,
        ).toBe(1);
        const touches =
            'event_id,occurred_at,customer_email,utm_campaign\ne-1,2026-11-19T10:00:00Z,a@b.co,Brand';
        await as('owner')
            .csv(`${WS}/connections/${shop.id}/touchpoint-imports`, touches)
            .expect(HttpStatus.CREATED);
        await as('owner')
            .csv(`${WS}/connections/${sourceId}/sales-imports`, rows)
            .expect(HttpStatus.CONFLICT);
        await attribution.drain();

        const page = bodyOf<{
            items: {
                source: { name: string };
                credited: boolean;
                campaigns: object[];
                startedBy: { name: string } | null;
            }[];
        }>(
            await as('viewer')
                .get(`${WS}/conversions?${NOV}`)
                .expect(HttpStatus.OK),
        );
        expect(page.items[0]).toMatchObject({
            source: { name: 'Shop CSV' },
            credited: false,
            campaigns: [],
            startedBy: { name: 'Brand' },
        });

        type Sales = {
            items: { amountMinor: number }[];
            total: number;
            nextCursor: string | null;
            totals: object;
        };
        const byAmount = async (cursor = '') =>
            bodyOf<Sales>(
                await as('viewer')
                    .get(
                        `${WS}/conversions?${NOV}&sort=amountMinor&dir=asc&limit=1${cursor}`,
                    )
                    .expect(HttpStatus.OK),
            );
        const cheapest = await byAmount();
        expect(cheapest.items.map((i) => i.amountMinor)).toEqual([1200]);
        expect(cheapest.total).toBe(2);
        expect(cheapest.totals).toEqual({
            currency: 'GBP',
            amountMinor: 11201,
            refundedMinor: 0,
            netMinor: 11201,
            sales: 2,
            converted: true,
            unconverted: [],
        });
        const next = await byAmount(`&cursor=${cheapest.nextCursor}`);
        expect(next.items.map((i) => i.amountMinor)).toEqual([10001]);
        expect(next.nextCursor).toBeNull();
    });

    it('revokes a key, after which ingest is refused', async () => {
        const keys = `${WS}/connections/${sourceId}/ingest-keys`;
        const [live] = bodyOf<{ id: string }[]>(await as('owner').get(keys));
        await as('owner')
            .delete(`${keys}/${live.id}`)
            .expect(HttpStatus.NO_CONTENT);
        await as('owner')
            .delete(`${keys}/${live.id}`)
            .expect(HttpStatus.NOT_FOUND);
        await ingest('sales', { sales: [SALE] }).expect(
            HttpStatus.UNAUTHORIZED,
        );
    });

    it('keeps one workspace key out of another workspace', async () => {
        const other = await manual('outsider', 'other', {
            kind: 'SALE_SOURCE',
            provider: 'INGEST_API',
            name: 'Other shop',
        });
        const { key: otherKey } = bodyOf<{ key: string }>(
            await as('outsider')
                .post(`/workspaces/other/connections/${other.id}/ingest-keys`)
                .expect(HttpStatus.CREATED),
        );
        await ingest(
            'sales',
            { sales: [{ ...SALE, id: 'theirs' }] },
            otherKey,
        ).expect(HttpStatus.ACCEPTED);
        await attribution.drain();
        const page = bodyOf<{ items: object[] }>(
            await as('viewer').get(`${WS}/conversions?${NOV}`),
        );
        expect(page.items).toHaveLength(2);
        await as('outsider')
            .get(`${WS}/connections/${sourceId}/ingest-keys`)
            .expect(HttpStatus.NOT_FOUND);
    });

    it('converts every figure into the workspace currency at stored rates, or says it could not', async () => {
        const usd = await manual('outsider', 'other', {
            kind: 'AD_ACCOUNT',
            channel: 'GOOGLE_ADS',
            name: 'Google (USD)',
            currency: 'USD',
        });
        await as('outsider')
            .csv(
                `/workspaces/other/connections/${usd.id}/spend-imports?filename=usd.csv`,
                SPEND,
            )
            .expect(HttpStatus.CREATED);
        ctx.fx?.rows.push(
            { base: 'EUR', quote: 'GBP', rate: 0.8, observedOn: '2026-11-09' },
            { base: 'EUR', quote: 'USD', rate: 1, observedOn: '2026-11-09' },
        );
        type Recon = { currency: string; converted: boolean; totals: object[] };
        const recon = async () =>
            bodyOf<Recon>(
                await as('outsider')
                    .get(`/workspaces/other/attribution/reconciliation?${NOV}`)
                    .expect(HttpStatus.OK),
            );
        expect(await recon()).toMatchObject({
            currency: 'GBP',
            converted: true,
            totals: [
                {
                    currency: 'GBP',
                    claimedRevenueMinor: 18400,
                    deduplicatedSalesMinor: 10001,
                    overClaimedMinor: 8399,
                },
            ],
        });
        const overview = bodyOf<{ converted: boolean; totals: object[] }>(
            await as('outsider')
                .get(`/workspaces/other/overview?${NOV}&variant=EXECUTIVE`)
                .expect(HttpStatus.OK),
        );
        expect(overview.converted).toBe(true);
        expect(overview.totals).toEqual([
            expect.objectContaining({
                currency: 'GBP',
                spendMinor: 2860,
                claimedRevenueMinor: 18400,
            }),
        ]);

        ctx.fx?.rows.splice(0);
        const unconverted = await recon();
        expect(unconverted.converted).toBe(false);
        expect(unconverted.totals).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    currency: 'USD',
                    claimedRevenueMinor: 23000,
                }),
                expect.objectContaining({
                    currency: 'GBP',
                    deduplicatedSalesMinor: 10001,
                }),
            ]),
        );
    });
});
