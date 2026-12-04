export enum NodeEnv {
    DEVELOPMENT = 'development',
    TEST = 'test',
    PRODUCTION = 'production',
}

export const DEFAULT_PORT = 5400;

export const DEFAULT_FRONTEND_URL = 'http://localhost:3400';

export const DEFAULT_API_PUBLIC_URL = 'http://localhost:5400';

export const DEFAULT_CREDENTIALS_KEY_ID = 'k1';

export const CREDENTIALS_KEY_BASE64_LENGTH = 44;

export const CUSTOMER_KEY_SECRET_MIN_LENGTH = 32;

/** Development and test only; production refuses to boot without CUSTOMER_KEY_SECRET. */
export const DEV_CUSTOMER_KEY_SECRET = 'development-only-customer-key-secret';
