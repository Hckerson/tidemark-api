import { z } from 'zod';
import { ClickIdKind } from 'generated/prisma/enums';
import { CUSTOMER_REQUIRED } from '@common/enums/attribution';
import { dayIn } from '@lib/calendar-day';
import { currencyExponent, toMinor } from '@core/connections/spend-csv';
import { isCurrency } from '@lib/currency';
import { customerKey } from './customer-key';

const TEXT_MAX = 500;
const text = z.string().trim().min(1).max(TEXT_MAX);
const amount = z
    .string()
    .regex(/^\d+(\.\d+)?$/, 'Use a plain amount like 12.34');

const customer = z
    .object({ email: text.pipe(z.email()).optional(), id: text.optional() })
    .refine((c) => c.email || c.id, { message: CUSTOMER_REQUIRED });

export const saleItemSchema = z.object({
    id: text,
    occurredAt: z.iso.datetime({ offset: true }),
    amount,
    currency: z.string().refine(isCurrency, 'Unknown currency'),
    customer,
    reference: text.optional(),
    refundedAmount: amount.optional(),
});

export const touchItemSchema = z.object({
    id: text,
    occurredAt: z.iso.datetime({ offset: true }),
    customer,
    clickId: text.optional(),
    clickIdKind: z.enum(ClickIdKind).optional(),
    utm: z
        .object({
            source: text.optional(),
            medium: text.optional(),
            campaign: text.optional(),
            content: text.optional(),
            term: text.optional(),
            id: text.optional(),
        })
        .optional(),
});

export type SaleItem = z.infer<typeof saleItemSchema>;
export type TouchItem = z.infer<typeof touchItemSchema>;

export interface SaleDraft {
    externalId: string;
    occurredAt: Date;
    day: string;
    amountMinor: bigint;
    refundedMinor: bigint;
    currency: string;
    reference: string | null;
    customerKey: string;
}

export interface TouchDraft {
    externalId: string;
    occurredAt: Date;
    customerKey: string;
    clickIdKind: ClickIdKind | null;
    clickId: string | null;
    utmSource: string | null;
    utmMedium: string | null;
    utmCampaign: string | null;
    utmContent: string | null;
    utmTerm: string | null;
    utmId: string | null;
}

export type Parsed<T> =
    { ok: true; value: T } | { ok: false; errors: Record<string, string[]> };

export interface Tenant {
    workspaceId: string;
    timezone: string;
    secret: string;
}

const failure = (errors: Record<string, string[]>) => ({
    ok: false as const,
    errors,
});

const issuesOf = (error: z.ZodError) =>
    error.issues.reduce<Record<string, string[]>>((errors, issue) => {
        const key = issue.path.join('.') || 'item';
        (errors[key] ??= []).push(issue.message);
        return errors;
    }, {});

export const parseSale = (
    input: unknown,
    tenant: Tenant,
): Parsed<SaleDraft> => {
    const parsed = saleItemSchema.safeParse(input);
    if (!parsed.success) return failure(issuesOf(parsed.error));
    const item = parsed.data;
    const exponent = currencyExponent(item.currency);
    const amountMinor = toMinor(item.amount, exponent);
    const refundedMinor = toMinor(item.refundedAmount ?? '0', exponent);
    const tooPrecise = `Use up to ${exponent} decimal places`;
    if (amountMinor === null) return failure({ amount: [tooPrecise] });
    if (refundedMinor === null)
        return failure({ refundedAmount: [tooPrecise] });
    if (refundedMinor > amountMinor) {
        return failure({ refundedAmount: ['A refund cannot exceed the sale'] });
    }
    const occurredAt = new Date(item.occurredAt);
    return {
        ok: true,
        value: {
            externalId: item.id,
            occurredAt,
            day: dayIn(tenant.timezone, occurredAt),
            amountMinor,
            refundedMinor,
            currency: item.currency,
            reference: item.reference ?? null,
            customerKey: customerKey(
                tenant.secret,
                tenant.workspaceId,
                item.customer,
            ) as string,
        },
    };
};

export const parseTouch = (
    input: unknown,
    tenant: Tenant,
): Parsed<TouchDraft> => {
    const parsed = touchItemSchema.safeParse(input);
    if (!parsed.success) return failure(issuesOf(parsed.error));
    const item = parsed.data;
    return {
        ok: true,
        value: {
            externalId: item.id,
            occurredAt: new Date(item.occurredAt),
            customerKey: customerKey(
                tenant.secret,
                tenant.workspaceId,
                item.customer,
            ) as string,
            clickIdKind: item.clickIdKind ?? null,
            clickId: item.clickId ?? null,
            utmSource: item.utm?.source ?? null,
            utmMedium: item.utm?.medium ?? null,
            utmCampaign: item.utm?.campaign ?? null,
            utmContent: item.utm?.content ?? null,
            utmTerm: item.utm?.term ?? null,
            utmId: item.utm?.id ?? null,
        },
    };
};

const blank = (value?: string) => (value ? value : undefined);

export const saleFromCsv = (row: Record<string, string>) => ({
    id: row.order_id,
    occurredAt: row.occurred_at,
    amount: row.amount,
    currency: row.currency,
    customer: { email: blank(row.customer_email), id: blank(row.customer_id) },
    reference: blank(row.reference),
    refundedAmount: blank(row.refunded_amount),
});

export const touchFromCsv = (row: Record<string, string>) => ({
    id: row.event_id,
    occurredAt: row.occurred_at,
    customer: { email: blank(row.customer_email), id: blank(row.customer_id) },
    clickId: blank(row.click_id),
    clickIdKind: blank(row.click_id_kind),
    utm: {
        source: blank(row.utm_source),
        medium: blank(row.utm_medium),
        campaign: blank(row.utm_campaign),
        content: blank(row.utm_content),
        term: blank(row.utm_term),
        id: blank(row.utm_id),
    },
});

export const SALE_CSV_COLUMNS = {
    required: ['order_id', 'occurred_at', 'amount', 'currency'],
    optional: ['customer_email', 'customer_id', 'reference', 'refunded_amount'],
} as const;

export const TOUCH_CSV_COLUMNS = {
    required: ['event_id', 'occurred_at'],
    optional: [
        'customer_email',
        'customer_id',
        'click_id',
        'click_id_kind',
        'utm_source',
        'utm_medium',
        'utm_campaign',
        'utm_content',
        'utm_term',
        'utm_id',
    ],
} as const;
