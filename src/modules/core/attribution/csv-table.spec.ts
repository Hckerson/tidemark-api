import { readTable } from './csv-table';

const columns = { required: ['order_id', 'amount'], optional: ['reference'] };

describe('readTable', () => {
    it('reads rows keyed by lower-cased header, trimming values and a BOM', () => {
        const table = readTable(
            '\uFEFFOrder_ID,amount\n A1 , 12.50 \n',
            columns,
        );
        expect(table).toEqual({
            ok: true,
            rows: [{ line: 2, values: { order_id: 'A1', amount: '12.50' } }],
        });
    });

    it('reports unknown and missing columns on line 1', () => {
        const table = readTable('order_id,colour\nA1,red\n', columns);
        expect(table.ok).toBe(false);
        expect(!table.ok && table.issues).toEqual([
            { line: 1, column: 'colour', message: 'Unknown column' },
            { line: 1, column: 'amount', message: 'Missing column' },
        ]);
    });

    it('refuses an empty body and ragged rows', () => {
        expect(readTable('order_id,amount\n', columns).ok).toBe(false);
        const ragged = readTable('order_id,amount\nA1\n', columns);
        expect(!ragged.ok && ragged.issues[0]).toMatchObject({
            line: 2,
            message: 'Expected 2 values, found 1',
        });
    });
});
