import { Injectable } from '@nestjs/common';
import { HISTORY_WINDOW_DAYS } from '@common/enums/connections';
import {
    FX_BASE,
    FX_FETCH_CHUNK_DAYS,
    FX_MAX_STALE_DAYS,
    FX_PROVIDER,
} from '@common/enums/fx';
import { FxRepo, type FxRow } from '@common/repos/fx.repo';
import { addDays, dayIn } from '@lib/calendar-day';
import { currencyExponent } from '@lib/currency';
import { fetchRates, type Fetcher } from './frankfurter';

export interface Dated {
    currency: string;
    day: string;
}

export interface Rate {
    rate: number;
    observedOn: string;
}

@Injectable()
export class FxService {
    constructor(
        private readonly rates: FxRepo,
        private readonly fetcher: Fetcher = fetch,
    ) {}

    /** The daily job: copies every day since the last stored one (inclusive, in case it was partial) up to today. */
    async refresh(today = dayIn('UTC')): Promise<number> {
        const latest = await this.rates.latestDay(FX_PROVIDER);
        let from = latest ?? addDays(today, -HISTORY_WINDOW_DAYS);
        let stored = 0;
        while (from <= today) {
            const end = addDays(from, FX_FETCH_CHUNK_DAYS - 1);
            const to = end < today ? end : today;
            const rows = await fetchRates(from, to, this.fetcher);
            stored += await this.rates.store(FX_PROVIDER, rows, new Date());
            from = addDays(to, 1);
        }
        return stored;
    }

    /** Stored rows only, crossed through the base; null when either side has no rate on or before `day`. */
    async rate(from: string, to: string, day: string): Promise<Rate | null> {
        if (from === to) return { rate: 1, observedOn: day };
        const quotes = [from, to].filter((c) => c !== FX_BASE);
        const rows = await this.rates.ratesOn(
            FX_PROVIDER,
            FX_BASE,
            quotes,
            day,
        );
        const side = (currency: string) =>
            currency === FX_BASE
                ? { rate: 1, observedOn: day }
                : rows.find((r) => r.quote === currency);
        const [a, b] = [side(from), side(to)];
        if (!a || !b) return null;
        return {
            rate: b.rate / a.rate,
            observedOn:
                a.observedOn < b.observedOn ? a.observedOn : b.observedOn,
        };
    }

    /**
     * Moves each row's minor-unit `fields` into `target` at its own day's stored rate (A13).
     * A row with no rate within FX_MAX_STALE_DAYS keeps its own currency, so callers can tell.
     */
    async toReporting<T extends Dated>(
        rows: T[],
        target: string,
        fields: readonly (keyof T)[],
    ): Promise<T[]> {
        const foreign = rows.filter((r) => r.currency !== target);
        if (!foreign.length) return rows;
        const days = rows.map((r) => r.day).sort();
        const quotes = [
            ...new Set([target, ...foreign.map((r) => r.currency)]),
        ].filter((c) => c !== FX_BASE);
        const series = new Map<string, FxRow[]>();
        for (const row of await this.rates.window(
            FX_PROVIDER,
            FX_BASE,
            quotes,
            addDays(days[0], -FX_MAX_STALE_DAYS),
            days[days.length - 1],
        )) {
            series.set(row.quote, [...(series.get(row.quote) ?? []), row]);
        }
        const fromBase = (currency: string, day: string) => {
            if (currency === FX_BASE) return 1;
            const oldest = addDays(day, -FX_MAX_STALE_DAYS);
            const found = (series.get(currency) ?? []).findLast(
                (r) => r.observedOn <= day && r.observedOn >= oldest,
            );
            return found?.rate;
        };
        return rows.map((row) => {
            const from =
                row.currency === target
                    ? undefined
                    : fromBase(row.currency, row.day);
            const to = fromBase(target, row.day);
            if (!from || !to) return row;
            const factor =
                (to / from) *
                10 **
                    (currencyExponent(target) - currencyExponent(row.currency));
            const converted = Object.fromEntries(
                fields.map((f) => [f, Math.round(Number(row[f]) * factor)]),
            );
            return { ...row, ...converted, currency: target };
        });
    }
}
