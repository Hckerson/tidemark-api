import { DeliveryStatus } from 'generated/prisma/enums';
import {
    CSV_MAX_REPORTED_ERRORS,
    CSV_MAX_ROWS,
} from '@common/enums/connections';
import { isCalendarDay } from '@lib/calendar-day';
import { currencyExponent } from '@lib/currency';
import type { AdGroupNode, CampaignNode, SpendRow } from './connector.port';

export interface CsvIssue {
    line: number;
    column: string;
    message: string;
}

export interface ParsedSpend {
    structure: CampaignNode[];
    rows: SpendRow[];
}

export type SpendCsvResult =
    { ok: true; spend: ParsedSpend } | { ok: false; issues: CsvIssue[] };

const REQUIRED = [
    'date',
    'campaign_name',
    'ad_group_name',
    'ad_name',
    'spend',
] as const;
const OPTIONAL = [
    'campaign_id',
    'ad_group_id',
    'ad_id',
    'impressions',
    'clicks',
    'conversions',
    'conversion_value',
] as const;
const COLUMNS: readonly string[] = [...REQUIRED, ...OPTIONAL];
const AMOUNT = /^(\d+)(?:\.(\d+))?$/;
const COUNT = /^\d+$/;

type Column = (typeof REQUIRED)[number] | (typeof OPTIONAL)[number];
type Row = Partial<Record<Column, string>>;

export interface CsvRecord {
    line: number;
    cells: string[];
}

export const records = (text: string): CsvRecord[] | CsvIssue => {
    const out: CsvRecord[] = [];
    let cells: string[] = [];
    let cell = '';
    let quoted = false;
    let line = 1;
    let start = 1;
    for (let i = 0; i < text.length; i += 1) {
        const char = text[i];
        if (quoted) {
            if (char === '"' && text[i + 1] === '"') {
                cell += '"';
                i += 1;
            } else if (char === '"') quoted = false;
            else {
                if (char === '\n') line += 1;
                cell += char;
            }
        } else if (char === '"' && cell === '') quoted = true;
        else if (char === ',') {
            cells.push(cell);
            cell = '';
        } else if (char === '\n' || char === '\r') {
            if (char === '\r' && text[i + 1] === '\n') i += 1;
            cells.push(cell);
            out.push({ line: start, cells });
            cells = [];
            cell = '';
            line += 1;
            start = line;
        } else cell += char;
    }
    if (quoted)
        return { line: start, column: '', message: 'A quote is never closed' };
    if (cell !== '' || cells.length)
        out.push({ line: start, cells: [...cells, cell] });
    return out.filter((r) => r.cells.some((c) => c.trim() !== ''));
};

export { currencyExponent };

export const toMinor = (value: string, exponent: number): bigint | null => {
    const match = AMOUNT.exec(value);
    if (!match) return null;
    const fraction = match[2] ?? '';
    if (fraction.length > exponent) return null;
    return (
        BigInt(match[1]) * 10n ** BigInt(exponent) +
        BigInt(fraction.padEnd(exponent, '0') || '0')
    );
};

const normalise = (name: string) =>
    name.trim().toLowerCase().replace(/\s+/g, ' ');

const keyOf = (id: string | undefined, ...path: string[]) =>
    id?.trim() || `name:${path.map(normalise).join('/')}`;

export const parseSpendCsv = (
    text: string,
    currency: string,
): SpendCsvResult => {
    const parsed = records(text.replace(/^\uFEFF/, ''));
    if (!Array.isArray(parsed)) return { ok: false, issues: [parsed] };
    const [header, ...body] = parsed;
    const issues: CsvIssue[] = [];
    const issue = (line: number, column: string, message: string) => {
        if (issues.length < CSV_MAX_REPORTED_ERRORS)
            issues.push({ line, column, message });
    };

    if (!header)
        return {
            ok: false,
            issues: [{ line: 1, column: '', message: 'The file is empty' }],
        };
    const names = header.cells.map((c) => c.trim().toLowerCase());
    names
        .filter((n) => !COLUMNS.includes(n))
        .forEach((n) => issue(1, n, 'Unknown column'));
    REQUIRED.filter((n) => !names.includes(n)).forEach((n) =>
        issue(1, n, 'Missing column'),
    );
    if (body.length > CSV_MAX_ROWS)
        issue(1, '', `The file has more than ${CSV_MAX_ROWS} rows`);
    if (!body.length) issue(1, '', 'The file has no rows');
    if (issues.length) return { ok: false, issues };

    const exponent = currencyExponent(currency);
    const campaigns = new Map<string, CampaignNode>();
    const groups = new Map<string, AdGroupNode>();
    const ads = new Set<string>();
    const seen = new Set<string>();
    const rows: SpendRow[] = [];

    for (const { line, cells } of body) {
        if (cells.length !== names.length) {
            issue(
                line,
                '',
                `Expected ${names.length} values, found ${cells.length}`,
            );
            continue;
        }
        const row: Row = Object.fromEntries(
            names.map((n, i) => [n, cells[i].trim()]),
        );
        const missing = REQUIRED.filter((n) => !row[n]);
        missing.forEach((n) => issue(line, n, 'Required'));
        if (missing.length) continue;

        const date = row.date as string;
        const spendMinor = toMinor(row.spend as string, exponent);
        if (!isCalendarDay(date)) issue(line, 'date', 'Use YYYY-MM-DD');
        if (spendMinor === null)
            issue(
                line,
                'spend',
                `Use a plain amount with up to ${exponent} decimal places`,
            );
        for (const column of [
            'impressions',
            'clicks',
            'conversions',
        ] as const) {
            if (row[column] && !COUNT.test(row[column]))
                issue(line, column, 'Use a whole number');
        }
        const claimedRevenueMinor = toMinor(
            row.conversion_value || '0',
            exponent,
        );
        if (claimedRevenueMinor === null)
            issue(
                line,
                'conversion_value',
                `Use a plain amount with up to ${exponent} decimal places`,
            );
        if (
            !isCalendarDay(date) ||
            spendMinor === null ||
            claimedRevenueMinor === null
        )
            continue;

        const campaignKey = keyOf(row.campaign_id, row.campaign_name as string);
        const groupKey = keyOf(
            row.ad_group_id,
            row.campaign_name as string,
            row.ad_group_name as string,
        );
        const adKey = keyOf(
            row.ad_id,
            row.campaign_name as string,
            row.ad_group_name as string,
            row.ad_name as string,
        );
        if (seen.has(`${adKey}|${date}`)) {
            issue(line, 'date', 'This ad already has a row for this date');
            continue;
        }
        seen.add(`${adKey}|${date}`);

        let campaign = campaigns.get(campaignKey);
        if (!campaign) {
            campaign = {
                externalId: campaignKey,
                name: row.campaign_name as string,
                status: DeliveryStatus.ACTIVE,
                adGroups: [],
            };
            campaigns.set(campaignKey, campaign);
        }
        let group = groups.get(groupKey);
        if (!group) {
            group = {
                externalId: groupKey,
                name: row.ad_group_name as string,
                status: DeliveryStatus.ACTIVE,
                ads: [],
            };
            groups.set(groupKey, group);
            campaign.adGroups.push(group);
        }
        if (!ads.has(adKey)) {
            ads.add(adKey);
            group.ads.push({
                externalId: adKey,
                name: row.ad_name as string,
                status: DeliveryStatus.ACTIVE,
            });
        }
        rows.push({
            adExternalId: adKey,
            date,
            spendMinor,
            impressions: Number(row.impressions || 0),
            clicks: Number(row.clicks || 0),
            claimedConversions: Number(row.conversions || 0),
            claimedRevenueMinor,
        });
    }

    return issues.length
        ? { ok: false, issues }
        : { ok: true, spend: { structure: [...campaigns.values()], rows } };
};
