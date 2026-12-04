import { Injectable } from '@nestjs/common';
import { Prisma } from 'generated/prisma/client';
import { PrismaService } from '@common/database/prisma.service';
import { fromDbDate, toDbDate } from '@lib/calendar-day';
import { repoCall } from './repo-call';

export interface FxRow {
    base: string;
    quote: string;
    rate: number;
    observedOn: string;
}

@Injectable()
export class FxRepo {
    constructor(private readonly prisma: PrismaService) {}

    store(provider: string, rows: FxRow[], at: Date): Promise<number> {
        return repoCall('Failed to store exchange rates', () =>
            this.prisma.fxRate
                .createMany({
                    data: rows.map((row) => ({
                        provider,
                        base: row.base,
                        quote: row.quote,
                        rate: new Prisma.Decimal(row.rate),
                        observedOn: toDbDate(row.observedOn),
                        fetchedAt: at,
                    })),
                    skipDuplicates: true,
                })
                .then((result) => result.count),
        );
    }

    latestDay(provider: string): Promise<string | null> {
        return repoCall('Failed to read exchange rates', () =>
            this.prisma.fxRate
                .aggregate({ where: { provider }, _max: { observedOn: true } })
                .then(({ _max }) =>
                    _max.observedOn ? fromDbDate(_max.observedOn) : null,
                ),
        );
    }

    /** Every stored rate for these quotes observed between `from` and `to`, oldest first. */
    window(
        provider: string,
        base: string,
        quotes: string[],
        from: string,
        to: string,
    ): Promise<FxRow[]> {
        return repoCall('Failed to read exchange rates', () =>
            this.prisma.fxRate
                .findMany({
                    where: {
                        provider,
                        base,
                        quote: { in: quotes },
                        observedOn: { gte: toDbDate(from), lte: toDbDate(to) },
                    },
                    orderBy: { observedOn: 'asc' },
                })
                .then((rows) =>
                    rows.map((row) => ({
                        base: row.base,
                        quote: row.quote,
                        rate: row.rate.toNumber(),
                        observedOn: fromDbDate(row.observedOn),
                    })),
                ),
        );
    }

    /** The newest stored rate on or before `day` for each quote. */
    ratesOn(
        provider: string,
        base: string,
        quotes: string[],
        day: string,
    ): Promise<FxRow[]> {
        return repoCall('Failed to read exchange rates', () =>
            this.prisma.fxRate
                .findMany({
                    where: {
                        provider,
                        base,
                        quote: { in: quotes },
                        observedOn: { lte: toDbDate(day) },
                    },
                    distinct: ['quote'],
                    orderBy: [{ quote: 'asc' }, { observedOn: 'desc' }],
                })
                .then((rows) =>
                    rows.map((row) => ({
                        base: row.base,
                        quote: row.quote,
                        rate: row.rate.toNumber(),
                        observedOn: fromDbDate(row.observedOn),
                    })),
                ),
        );
    }
}
