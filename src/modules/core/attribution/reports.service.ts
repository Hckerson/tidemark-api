import { Injectable, NotFoundException } from '@nestjs/common';
import {
    AttributionModel,
    ConnectionStatus,
    HomeView,
} from 'generated/prisma/enums';
import type { Workspace } from 'generated/prisma/client';
import { SALE_NOT_FOUND, SALES_PAGE_DEFAULT } from '@common/enums/attribution';
import {
    ConnectionRepo,
    type ConnectionRow,
} from '@common/repos/connection.repo';
import {
    SaleRepo,
    type CreditRow,
    type SaleDaySum,
    type SaleListFilter,
    type SaleTotal,
} from '@common/repos/sale.repo';
import { SpendRepo } from '@common/repos/spend.repo';
import type { AuthUser } from '@common/security';
import { addDays, daysInclusive } from '@lib/calendar-day';
import { effectiveStatus } from '@core/connections/connection-status';
import { FxService, type Dated } from '@core/fx/fx.service';
import type { WorkspaceScope } from '@core/workspaces/workspace.types';
import { ATTRIBUTION_MODELS } from './engine';

export interface Range {
    from: string;
    to: string;
}

interface Figures {
    spendMinor: number;
    creditedMinor: number | null;
    claimedRevenueMinor: number;
}

const OTHER_CHANNEL = 'OTHER';

type SaleSort = SaleListFilter['sort'];

const sortValue = (
    sale: { occurredAt: Date; amountMinor: bigint },
    sort: SaleSort,
) =>
    sort === 'occurredAt'
        ? sale.occurredAt.toISOString()
        : sale.amountMinor.toString();

const encodeCursor = (sort: SaleSort, value: string, id: string) =>
    Buffer.from([sort, value, id].join('|')).toString('base64url');

/** A cursor only resumes the sort it was made for; anything else starts from the top. */
const decodeCursor = (sort: SaleSort, cursor?: string) => {
    if (!cursor) return undefined;
    const [kind, value, id] = Buffer.from(cursor, 'base64url')
        .toString('utf8')
        .split('|');
    const valid =
        sort === 'occurredAt'
            ? !Number.isNaN(Date.parse(value))
            : /^\d+$/.test(value ?? '');
    return kind === sort && id && valid ? { value, id } : undefined;
};

const ratio = (credited: number | null, spend: number) =>
    credited === null || spend === 0 ? null : credited / spend;

export const priorRange = ({ from, to }: Range): Range => {
    const days = daysInclusive(from, to);
    return { from: addDays(from, -days), to: addDays(from, -1) };
};

@Injectable()
export class ReportsService {
    constructor(
        private readonly sales: SaleRepo,
        private readonly spend: SpendRepo,
        private readonly connections: ConnectionRepo,
        private readonly fx: FxService,
    ) {}

    async conversions(
        { workspace }: WorkspaceScope,
        query: Range & {
            model?: AttributionModel;
            campaignId?: string;
            cursor?: string;
            limit?: number;
            sort?: SaleSort;
            dir?: 'asc' | 'desc';
        },
    ) {
        const model = query.model ?? workspace.defaultModel;
        const limit = query.limit ?? SALES_PAGE_DEFAULT;
        const sort = query.sort ?? 'occurredAt';
        const filter = {
            from: query.from,
            to: query.to,
            model,
            campaignId: query.campaignId,
        };
        const [rows, sums] = await Promise.all([
            this.sales.listSales(workspace.id, {
                ...filter,
                sort,
                dir: query.dir ?? 'desc',
                after: decodeCursor(sort, query.cursor),
                limit: limit + 1,
            }),
            this.sales.saleSums(workspace.id, filter),
        ]);
        const page = rows.slice(0, limit);
        const last = page.at(-1);
        return {
            ...(await this.context(workspace, page)),
            model,
            total: sums.reduce((n, s) => n + s.sales, 0),
            totals: await this.saleTotals(workspace, sums),
            items: page.map((sale) => {
                const credited =
                    sale.connectionId === workspace.conversionSourceId;
                return {
                    id: sale.id,
                    occurredAt: sale.occurredAt.toISOString(),
                    amountMinor: Number(sale.amountMinor),
                    refundedMinor: Number(sale.refundedMinor),
                    currency: sale.currency,
                    source: sale.connection,
                    credited,
                    startedBy: sale.startedByCampaign,
                    closedBy: sale.closedByCampaign,
                    touches: sale.attributions.length,
                    campaigns: credited
                        ? sale.attributions
                              .filter((a) => a.creditMinor > 0n)
                              .map((a) => ({
                                  id: a.campaign.id,
                                  name: a.campaign.name,
                                  creditMinor: Number(a.creditMinor),
                              }))
                        : [],
                };
            }),
            nextCursor:
                rows.length > limit && last
                    ? encodeCursor(sort, sortValue(last, sort), last.id)
                    : null,
        };
    }

    async receipt(
        { workspace }: WorkspaceScope,
        id: string,
        model?: AttributionModel,
    ) {
        const sale = await this.sales.receipt(workspace.id, id);
        if (!sale) throw new NotFoundException(SALE_NOT_FOUND);
        const touches = new Map<
            string,
            {
                touchpointId: string;
                occurredAt: string;
                position: string;
                channel: string | null;
                connection: { id: string; name: string };
                campaign: { id: string; name: string };
                ad: { id: string; name: string } | null;
                credit: Partial<Record<AttributionModel, number>>;
            }
        >();
        for (const a of sale.attributions) {
            const touch = touches.get(a.touchpointId) ?? {
                touchpointId: a.touchpointId,
                occurredAt: a.touchpoint.occurredAt.toISOString(),
                position: a.position,
                channel: a.campaign.connection.channel,
                connection: {
                    id: a.campaign.connection.id,
                    name: a.campaign.connection.name,
                },
                campaign: { id: a.campaign.id, name: a.campaign.name },
                ad: a.ad,
                credit: {},
            };
            touch.credit[a.model] = Number(a.creditMinor);
            touches.set(a.touchpointId, touch);
        }
        return {
            id: sale.id,
            occurredAt: sale.occurredAt.toISOString(),
            amountMinor: Number(sale.amountMinor),
            refundedMinor: Number(sale.refundedMinor),
            netMinor: Number(sale.amountMinor - sale.refundedMinor),
            currency: sale.currency,
            reference: sale.reference,
            source: sale.connection,
            credited: sale.connectionId === workspace.conversionSourceId,
            unattributed: touches.size === 0,
            model: model ?? workspace.defaultModel,
            defaultModel: workspace.defaultModel,
            startedBy: sale.startedByCampaign,
            closedBy: sale.closedByCampaign,
            touches: [...touches.values()].sort((a, b) =>
                a.occurredAt.localeCompare(b.occurredAt),
            ),
        };
    }

    async models(
        { workspace }: WorkspaceScope,
        range: Range,
        by: 'channel' | 'campaign',
    ) {
        if (!workspace.conversionSourceId) {
            return { ...(await this.context(workspace)), by, rows: [] };
        }
        const [credit, campaigns] = await Promise.all([
            this.sales
                .credit(
                    workspace.id,
                    workspace.conversionSourceId,
                    range.from,
                    range.to,
                )
                .then((rows) =>
                    this.inWorkspace(workspace, rows, ['creditedMinor']),
                ),
            this.campaignLookup(workspace.id, range),
        ]);
        const rows = new Map<
            string,
            {
                key: string;
                name: string;
                currency: string;
                credit: Record<string, number>;
            }
        >();
        for (const row of credit) {
            const campaign = campaigns.get(row.campaignId);
            const key =
                by === 'campaign'
                    ? row.campaignId
                    : (campaign?.channel ?? OTHER_CHANNEL);
            const id = `${key}|${row.currency}`;
            const entry = rows.get(id) ?? {
                key,
                name: by === 'campaign' ? (campaign?.name ?? key) : key,
                currency: row.currency,
                credit: Object.fromEntries(
                    ATTRIBUTION_MODELS.map((m) => [m, 0]),
                ),
            };
            entry.credit[row.model] += row.creditedMinor;
            rows.set(id, entry);
        }
        return {
            ...(await this.context(workspace, credit)),
            by,
            rows: [...rows.values()],
        };
    }

    async reconciliation({ workspace }: WorkspaceScope, range: Range) {
        const source = workspace.conversionSourceId;
        const [claims, credit, totals, connections, campaigns] =
            await Promise.all([
                this.sales
                    .claims(workspace.id, range.from, range.to)
                    .then((rows) =>
                        this.inWorkspace(workspace, rows, [
                            'claimedRevenueMinor',
                            'spendMinor',
                        ]),
                    ),
                source
                    ? this.sales
                          .credit(
                              workspace.id,
                              source,
                              range.from,
                              range.to,
                              workspace.defaultModel,
                          )
                          .then((rows) =>
                              this.inWorkspace(workspace, rows, [
                                  'creditedMinor',
                              ]),
                          )
                    : Promise.resolve([] as CreditRow[]),
                source
                    ? this.sales
                          .saleTotals(
                              workspace.id,
                              source,
                              range.from,
                              range.to,
                          )
                          .then((rows) =>
                              this.inWorkspace(workspace, rows, ['netMinor']),
                          )
                    : Promise.resolve([] as SaleTotal[]),
                this.connections.list(workspace.id),
                this.campaignLookup(workspace.id, range),
            ]);
        const channelOf = (connectionId: string) =>
            connections.find((c) => c.id === connectionId)?.channel ??
            OTHER_CHANNEL;
        const platforms = new Map<
            string,
            {
                channel: string;
                currency: string;
                claimedConversions: number;
                claimedRevenueMinor: number;
                creditedMinor: number | null;
            }
        >();
        const entry = (channel: string, currency: string) => {
            const id = `${channel}|${currency}`;
            const found = platforms.get(id) ?? {
                channel,
                currency,
                claimedConversions: 0,
                claimedRevenueMinor: 0,
                creditedMinor: source ? 0 : null,
            };
            platforms.set(id, found);
            return found;
        };
        for (const claim of claims) {
            const row = entry(channelOf(claim.connectionId), claim.currency);
            row.claimedConversions += claim.claimedConversions;
            row.claimedRevenueMinor += claim.claimedRevenueMinor;
        }
        for (const row of credit) {
            const target = entry(
                campaigns.get(row.campaignId)?.channel ?? OTHER_CHANNEL,
                row.currency,
            );
            target.creditedMinor =
                (target.creditedMinor ?? 0) + row.creditedMinor;
        }
        const sum = <T>(rows: T[], pick: (row: T) => number) =>
            rows.reduce((total, row) => total + pick(row), 0);
        const currencies = new Set([
            ...[...platforms.values()].map((p) => p.currency),
            ...totals.map((t) => t.currency),
        ]);
        return {
            ...(await this.context(workspace, [
                ...claims,
                ...credit,
                ...totals,
            ])),
            model: workspace.defaultModel,
            platforms: [...platforms.values()],
            totals: [...currencies].map((currency) => {
                const claimed = sum(
                    [...platforms.values()].filter(
                        (p) => p.currency === currency,
                    ),
                    (p) => p.claimedRevenueMinor,
                );
                const sales = source
                    ? sum(
                          totals.filter((t) => t.currency === currency),
                          (t) => t.netMinor,
                      )
                    : null;
                return {
                    currency,
                    claimedRevenueMinor: claimed,
                    deduplicatedSalesMinor: sales,
                    overClaimedMinor: sales === null ? null : claimed - sales,
                };
            }),
        };
    }

    /**
     * Credit per campaign, converted day by day into `currencyOf(campaign)` (its spend currency by
     * default the workspace's). Null for a campaign when some of its credit has no stored rate.
     */
    async creditByCampaign(
        workspace: Workspace,
        range: Range,
        model: AttributionModel,
        currencyOf: (campaignId: string) => string | undefined = () =>
            undefined,
    ) {
        if (!workspace.conversionSourceId) return null;
        const rows = await this.sales.credit(
            workspace.id,
            workspace.conversionSourceId,
            range.from,
            range.to,
            model,
        );
        const byTarget = new Map<string, CreditRow[]>();
        for (const row of rows) {
            const target = currencyOf(row.campaignId) ?? workspace.currency;
            byTarget.set(target, [...(byTarget.get(target) ?? []), row]);
        }
        const credit = new Map<string, number | null>();
        for (const [target, group] of byTarget) {
            for (const row of await this.fx.toReporting(group, target, [
                'creditedMinor',
            ])) {
                const before = credit.get(row.campaignId);
                credit.set(
                    row.campaignId,
                    row.currency !== target || before === null
                        ? null
                        : (before ?? 0) + row.creditedMinor,
                );
            }
        }
        return credit;
    }

    async overview(
        { workspace }: WorkspaceScope,
        _caller: AuthUser,
        query: Range & { variant: HomeView; model?: AttributionModel },
    ) {
        const model = query.model ?? workspace.defaultModel;
        const prior = priorRange(query);
        const [current, previous, connections] = await Promise.all([
            this.summary(workspace, query, model),
            this.summary(workspace, prior, model),
            this.connections.list(workspace.id),
        ]);
        const variant = query.variant;
        return {
            ...(await this.context(workspace, [
                ...current.totals,
                ...previous.totals,
            ])),
            variant,
            model,
            range: { from: query.from, to: query.to },
            prior,
            totals: current.totals,
            priorTotals: previous.totals,
            pacing: null,
            activeAlerts: null,
            ...((variant === HomeView.GROWTH_LEAD ||
                variant === HomeView.FINANCE) && {
                channels: current.channels,
            }),
            ...(variant === HomeView.GROWTH_LEAD && {
                connectionsNotHealthy: connections.filter(
                    (c) =>
                        c.status !== ConnectionStatus.DISCONNECTED &&
                        effectiveStatus(c) !== ConnectionStatus.HEALTHY,
                ).length,
            }),
            ...(variant === HomeView.MARKETER && {
                campaigns: current.campaigns,
            }),
            ...(variant === HomeView.FINANCE && {
                connections: current.connections,
            }),
        };
    }

    /** IC28 sale totals in the workspace currency; amounts with no stored rate are listed apart. */
    private async saleTotals(workspace: Workspace, sums: SaleDaySum[]) {
        const converted = await this.inWorkspace(workspace, sums, [
            'amountMinor',
            'refundedMinor',
        ]);
        const byCurrency = new Map<
            string,
            {
                currency: string;
                amountMinor: number;
                refundedMinor: number;
                netMinor: number;
            }
        >();
        for (const row of converted) {
            const entry = byCurrency.get(row.currency) ?? {
                currency: row.currency,
                amountMinor: 0,
                refundedMinor: 0,
                netMinor: 0,
            };
            entry.amountMinor += row.amountMinor;
            entry.refundedMinor += row.refundedMinor;
            entry.netMinor += row.amountMinor - row.refundedMinor;
            byCurrency.set(row.currency, entry);
        }
        const unconverted = [...byCurrency.values()].filter(
            (r) => r.currency !== workspace.currency,
        );
        return {
            ...(byCurrency.get(workspace.currency) ?? {
                currency: workspace.currency,
                amountMinor: 0,
                refundedMinor: 0,
                netMinor: 0,
            }),
            sales: sums.reduce((n, s) => n + s.sales, 0),
            converted: unconverted.length === 0,
            unconverted,
        };
    }

    /** IC28 totals for the campaigns list: money over the whole range in the workspace currency. */
    async campaignTotals(
        workspace: Workspace,
        range: Range,
        model: AttributionModel,
    ) {
        const { totals } = await this.summary(workspace, range, model);
        const amounts = (row?: {
            currency: string;
            spendMinor: number;
            creditedMinor: number | null;
        }) => ({
            currency: row?.currency ?? workspace.currency,
            spendMinor: row?.spendMinor ?? 0,
            creditedRevenueMinor: row
                ? row.creditedMinor
                : workspace.conversionSourceId
                  ? 0
                  : null,
        });
        const unconverted = totals.filter(
            (t) => t.currency !== workspace.currency,
        );
        return {
            ...amounts(totals.find((t) => t.currency === workspace.currency)),
            converted: unconverted.length === 0,
            unconverted: unconverted.map(amounts),
        };
    }

    /** Every figure from daily rows converted at their own day's rate into the workspace currency. */
    private async summary(
        workspace: Workspace,
        range: Range,
        model: AttributionModel,
    ) {
        const source = workspace.conversionSourceId;
        const [campaigns, spend, credit, claims, connections] =
            await Promise.all([
                this.spend.campaigns(workspace.id, range),
                this.spend
                    .campaignDays(workspace.id, range)
                    .then((rows) =>
                        this.inWorkspace(workspace, rows, ['spendMinor']),
                    ),
                source
                    ? this.sales
                          .credit(
                              workspace.id,
                              source,
                              range.from,
                              range.to,
                              model,
                          )
                          .then((rows) =>
                              this.inWorkspace(workspace, rows, [
                                  'creditedMinor',
                              ]),
                          )
                    : Promise.resolve(null),
                this.sales
                    .claims(workspace.id, range.from, range.to)
                    .then((rows) =>
                        this.inWorkspace(workspace, rows, [
                            'claimedRevenueMinor',
                        ]),
                    ),
                this.connections.list(workspace.id),
            ]);
        const campaignOf = new Map(campaigns.map((c) => [c.id, c]));
        const channelOf = (connectionId: string) =>
            connections.find((c) => c.id === connectionId)?.channel ??
            OTHER_CHANNEL;
        type Row = Figures & { currency: string } & Record<string, unknown>;
        const maps = {
            totals: new Map<string, Row>(),
            channels: new Map<string, Row>(),
            connections: new Map<string, Row>(),
            campaigns: new Map<string, Row>(),
        };
        const add = (
            connectionId: string,
            currency: string,
            f: Partial<Figures>,
            campaignId?: string,
        ) => {
            const channel = channelOf(connectionId);
            const targets: [
                Map<string, Row>,
                string,
                { currency: string } & Record<string, unknown>,
            ][] = [
                [maps.totals, currency, { currency }],
                [
                    maps.channels,
                    `${channel}|${currency}`,
                    { channel, currency },
                ],
                [
                    maps.connections,
                    `${connectionId}|${currency}`,
                    { connectionId, currency },
                ],
            ];
            const campaign = campaignId
                ? campaignOf.get(campaignId)
                : undefined;
            if (campaign) {
                targets.push([
                    maps.campaigns,
                    `${campaign.id}|${currency}`,
                    { id: campaign.id, name: campaign.name, currency },
                ]);
            }
            for (const [map, id, seed] of targets) {
                const row = map.get(id) ?? {
                    ...seed,
                    spendMinor: 0,
                    creditedMinor: credit ? 0 : null,
                    claimedRevenueMinor: 0,
                };
                row.spendMinor += f.spendMinor ?? 0;
                if (row.creditedMinor !== null)
                    row.creditedMinor += f.creditedMinor ?? 0;
                row.claimedRevenueMinor += f.claimedRevenueMinor ?? 0;
                map.set(id, row);
            }
        };
        for (const day of spend) {
            const campaign = campaignOf.get(day.campaignId);
            if (campaign)
                add(
                    campaign.connectionId,
                    day.currency,
                    { spendMinor: day.spendMinor },
                    campaign.id,
                );
        }
        for (const row of credit ?? []) {
            const campaign = campaignOf.get(row.campaignId);
            if (campaign)
                add(
                    campaign.connectionId,
                    row.currency,
                    { creditedMinor: row.creditedMinor },
                    campaign.id,
                );
        }
        for (const claim of claims) {
            add(claim.connectionId, claim.currency, {
                claimedRevenueMinor: claim.claimedRevenueMinor,
            });
        }
        const withReturn = (rows: Map<string, Row>) =>
            [...rows.values()].map((row) => ({
                ...row,
                returnRatio: ratio(row.creditedMinor, row.spendMinor),
            }));
        return {
            totals: withReturn(maps.totals),
            channels: withReturn(maps.channels),
            connections: withReturn(maps.connections),
            campaigns: withReturn(maps.campaigns),
        };
    }

    private inWorkspace<T extends Dated>(
        workspace: Workspace,
        rows: T[],
        fields: readonly (keyof T)[],
    ) {
        return this.fx.toReporting(rows, workspace.currency, fields);
    }

    private async campaignLookup(workspaceId: string, range: Range) {
        const [campaigns, connections] = await Promise.all([
            this.spend.campaigns(workspaceId, range),
            this.connections.list(workspaceId),
        ]);
        return new Map(
            campaigns.map((c) => [
                c.id,
                {
                    name: c.name,
                    channel:
                        connections.find((k) => k.id === c.connectionId)
                            ?.channel ?? OTHER_CHANNEL,
                },
            ]),
        );
    }

    /** `converted` is true only when every figure is in the workspace's reporting currency. */
    private async context(
        workspace: Workspace,
        figures: readonly { currency: string }[] = [],
    ) {
        const live = (await this.connections.list(workspace.id)).filter(
            (c: ConnectionRow) => c.status !== ConnectionStatus.DISCONNECTED,
        );
        const times = live
            .map((c) => c.lastSucceededAt?.getTime())
            .filter((t): t is number => t !== undefined);
        return {
            deduplication: workspace.conversionSourceId !== null,
            currency: workspace.currency,
            converted: figures.every((f) => f.currency === workspace.currency),
            freshness: {
                lastSucceededAt: times.length
                    ? new Date(Math.min(...times)).toISOString()
                    : null,
                allHealthy: live.every(
                    (c) => effectiveStatus(c) === ConnectionStatus.HEALTHY,
                ),
            },
        };
    }
}
