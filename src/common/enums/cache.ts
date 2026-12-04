export const STATS_CACHE_TTL_SECONDS = 30;

export const STATS_CACHE_VERSION_KEY = 'stats:users:version';

export const THROTTLE_TTL_MS = 60_000;

export const DEFAULT_THROTTLE_LIMIT = 100;

export const AUTH_THROTTLE_LIMIT = 10;

export const REVOKED_TOKEN_KEY_PREFIX = 'auth:revoked:';

export const PASSWORD_RESET_KEY_PREFIX = 'auth:reset:';

export const EMAIL_VERIFICATION_KEY_PREFIX = 'auth:verify:';

export const RECOVERY_THROTTLE_LIMIT = 3;

/** Slug checks run as the user types, so they allow more than sign-in but still stop enumeration. */
export const SLUG_CHECK_THROTTLE_LIMIT = 30;
