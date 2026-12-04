import { customerKey, normaliseCustomer } from './customer-key';
import { parseSale, parseTouch, saleFromCsv, touchFromCsv } from './items';

const tenant = {
    workspaceId: 'w1',
    timezone: 'America/New_York',
    secret: 's'.repeat(32),
};
const sale = {
    id: 'order-1',
    occurredAt: '2026-12-01T03:00:00Z',
    amount: '120.50',
    currency: 'USD',
    customer: { email: ' Shopper@Example.com ' },
};

describe('customer key', () => {
    it('prefers the email, lower-cased and trimmed, then the id', () => {
        expect(normaliseCustomer({ email: ' A@B.co ', id: '7' })).toBe(
            'email:a@b.co',
        );
        expect(normaliseCustomer({ email: ' ', id: ' 7 ' })).toBe('id:7');
        expect(normaliseCustomer({})).toBeNull();
    });

    it('differs by workspace for the same shopper', () => {
        const a = customerKey('k', 'w1', { email: 'a@b.co' });
        expect(a).toMatch(/^[0-9a-f]{64}$/);
        expect(customerKey('k', 'w1', { email: 'A@b.co' })).toBe(a);
        expect(customerKey('k', 'w2', { email: 'a@b.co' })).not.toBe(a);
    });
});

describe('parseSale', () => {
    it('converts to minor units and keys the workspace day', () => {
        const parsed = parseSale({ ...sale, refundedAmount: '20.5' }, tenant);
        expect(parsed).toMatchObject({
            ok: true,
            value: {
                externalId: 'order-1',
                day: '2026-11-30',
                amountMinor: 12050n,
                refundedMinor: 2050n,
                reference: null,
                customerKey: customerKey(tenant.secret, 'w1', {
                    email: 'shopper@example.com',
                }),
            },
        });
    });

    it('names the field that is wrong', () => {
        const errorsOf = (input: object) => {
            const parsed = parseSale({ ...sale, ...input }, tenant);
            return parsed.ok ? {} : parsed.errors;
        };
        expect(Object.keys(errorsOf({ customer: {} }))).toEqual(['customer']);
        expect(errorsOf({ currency: 'XQQ' })).toEqual({
            currency: ['Unknown currency'],
        });
        expect(errorsOf({ amount: '1.234' })).toEqual({
            amount: ['Use up to 2 decimal places'],
        });
        expect(errorsOf({ refundedAmount: '500' })).toEqual({
            refundedAmount: ['A refund cannot exceed the sale'],
        });
    });
});

describe('parseTouch and CSV rows', () => {
    it('reads a touch from a CSV row, blank cells as absent', () => {
        const row = touchFromCsv({
            event_id: 'e1',
            occurred_at: '2026-11-28T10:00:00Z',
            customer_id: 'u7',
            customer_email: '',
            utm_campaign: 'Spring',
            utm_id: '',
        });
        const parsed = parseTouch(row, tenant);
        expect(parsed.ok && parsed.value).toMatchObject({
            externalId: 'e1',
            utmCampaign: 'Spring',
            utmId: null,
            clickId: null,
        });
    });

    it('reads a sale from a CSV row', () => {
        const row = saleFromCsv({
            order_id: 'o1',
            occurred_at: sale.occurredAt,
            amount: '5',
            currency: 'JPY',
            customer_id: 'u7',
        });
        expect(parseSale(row, tenant)).toMatchObject({
            ok: true,
            value: { amountMinor: 5n, currency: 'JPY' },
        });
    });
});
