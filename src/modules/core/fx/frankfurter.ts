import { z } from 'zod';
import { FX_API_URL, FX_BASE, FX_TIMEOUT_MS } from '@common/enums/fx';
import type { FxRow } from '@common/repos/fx.repo';
import { isCurrency } from '@lib/currency';

const responseSchema = z.array(
    z.object({
        date: z.iso.date(),
        base: z.string(),
        quote: z.string(),
        rate: z.number().positive(),
    }),
);

export type Fetcher = typeof fetch;

/** Frankfurter v2 (https://frankfurter.dev/docs/): no key, one row per day and quote. Crypto and non-ISO quotes are dropped. */
export const fetchRates = async (
    from: string,
    to: string,
    fetcher: Fetcher = fetch,
): Promise<FxRow[]> => {
    const url = new URL(FX_API_URL);
    url.search = new URLSearchParams({ base: FX_BASE, from, to }).toString();
    const response = await fetcher(url, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(FX_TIMEOUT_MS),
    });
    if (!response.ok)
        throw new Error(`Frankfurter answered ${response.status}`);
    return responseSchema
        .parse(await response.json())
        .filter((row) => row.base === FX_BASE && isCurrency(row.quote))
        .map((row) => ({
            base: row.base,
            quote: row.quote,
            rate: row.rate,
            observedOn: row.date,
        }));
};
