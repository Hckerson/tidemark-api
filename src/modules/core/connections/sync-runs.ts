import { SyncKind } from 'generated/prisma/enums';
import type { Connection } from 'generated/prisma/client';
import {
    HISTORY_WINDOW_DAYS,
    PROVISIONAL_DAYS,
} from '@common/enums/connections';
import type { RunDraft } from '@common/repos/connection.repo';
import { addDays, dayIn, daysInclusive, toDbDate } from '@lib/calendar-day';

type Clock = Pick<Connection, 'timezone' | 'lastSucceededAt'>;

export const yesterday = (timezone: string) => addDays(dayIn(timezone), -1);

/** History to fetch: `days` back from yesterday in the account's own day. */
export const backfillRun = (
    timezone: string,
    days: number,
    requestedById: string,
): RunDraft => {
    const to = yesterday(timezone);
    const from = addDays(to, -(days - 1));
    return {
        kind: SyncKind.BACKFILL,
        from: toDbDate(from),
        to: toDbDate(to),
        daysTotal: days,
        requestedById,
    };
};

/** From the last success (less the restatement window, A19) up to yesterday. */
export const catchUpRun = (
    { timezone, lastSucceededAt }: Clock,
    kind: SyncKind,
    requestedById: string | null,
): RunDraft => {
    const to = yesterday(timezone);
    const recent = addDays(to, -(PROVISIONAL_DAYS - 1));
    const since = lastSucceededAt
        ? addDays(dayIn(timezone, lastSucceededAt), -PROVISIONAL_DAYS)
        : recent;
    const oldest = addDays(to, -(HISTORY_WINDOW_DAYS - 1));
    const earliest = since < recent ? since : recent;
    const from = earliest < oldest ? oldest : earliest;
    return {
        kind,
        from: toDbDate(from),
        to: toDbDate(to),
        daysTotal: daysInclusive(from, to),
        requestedById,
    };
};
