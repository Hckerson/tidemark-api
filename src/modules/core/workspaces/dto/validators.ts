import { registerDecorator, type ValidationOptions } from 'class-validator';
import {
    INVALID_CURRENCY,
    INVALID_TIMEZONE,
    RESERVED_WORKSPACE_SLUGS,
    SLUG_MAX_LENGTH,
    SLUG_MIN_LENGTH,
    SLUG_PATTERN,
    SLUG_RESERVED,
} from '@common/enums/workspace';

const CURRENCIES = new Set(Intl.supportedValuesOf('currency'));

const isTimeZone = (value: string) => {
    try {
        new Intl.DateTimeFormat('en-GB', { timeZone: value });
        return true;
    } catch {
        return false;
    }
};

export const isWorkspaceSlug = (value: string) =>
    value.length >= SLUG_MIN_LENGTH &&
    value.length <= SLUG_MAX_LENGTH &&
    SLUG_PATTERN.test(value) &&
    !(RESERVED_WORKSPACE_SLUGS as readonly string[]).includes(value);

const rule =
    (name: string, message: string, test: (value: string) => boolean) =>
    (options?: ValidationOptions) =>
    (target: object, propertyName: string) =>
        registerDecorator({
            name,
            target: target.constructor,
            propertyName,
            options: { message, ...options },
            validator: {
                validate: (value: unknown) =>
                    typeof value === 'string' && test(value),
            },
        });

export const IsCurrency = rule('isCurrency', INVALID_CURRENCY, (value) =>
    CURRENCIES.has(value),
);

export const IsTimeZone = rule('isTimeZone', INVALID_TIMEZONE, isTimeZone);

export const IsWorkspaceSlug = rule(
    'isWorkspaceSlug',
    `slug must be ${SLUG_MIN_LENGTH} to ${SLUG_MAX_LENGTH} lowercase letters, digits or single hyphens. ${SLUG_RESERVED}`,
    isWorkspaceSlug,
);
