import { CSV_MAX_ROWS } from '@common/enums/connections';
import { records, type CsvIssue } from '@core/connections/spend-csv';

export interface TableColumns {
    required: readonly string[];
    optional: readonly string[];
}

export type Table =
    | { ok: true; rows: { line: number; values: Record<string, string> }[] }
    | { ok: false; issues: CsvIssue[] };

export const readTable = (text: string, columns: TableColumns): Table => {
    const parsed = records(text.replace(/^\uFEFF/, ''));
    if (!Array.isArray(parsed)) return { ok: false, issues: [parsed] };
    const [header, ...body] = parsed;
    if (!header) {
        return {
            ok: false,
            issues: [{ line: 1, column: '', message: 'The file is empty' }],
        };
    }
    const names = header.cells.map((c) => c.trim().toLowerCase());
    const known = [...columns.required, ...columns.optional];
    const issues: CsvIssue[] = [
        ...names
            .filter((n) => !known.includes(n))
            .map((column) => ({ line: 1, column, message: 'Unknown column' })),
        ...columns.required
            .filter((n) => !names.includes(n))
            .map((column) => ({ line: 1, column, message: 'Missing column' })),
    ];
    if (!body.length)
        issues.push({ line: 1, column: '', message: 'The file has no rows' });
    if (body.length > CSV_MAX_ROWS)
        issues.push({
            line: 1,
            column: '',
            message: `The file has more than ${CSV_MAX_ROWS} rows`,
        });
    for (const { line, cells } of body) {
        if (cells.length !== names.length)
            issues.push({
                line,
                column: '',
                message: `Expected ${names.length} values, found ${cells.length}`,
            });
    }
    if (issues.length) return { ok: false, issues };
    return {
        ok: true,
        rows: body.map(({ line, cells }) => ({
            line,
            values: Object.fromEntries(
                names.map((n, i) => [n, cells[i].trim()]),
            ),
        })),
    };
};
