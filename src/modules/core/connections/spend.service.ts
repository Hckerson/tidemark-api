import { createHash } from 'node:crypto';
import {
    BadRequestException,
    Inject,
    ConflictException,
    Injectable,
    NotFoundException,
    UnprocessableEntityException,
} from '@nestjs/common';
import {
    ConnectionKind,
    ConnectionProvider,
    ConnectionStatus,
} from 'generated/prisma/enums';
import {
    CAMPAIGN_NOT_FOUND,
    CONNECTION_NOT_FOUND,
    CSV_MAX_BYTES,
    HISTORY_WINDOW_DAYS,
    IMPORT_CSV_ONLY,
    IMPORT_INVALID,
    STATUS_CHANGE_REFUSED,
} from '@common/enums/connections';
import { ConnectionRepo } from '@common/repos/connection.repo';
import { SpendRepo, type SpendFilter } from '@common/repos/spend.repo';
import type { AuthUser } from '@common/security';
import { daysInclusive, isCalendarDay } from '@lib/calendar-day';
import { decodeOffset, encodeOffset, sortRows } from '@lib/cursor';
import { AUDIT_ACTIONS, AUDIT_TARGETS } from '@core/audit/audit-actions';
import { actorOf, AuditService } from '@core/audit/audit.service';
import type { WorkspaceScope } from '@core/workspaces/workspace.types';
import type {
    CampaignsQueryDto,
    SpendImportQueryDto,
    SpendQueryDto,
} from './dto';
import { toSpendImport } from './mappers';
import {
    ATTRIBUTION_QUEUE,
    type AttributionQueue,
} from '@core/attribution/attribution.queue';
import { ReportsService } from '@core/attribution/reports.service';
import { parseSpendCsv, type CsvIssue } from './spend-csv';

const IMPORTABLE: readonly ConnectionStatus[] = [
    ConnectionStatus.CONNECTING,
    ConnectionStatus.HEALTHY,
];

const RANGE_INVALID = `Choose a range of up to ${HISTORY_WINDOW_DAYS} days, from before to`;

const fieldErrors = (issues: CsvIssue[]) =>
    issues.reduce<Record<string, string[]>>(
        (errors, { line, column, message }) => {
            const key = column ? `line ${line}, ${column}` : `line ${line}`;
            (errors[key] ??= []).push(message);
            return errors;
        },
        {},
    );

const rangeOf = (dates: string[]) => {
    const sorted = [...new Set(dates)].sort();
    return { from: sorted[0] ?? null, to: sorted.at(-1) ?? null };
};

@Injectable()
export class SpendService {
    constructor(
        private readonly connections: ConnectionRepo,
        private readonly spend: SpendRepo,
        private readonly audit: AuditService,
        private readonly reports: ReportsService,
        @Inject(ATTRIBUTION_QUEUE) private readonly queue: AttributionQueue,
    ) {}

    async importFile(
        { workspace }: WorkspaceScope,
        caller: AuthUser,
        id: string,
        { filename, dryRun }: SpendImportQueryDto,
        body: unknown,
    ) {
        const connection = await this.connections.find(workspace.id, id);
        if (!connection) throw new NotFoundException(CONNECTION_NOT_FOUND);
        if (
            connection.provider !== ConnectionProvider.CSV ||
            connection.kind !== ConnectionKind.AD_ACCOUNT
        ) {
            throw new ConflictException(IMPORT_CSV_ONLY);
        }
        if (!IMPORTABLE.includes(connection.status)) {
            throw new ConflictException(STATUS_CHANGE_REFUSED);
        }
        const csv = typeof body === 'string' ? body : '';
        if (!csv.trim() || Buffer.byteLength(csv) > CSV_MAX_BYTES) {
            throw new BadRequestException(IMPORT_INVALID);
        }

        const sha256 = createHash('sha256').update(csv).digest('hex');
        const previous = await this.spend.findImport(connection.id, sha256);
        if (previous) {
            return {
                dryRun,
                duplicate: true,
                rows: previous.rows,
                campaigns: 0,
                from: null,
                to: null,
                import: toSpendImport(previous),
            };
        }

        const parsed = parseSpendCsv(csv, connection.currency);
        if (!parsed.ok) {
            throw new UnprocessableEntityException({
                message: IMPORT_INVALID,
                errors: fieldErrors(parsed.issues),
            });
        }
        const { structure, rows } = parsed.spend;
        const { from, to } = rangeOf(rows.map((row) => row.date));
        const summary = {
            dryRun,
            duplicate: false,
            rows: rows.length,
            campaigns: structure.length,
            from,
            to,
        };
        if (dryRun || !from || !to) return { ...summary, import: null };

        const created = await this.spend.importFile(
            connection,
            {
                structure,
                rows,
                filename,
                sha256,
                uploadedById: caller.id,
                from,
                to,
                daysTotal: daysInclusive(from, to),
                at: new Date(),
            },
            this.audit.draft({
                action: AUDIT_ACTIONS.spendImported,
                actor: actorOf(caller),
                target: { type: AUDIT_TARGETS.spendImport, id: '' },
                workspaceId: workspace.id,
                after: {
                    connectionId: connection.id,
                    filename,
                    rows: rows.length,
                },
            }),
        );
        await this.queue.enqueue([
            { name: 'attribution.workspace', workspaceId: workspace.id },
        ]);
        return { ...summary, import: toSpendImport(created) };
    }

    async listImports({ workspace }: WorkspaceScope, id: string) {
        if (!(await this.connections.find(workspace.id, id))) {
            throw new NotFoundException(CONNECTION_NOT_FOUND);
        }
        return (await this.spend.listImports(workspace.id, id)).map(
            toSpendImport,
        );
    }

    async campaigns({ workspace }: WorkspaceScope, query: CampaignsQueryDto) {
        const range = this.filter(query);
        const model = query.model ?? workspace.defaultModel;
        const currencies = new Map<string, string>();
        const [rows, credit, totals] = await Promise.all([
            this.spend.campaigns(workspace.id, range).then((found) => {
                found.forEach((c) => currencies.set(c.id, c.currency));
                return found;
            }),
            this.reports.creditByCampaign(workspace, range, model, (id) =>
                currencies.get(id),
            ),
            this.reports.campaignTotals(workspace, range, model),
        ]);
        const items = rows
            .map((row) => {
                const found = credit?.get(row.id);
                const creditedRevenueMinor = !credit
                    ? null
                    : found === undefined
                      ? 0
                      : found;
                return {
                    ...row,
                    creditedRevenueMinor,
                    returnRatio:
                        creditedRevenueMinor === null || row.spendMinor === 0
                            ? null
                            : creditedRevenueMinor / row.spendMinor,
                };
            })
            .sort(sortRows(query.sort, query.dir));
        const offset = decodeOffset(query.cursor);
        const next = offset + query.limit;
        return {
            items: items.slice(offset, next),
            total: items.length,
            nextCursor: next < items.length ? encodeOffset(next) : null,
            totals: {
                ...totals,
                impressions: rows.reduce((sum, r) => sum + r.impressions, 0),
                clicks: rows.reduce((sum, r) => sum + r.clicks, 0),
            },
        };
    }

    async campaign(
        { workspace }: WorkspaceScope,
        id: string,
        query: SpendQueryDto,
    ) {
        const found = await this.spend.campaign(
            workspace.id,
            id,
            this.filter(query),
        );
        if (!found) throw new NotFoundException(CAMPAIGN_NOT_FOUND);
        return {
            campaign: found.campaign,
            ads: found.ads.map((ad) => ({
                ...ad,
                currency: found.campaign.currency,
            })),
        };
    }

    daily({ workspace }: WorkspaceScope, query: SpendQueryDto) {
        return this.spend.daily(workspace.id, this.filter(query));
    }

    private filter({ from, to, campaignId }: SpendQueryDto): SpendFilter {
        if (
            !isCalendarDay(from) ||
            !isCalendarDay(to) ||
            from > to ||
            daysInclusive(from, to) > HISTORY_WINDOW_DAYS
        ) {
            throw new UnprocessableEntityException({
                message: RANGE_INVALID,
                errors: { from: [RANGE_INVALID] },
            });
        }
        return { from, to, campaignId };
    }
}
