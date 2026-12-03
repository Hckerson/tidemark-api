import { currencyExponent, parseSpendCsv, toMinor } from './spend-csv';

const HEADER =
    'date,campaign_name,ad_group_name,ad_name,spend,impressions,clicks';

describe('minor units without floats', () => {
    it.each([
        ['GBP', '12.34', 1234n],
        ['GBP', '12.3', 1230n],
        ['GBP', '12', 1200n],
        ['JPY', '1500', 1500n],
        ['KWD', '1.234', 1234n],
    ])('%s %s → %s', (currency, value, minor) => {
        expect(toMinor(value, currencyExponent(currency))).toBe(minor);
    });

    it.each(['12.345', '-1', '1e3', '1,000', '', '.5'])(
        'refuses %p in GBP',
        (value) => {
            expect(toMinor(value, 2)).toBeNull();
        },
    );

    it('refuses fractions in a zero-decimal currency', () => {
        expect(toMinor('10.5', currencyExponent('JPY'))).toBeNull();
    });
});

describe('parseSpendCsv', () => {
    it('builds the hierarchy and rows, keyed by names when ids are missing', () => {
        const result = parseSpendCsv(
            [
                HEADER,
                '2026-11-01,Brand,UK,Video A,10.50,1000,20',
                '2026-11-02,Brand,UK,Video A,11,900,',
                '2026-11-01,"Search, Generic",EU,Text B,3.05,0,0',
            ].join('\r\n'),
            'GBP',
        );
        if (!result.ok) throw new Error(JSON.stringify(result.issues));
        expect(result.spend.structure.map((c) => c.name)).toEqual([
            'Brand',
            'Search, Generic',
        ]);
        expect(result.spend.rows.map((r) => r.spendMinor)).toEqual([
            1050n,
            1100n,
            305n,
        ]);
        expect(result.spend.rows[1].clicks).toBe(0);
        expect(result.spend.rows[0].adExternalId).toBe('name:brand/uk/video a');
    });

    it('refuses the whole file with errors by line and column', () => {
        const result = parseSpendCsv(
            [
                HEADER,
                '2026-11-31,Brand,UK,Video A,10,1,1',
                '2026-11-01,Brand,UK,Video A,1e3,1,1',
                '2026-11-01,Brand,UK,Video A,1,x,1',
            ].join('\n'),
            'GBP',
        );
        expect(result.ok).toBe(false);
        if (result.ok) return;
        expect(result.issues).toEqual([
            { line: 2, column: 'date', message: 'Use YYYY-MM-DD' },
            expect.objectContaining({ line: 3, column: 'spend' }),
            { line: 4, column: 'impressions', message: 'Use a whole number' },
        ]);
    });

    it('refuses a second row for the same ad and day', () => {
        const result = parseSpendCsv(
            [HEADER, '2026-11-01,B,U,A,1,1,1', '2026-11-01,b ,u,a,2,1,1'].join(
                '\n',
            ),
            'GBP',
        );
        expect(result.ok).toBe(false);
    });

    it('refuses unknown and missing columns', () => {
        const result = parseSpendCsv(
            'date,campaign,spend\n2026-11-01,B,1',
            'GBP',
        );
        expect(result.ok).toBe(false);
        if (result.ok) return;
        expect(result.issues.map((i) => `${i.column}: ${i.message}`)).toEqual(
            expect.arrayContaining([
                'campaign: Unknown column',
                'campaign_name: Missing column',
                'ad_name: Missing column',
            ]),
        );
    });

    it('refuses an unclosed quote and an empty file', () => {
        expect(
            parseSpendCsv(`${HEADER}\n2026-11-01,"Brand,UK,A,1,1,1`, 'GBP').ok,
        ).toBe(false);
        expect(parseSpendCsv('', 'GBP').ok).toBe(false);
        expect(parseSpendCsv(HEADER, 'GBP').ok).toBe(false);
    });
});
