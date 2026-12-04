export const FX_PROVIDER = 'frankfurter';
export const FX_API_URL = 'https://api.frankfurter.dev/v2/rates';
/** Every rate is stored against one base; other pairs are crossed through it. */
export const FX_BASE = 'EUR';
export const FX_TIMEOUT_MS = 30_000;
/** Days per provider request, so a first backfill stays a handful of bounded responses. */
export const FX_FETCH_CHUNK_DAYS = 92;
/** Daily, after the ECB reference rates publish around 16:00 CET. */
export const FX_REFRESH_CRON = '30 16 * * *';
export const FX_REFRESH_TIMEZONE = 'Europe/Berlin';
/** A day converts at the newest stored rate this many days back at most; older means unconverted. */
export const FX_MAX_STALE_DAYS = 7;
