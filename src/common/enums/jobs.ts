export enum JobRunnerKind {
    PG_BOSS = 'pgboss',
    IN_PROCESS = 'inprocess',
}

export const JOB_QUEUES = {
    syncRun: 'sync.run',
    syncDeferred: 'sync.deferred',
    syncHourly: 'sync.hourly',
    connectionsPurge: 'connections.purge',
    fxRefresh: 'fx.refresh',
    attributionSale: 'attribution.sale',
    attributionCustomer: 'attribution.customer',
    attributionWorkspace: 'attribution.workspace',
} as const;

export type JobPolicy = 'standard' | 'stately' | 'exclusive';

/** A16 assumes at least hourly syncs. */
export const SYNC_HOURLY_CRON = '0 * * * *';
/** BR19: disconnected data goes once its 30-day window passes; daily is enough. */
export const PURGE_CRON = '15 3 * * *';
export const CRON_TIMEZONE_UTC = 'UTC';

export const JOB_RETRY_LIMIT = 3;
export const JOB_RETRY_DELAY_SECONDS = 60;
export const JOB_STOP_TIMEOUT_MS = 30_000;
