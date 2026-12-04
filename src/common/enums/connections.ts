import { DAY_MS } from './workspace';

export const OAUTH_ATTEMPT_TTL_SECONDS = 10 * 60;

export const HISTORY_WINDOW_DAYS = 730;

export const BACKFILL_CHOICES_DAYS = [90, 365, HISTORY_WINDOW_DAYS] as const;

export const BACKFILL_WINDOW_DAYS = 30;

export const PROVISIONAL_DAYS = 7;

export const DELAYED_AFTER_MS = 6 * 60 * 60 * 1000;

export const RESYNC_THROTTLE_MS = 15 * 60 * 1000;

export const RECOVERY_WINDOW_MS = 30 * DAY_MS;

export const CSV_MAX_BYTES = 10 * 1024 * 1024;

export const CSV_MAX_ROWS = 100_000;

export const CSV_MAX_REPORTED_ERRORS = 100;

export const CSV_CONTENT_TYPE = 'text/csv';

export const SPEND_INGEST_BATCH = 5_000;

export const ATTEMPT_PREFIX = 'oauth:attempt:';

export const STATE_PREFIX = 'oauth:state:';

export const CONNECT_FALLBACK_PATH = '/dashboard';

export const connectPath = (slug: string) =>
    `/dashboard/${slug}/connections/new`;

export const SANDBOX_AUTHORIZE_PATH = '/oauth/sandbox/authorize';

export const callbackPath = (provider: string) =>
    `/oauth/${provider.toLowerCase()}/callback`;

export enum ConsentOutcome {
    PENDING = 'pending',
    GRANTED = 'granted',
    CANCELLED = 'cancelled',
    DENIED_SCOPES = 'denied_scopes',
    FAILED = 'failed',
    EXPIRED = 'expired',
}

export enum ConnectorErrorCode {
    AUTH_EXPIRED = 'AUTH_EXPIRED',
    PERMISSION = 'PERMISSION',
    ACCOUNT_CLOSED = 'ACCOUNT_CLOSED',
    RATE_LIMITED = 'RATE_LIMITED',
    TRANSIENT = 'TRANSIENT',
}

/** The sandbox's Retry-After on a RATE_LIMITED fault, short so tests can wait it out. */
export const SANDBOX_RETRY_AFTER_SECONDS = 1;

export const CONNECTION_NOT_FOUND = 'Connection not found';

export const CAMPAIGN_NOT_FOUND = 'Campaign not found';

export const AUTHORISATION_NOT_FOUND =
    'This connection attempt has ended. Start again';

export const AUTHORISATION_NOT_GRANTED =
    'Access was not granted, so nothing can be connected';

export const PROVIDER_UNSUPPORTED = 'That provider is not available';

export const CONSENT_NOT_NEEDED =
    'This provider is connected without a consent screen';

export const ACCOUNT_ALREADY_CONNECTED =
    'That account is already connected in this workspace';

export const ACCOUNT_NOT_VISIBLE = "This login can't see that account";

export const STATUS_CHANGE_REFUSED = "This connection can't do that right now";

export const RECONNECT_NOT_PERMITTED =
    'Only a workspace Owner, Admin or the member who connected it can reconnect it';

export const RESYNC_TOO_SOON =
    'A re-sync was requested recently. Try again in a few minutes';

export const IMPORT_CSV_ONLY =
    'Spend files can only be imported to a manual connection';

export const IMPORT_INVALID = 'The file has errors. Nothing was imported';

export const INGEST_SALE_SOURCE_ONLY = 'The ingest API feeds sale sources only';

export const NOT_A_SALE_SOURCE = 'The conversion source must be a sale source';

export const CREDENTIALS_UNAVAILABLE =
    'Provider credentials cannot be stored: CREDENTIALS_KEY is not set';

export const SCOPE_REASONS: Record<string, string> = {
    'reporting.read': 'Without reporting access, spend cannot be read',
    'accounts.read':
        'Without account access, Tidemark cannot list your ad accounts',
    'orders.read': 'Without order access, sales cannot be counted once',
};
