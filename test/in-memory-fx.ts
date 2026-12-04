import type { FxRow } from '@common/repos/fx.repo';

export class InMemoryFx {
    readonly rows: FxRow[] = [];

    readonly fxRepo = {
        store: (_provider: string, rows: FxRow[]) => {
            this.rows.push(...rows);
            return Promise.resolve(rows.length);
        },
        latestDay: () =>
            Promise.resolve(
                this.rows
                    .map((r) => r.observedOn)
                    .sort()
                    .at(-1) ?? null,
            ),
        window: (
            _p: string,
            base: string,
            quotes: string[],
            from: string,
            to: string,
        ) =>
            Promise.resolve(
                this.rows
                    .filter(
                        (r) =>
                            r.base === base &&
                            quotes.includes(r.quote) &&
                            r.observedOn >= from &&
                            r.observedOn <= to,
                    )
                    .sort((a, b) => a.observedOn.localeCompare(b.observedOn)),
            ),
        ratesOn: (_p: string, base: string, quotes: string[], day: string) =>
            Promise.resolve(
                quotes.flatMap((quote) =>
                    this.rows
                        .filter(
                            (r) =>
                                r.base === base &&
                                r.quote === quote &&
                                r.observedOn <= day,
                        )
                        .sort((a, b) =>
                            b.observedOn.localeCompare(a.observedOn),
                        )
                        .slice(0, 1),
                ),
            ),
    };
}
