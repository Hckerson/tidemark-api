import { z } from 'zod';
import {
    CREDENTIALS_KEY_BASE64_LENGTH,
    CUSTOMER_KEY_SECRET_MIN_LENGTH,
    DEFAULT_API_PUBLIC_URL,
    DEFAULT_CREDENTIALS_KEY_ID,
    DEFAULT_FRONTEND_URL,
    DEFAULT_PORT,
    NodeEnv,
} from '@common/enums/env';
import {
    DEFAULT_ADMIN_PORT,
    DEFAULT_SERVICE_NAME,
} from '@common/enums/observability';
import { DEFAULT_THROTTLE_LIMIT } from '@common/enums/cache';
import { JobRunnerKind } from '@common/enums/jobs';

const blankAsAbsent = (value: unknown): unknown =>
    typeof value === 'string' && value.trim() === '' ? undefined : value;

const requiredSecret = z.preprocess(blankAsAbsent, z.string().min(1));

const envSchema = z
    .object({
        DATABASE_URL: requiredSecret,
        JWT_PRIVATE_KEY: requiredSecret,
        JWT_PUBLIC_KEY: requiredSecret,
        NODE_ENV: z.preprocess(
            blankAsAbsent,
            z.enum(NodeEnv).default(NodeEnv.DEVELOPMENT),
        ),
        PORT: z.preprocess(
            blankAsAbsent,
            z.coerce.number().int().positive().default(DEFAULT_PORT),
        ),
        ADMIN_PORT: z.preprocess(
            blankAsAbsent,
            z.coerce.number().int().positive().default(DEFAULT_ADMIN_PORT),
        ),
        FRONTEND_URL: z.preprocess(
            blankAsAbsent,
            z.url().default(DEFAULT_FRONTEND_URL),
        ),
        REDIS_URL: z.preprocess(blankAsAbsent, z.url().optional()),
        JOB_RUNNER: z.preprocess(
            blankAsAbsent,
            z.enum(JobRunnerKind).optional(),
        ),
        THROTTLE_LIMIT: z.preprocess(
            blankAsAbsent,
            z.coerce.number().int().positive().default(DEFAULT_THROTTLE_LIMIT),
        ),
        OTEL_SERVICE_NAME: z.preprocess(
            blankAsAbsent,
            z.string().min(1).default(DEFAULT_SERVICE_NAME),
        ),
        OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: z.preprocess(
            blankAsAbsent,
            z.url().optional(),
        ),
        API_PUBLIC_URL: z.preprocess(
            blankAsAbsent,
            z.url().default(DEFAULT_API_PUBLIC_URL),
        ),
        CREDENTIALS_KEY: z.preprocess(
            blankAsAbsent,
            z.base64().length(CREDENTIALS_KEY_BASE64_LENGTH).optional(),
        ),
        CREDENTIALS_KEY_ID: z.preprocess(
            blankAsAbsent,
            z.string().min(1).default(DEFAULT_CREDENTIALS_KEY_ID),
        ),
        CREDENTIALS_RETIRED_KEYS: z.preprocess(
            blankAsAbsent,
            z.string().optional(),
        ),
        CUSTOMER_KEY_SECRET: z.preprocess(
            blankAsAbsent,
            z.string().min(CUSTOMER_KEY_SECRET_MIN_LENGTH).optional(),
        ),
        CONNECTORS_SANDBOX: z.preprocess(
            blankAsAbsent,
            z.stringbool().default(false),
        ),
    })
    .refine(
        (data) =>
            data.NODE_ENV !== NodeEnv.PRODUCTION || !data.CONNECTORS_SANDBOX,
        {
            path: ['CONNECTORS_SANDBOX'],
            message: 'The sandbox connector is refused in production',
        },
    )
    .refine(
        (data) =>
            data.NODE_ENV !== NodeEnv.PRODUCTION || !!data.CREDENTIALS_KEY,
        {
            path: ['CREDENTIALS_KEY'],
            message: 'CREDENTIALS_KEY is required in production',
        },
    )
    .refine(
        (data) =>
            data.NODE_ENV !== NodeEnv.PRODUCTION || !!data.CUSTOMER_KEY_SECRET,
        {
            path: ['CUSTOMER_KEY_SECRET'],
            message: 'CUSTOMER_KEY_SECRET is required in production',
        },
    )
    .refine((data) => data.ADMIN_PORT !== data.PORT, {
        path: ['ADMIN_PORT'],
        message: 'ADMIN_PORT must differ from PORT',
    });

export const validateEnv = (
    config: Record<string, unknown>,
): Record<string, unknown> => {
    const parsed = envSchema.safeParse(config);

    if (!parsed.success) {
        const detail = parsed.error.issues
            .map((issue) => `  ${issue.path.join('.')} — ${issue.message}`)
            .join('\n');
        throw new Error(`Invalid environment configuration:\n${detail}`);
    }

    return { ...config, ...parsed.data };
};
