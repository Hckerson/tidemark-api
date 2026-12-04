import type { SpendImport, SyncRun } from 'generated/prisma/client';
import { SCOPE_REASONS } from '@common/enums/connections';
import type { ConnectionRow } from '@common/repos/connection.repo';
import { addDays, fromDbDate } from '@lib/calendar-day';
import { effectiveStatus } from './connection-status';

const iso = (date: Date | null) => date?.toISOString() ?? null;

export const scopesWithReasons = (scopes: readonly string[]) =>
    scopes.map((scope) => ({ scope, reason: SCOPE_REASONS[scope] ?? scope }));

export const toConnection = (row: ConnectionRow, now = new Date()) => {
    const [open] = row.syncRuns;
    return {
        id: row.id,
        kind: row.kind,
        provider: row.provider,
        channel: row.channel,
        externalAccountId: row.externalAccountId,
        name: row.name,
        currency: row.currency,
        timezone: row.timezone,
        status: effectiveStatus(row, now),
        statusReason: row.statusReason,
        activity: open
            ? {
                  runId: open.id,
                  kind: open.kind,
                  daysDone: open.daysDone,
                  daysTotal: open.daysTotal,
                  startedAt: iso(open.startedAt),
                  progress: open.daysTotal
                      ? open.daysDone / open.daysTotal
                      : null,
                  coveredFrom: open.daysDone
                      ? addDays(fromDbDate(open.to), -(open.daysDone - 1))
                      : null,
              }
            : null,
        isConversionSource: row.conversionFor !== null,
        createdBy: row.createdBy,
        createdAt: row.createdAt.toISOString(),
        lastSucceededAt: iso(row.lastSucceededAt),
        backfillFrom: row.backfillFrom ? fromDbDate(row.backfillFrom) : null,
        dataFrom: row.dataFrom,
        purgeAfter: iso(row.purgeAfter),
    };
};

export const toSyncRun = (run: SyncRun) => ({
    id: run.id,
    kind: run.kind,
    status: run.status,
    from: fromDbDate(run.from),
    to: fromDbDate(run.to),
    daysDone: run.daysDone,
    daysTotal: run.daysTotal,
    createdAt: run.createdAt.toISOString(),
});

export const toSpendImport = (row: SpendImport) => ({
    id: row.id,
    filename: row.filename,
    rows: row.rows,
    rowsUpserted: row.rowsUpserted,
    uploadedById: row.uploadedById,
    createdAt: row.createdAt.toISOString(),
});
