import type { FxRepo, FxRow } from '@common/repos/fx.repo';
import { FxService } from './fx.service';

const memoryRepo = (rows: FxRow[] = []) => ({
    store: jest.fn((_p: string, added: FxRow[]) => {
        rows.push(...added);
        return Promise.resolve(added.length);
    }),
    latestDay: jest.fn(() =>
        Promise.resolve(
            rows
                .map((r) => r.observedOn)
                .sort()
                .at(-1) ?? null,
        ),
    ),
    window: jest.fn(
        (_p: string, _b: string, quotes: string[], from: string, to: string) =>
            Promise.resolve(
                rows
                    .filter(
                        (r) =>
                            quotes.includes(r.quote) &&
                            r.observedOn >= from &&
                            r.observedOn <= to,
                    )
                    .sort((a, b) => a.observedOn.localeCompare(b.observedOn)),
            ),
    ),
    ratesOn: jest.fn((_p: string, _b: string, quotes: string[], day: string) =>
        Promise.resolve(
            quotes.flatMap((quote) =>
                rows
                    .filter((r) => r.quote === quote && r.observedOn <= day)
                    .sort((a, b) => b.observedOn.localeCompare(a.observedOn))
                    .slice(0, 1),
            ),
        ),
    ),
});

const reply = (body: unknown, status = 200) =>
    Promise.resolve(new Response(JSON.stringify(body), { status }));

const row = (date: string, quote: string, rate: number) => ({
    date,
    base: 'EUR',
    quote,
    rate,
});

describe('FxService', () => {
    it('resumes from the last stored day and keeps ISO currencies only', async () => {
        const repo = memoryRepo([
            { base: 'EUR', quote: 'USD', rate: 1.09, observedOn: '2026-12-02' },
        ]);
        const fetcher = jest.fn(() =>
            reply([
                row('2026-12-03', 'USD', 1.0848),
                row('2026-12-03', 'ADA', 7.68),
            ]),
        );
        const fx = new FxService(
            repo as unknown as FxRepo,
            fetcher as typeof fetch,
        );
        expect(await fx.refresh('2026-12-04')).toBe(1);
        const [url] = fetcher.mock.calls[0] as unknown as [URL];
        expect(url.toString()).toBe(
            'https://api.frankfurter.dev/v2/rates?base=EUR&from=2026-12-02&to=2026-12-04',
        );
    });

    it('backfills an empty store in bounded chunks', async () => {
        const fetcher = jest.fn(() => reply([]));
        const fx = new FxService(
            memoryRepo() as unknown as FxRepo,
            fetcher as typeof fetch,
        );
        await fx.refresh('2026-12-04');
        expect(fetcher).toHaveBeenCalledTimes(8);
    });

    it('fails the job on a provider error so the runner retries it', async () => {
        const fx = new FxService(memoryRepo() as unknown as FxRepo, () =>
            reply({ message: 'down' }, 503),
        );
        await expect(fx.refresh('2026-12-04')).rejects.toThrow(
            'Frankfurter answered 503',
        );
    });

    it('crosses stored rates through EUR, using the newest row on or before the day', async () => {
        const repo = memoryRepo([
            { base: 'EUR', quote: 'USD', rate: 1.1, observedOn: '2026-11-27' },
            { base: 'EUR', quote: 'GBP', rate: 0.88, observedOn: '2026-11-28' },
            { base: 'EUR', quote: 'GBP', rate: 0.9, observedOn: '2026-12-01' },
        ]);
        const fx = new FxService(repo as unknown as FxRepo, jest.fn());
        const gbpToUsd = await fx.rate('GBP', 'USD', '2026-11-30');
        expect(gbpToUsd?.rate).toBeCloseTo(1.1 / 0.88);
        expect(gbpToUsd?.observedOn).toBe('2026-11-27');
        expect(await fx.rate('EUR', 'GBP', '2026-12-02')).toEqual({
            rate: 0.9,
            observedOn: '2026-12-01',
        });
        expect(await fx.rate('GBP', 'GBP', '2026-12-02')).toEqual({
            rate: 1,
            observedOn: '2026-12-02',
        });
        expect(await fx.rate('JPY', 'GBP', '2026-12-02')).toBeNull();
    });

    it("moves minor units into the reporting currency at each day's rate, leaving stale days alone", async () => {
        const repo = memoryRepo([
            { base: 'EUR', quote: 'GBP', rate: 0.8, observedOn: '2026-11-01' },
            { base: 'EUR', quote: 'JPY', rate: 160, observedOn: '2026-11-01' },
            { base: 'EUR', quote: 'GBP', rate: 0.9, observedOn: '2026-11-20' },
            { base: 'EUR', quote: 'JPY', rate: 150, observedOn: '2026-11-20' },
        ]);
        const fx = new FxService(repo as unknown as FxRepo, jest.fn());
        const rows = [
            { currency: 'JPY', day: '2026-11-03', amountMinor: 16000 },
            { currency: 'EUR', day: '2026-11-21', amountMinor: 1000 },
            { currency: 'GBP', day: '2026-11-21', amountMinor: 500 },
            { currency: 'JPY', day: '2026-11-15', amountMinor: 100 },
        ];
        expect(await fx.toReporting(rows, 'GBP', ['amountMinor'])).toEqual([
            { currency: 'GBP', day: '2026-11-03', amountMinor: 8000 },
            { currency: 'GBP', day: '2026-11-21', amountMinor: 900 },
            { currency: 'GBP', day: '2026-11-21', amountMinor: 500 },
            { currency: 'JPY', day: '2026-11-15', amountMinor: 100 },
        ]);
    });
});
