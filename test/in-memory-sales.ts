import { randomUUID } from 'node:crypto';
import {
    ConnectionStatus,
    MatchedBy,
    type AttributionModel,
    type IngestKey,
    type Sale,
    type SaleAttribution,
    type Touchpoint,
} from 'generated/prisma/client';
import type { AuditDraft } from '@common/repos/audit.repo';
import type {
    AttributionRow,
    SaleDaySum,
    SaleDraftRow,
    SaleFilter,
    SaleListFilter,
    TouchDraftRow,
} from '@common/repos/sale.repo';
import { fromDbDate, toDbDate } from '@lib/calendar-day';
import type { InMemoryConnections } from './in-memory-connections';
import type { InMemoryTenancy } from './in-memory-tenancy';

const inDays = (date: Date, from: string, to: string) =>
    fromDbDate(date) >= from && fromDbDate(date) <= to;

const sameSale = (a: Sale, b: SaleDraftRow) =>
    a.occurredAt.getTime() === b.occurredAt.getTime() &&
    a.amountMinor === b.amountMinor &&
    a.refundedMinor === b.refundedMinor &&
    a.currency === b.currency &&
    a.reference === b.reference &&
    a.customerKey === b.customerKey;

export class InMemorySales {
    readonly keys: IngestKey[] = [];
    readonly sales: Sale[] = [];
    readonly touchpoints: Touchpoint[] = [];
    readonly attributions: SaleAttribution[] = [];

    constructor(
        private readonly tenancy: InMemoryTenancy,
        private readonly spend: InMemoryConnections,
    ) {
        spend.saleDays = (connectionId) =>
            this.sales
                .filter((s) => s.connectionId === connectionId)
                .map((s) => s.day);
    }

    readonly saleRepo = {
        createKey: (
            workspaceId: string,
            connectionId: string,
            data: { prefix: string; keyHash: string; createdById: string },
            audit: AuditDraft,
        ) => {
            const key: IngestKey = {
                id: randomUUID(),
                workspaceId,
                connectionId,
                ...data,
                createdAt: new Date(),
                lastUsedAt: null,
                revokedAt: null,
            };
            this.keys.push(key);
            this.tenancy.append({ ...audit, targetId: key.id });
            return Promise.resolve(key);
        },
        listKeys: (workspaceId: string, connectionId: string) =>
            Promise.resolve(
                this.keys.filter(
                    (k) =>
                        k.workspaceId === workspaceId &&
                        k.connectionId === connectionId &&
                        !k.revokedAt,
                ),
            ),
        revokeKey: (
            workspaceId: string,
            connectionId: string,
            id: string,
            at: Date,
            audit: AuditDraft,
        ) => {
            const key = this.keys.find(
                (k) =>
                    k.id === id &&
                    k.workspaceId === workspaceId &&
                    k.connectionId === connectionId &&
                    !k.revokedAt,
            );
            if (key) {
                key.revokedAt = at;
                this.tenancy.append(audit);
            }
            return Promise.resolve(Boolean(key));
        },
        findKey: (keyHash: string) => {
            const key = this.keys.find(
                (k) => k.keyHash === keyHash && !k.revokedAt,
            );
            const connection =
                key &&
                this.spend.connections.find((c) => c.id === key.connectionId);
            const workspace =
                key && this.tenancy.workspaces.get(key.workspaceId);
            return Promise.resolve(
                key && connection && workspace && !workspace.deletedAt
                    ? { ...key, connection, workspace }
                    : null,
            );
        },
        touchKey: (id: string, at: Date) => {
            const key = this.keys.find((k) => k.id === id);
            if (key) key.lastUsedAt = at;
            return Promise.resolve();
        },
        upsertSales: (
            workspaceId: string,
            connectionId: string,
            drafts: SaleDraftRow[],
            audit?: AuditDraft,
        ) => {
            const changed: string[] = [];
            let duplicates = 0;
            for (const draft of drafts) {
                const current = this.sales.find(
                    (s) =>
                        s.connectionId === connectionId &&
                        s.externalId === draft.externalId,
                );
                if (current && sameSale(current, draft)) {
                    duplicates += 1;
                    continue;
                }
                const data = {
                    ...draft,
                    day: toDbDate(draft.day),
                    refundedAt:
                        draft.refundedMinor > 0n
                            ? (current?.refundedAt ?? new Date())
                            : null,
                    updatedAt: new Date(),
                };
                const row = current ?? {
                    id: randomUUID(),
                    workspaceId,
                    connectionId,
                    startedByCampaignId: null,
                    closedByCampaignId: null,
                    attributedAt: null,
                    createdAt: new Date(),
                    ...data,
                };
                if (current) Object.assign(current, data);
                else this.sales.push(row);
                changed.push(row.id);
            }
            if (audit) this.tenancy.append(audit);
            return Promise.resolve({ changed, duplicates });
        },
        upsertTouchpoints: (
            workspaceId: string,
            drafts: TouchDraftRow[],
            audit?: AuditDraft,
        ) => {
            const changed: Touchpoint[] = [];
            for (const draft of drafts) {
                if (
                    this.touchpoints.some(
                        (t) =>
                            t.workspaceId === workspaceId &&
                            t.externalId === draft.externalId,
                    )
                )
                    continue;
                const touch = {
                    id: randomUUID(),
                    workspaceId,
                    createdAt: new Date(),
                    clickIdKind: null,
                    clickId: null,
                    utmSource: null,
                    utmMedium: null,
                    utmCampaign: null,
                    utmContent: null,
                    utmTerm: null,
                    utmId: null,
                    campaignId: null,
                    adId: null,
                    matchedBy: MatchedBy.NONE,
                    ...draft,
                    occurredAt: new Date(draft.occurredAt),
                } as Touchpoint;
                this.touchpoints.push(touch);
                changed.push(touch);
            }
            if (audit) this.tenancy.append(audit);
            return Promise.resolve({
                changed,
                duplicates: drafts.length - changed.length,
            });
        },
        campaignIndex: (workspaceId: string) =>
            Promise.resolve(
                this.spend.campaigns
                    .filter((c) => c.workspaceId === workspaceId)
                    .map((c) => ({
                        id: c.id,
                        externalId: c.externalId,
                        name: c.name,
                        ads: this.spend.adGroups
                            .filter((g) => g.campaignId === c.id)
                            .flatMap((g) =>
                                this.spend.ads.filter(
                                    (a) => a.adGroupId === g.id,
                                ),
                            )
                            .map((a) => ({
                                id: a.id,
                                externalId: a.externalId,
                                name: a.name,
                            })),
                    })),
            ),
        unmatchedTouches: (workspaceId: string) =>
            Promise.resolve(
                this.touchpoints.filter(
                    (t) =>
                        t.workspaceId === workspaceId &&
                        t.matchedBy === MatchedBy.NONE,
                ),
            ),
        setMatches: (
            workspaceId: string,
            matches: {
                id: string;
                campaignId: string | null;
                adId: string | null;
                matchedBy: MatchedBy;
            }[],
        ) => {
            for (const { id, ...match } of matches) {
                const touch = this.touchpoints.find(
                    (t) => t.id === id && t.workspaceId === workspaceId,
                );
                if (touch) Object.assign(touch, match);
            }
            return Promise.resolve();
        },
        saleForAttribution: (saleId: string) => {
            const sale = this.sales.find((s) => s.id === saleId);
            const workspace =
                sale && this.tenancy.workspaces.get(sale.workspaceId);
            return Promise.resolve(
                sale && workspace
                    ? {
                          ...sale,
                          workspace: { lookbackDays: workspace.lookbackDays },
                      }
                    : null,
            );
        },
        countedTouches: (
            workspaceId: string,
            customerKey: string,
            from: Date,
            to: Date,
        ) =>
            Promise.resolve(
                this.touchpoints.filter(
                    (t) =>
                        t.workspaceId === workspaceId &&
                        t.customerKey === customerKey &&
                        t.occurredAt >= from &&
                        t.occurredAt <= to &&
                        t.matchedBy !== MatchedBy.NONE &&
                        t.campaignId,
                ),
            ),
        saleIds: (
            workspaceId: string,
            filter: { customerKey?: string; from?: Date; to?: Date },
            after: string | undefined,
            take: number,
        ) =>
            Promise.resolve(
                this.sales
                    .filter(
                        (s) =>
                            s.workspaceId === workspaceId &&
                            (!filter.customerKey ||
                                s.customerKey === filter.customerKey) &&
                            (!filter.from || s.occurredAt >= filter.from) &&
                            (!filter.to || s.occurredAt <= filter.to) &&
                            (!after || s.id > after),
                    )
                    .map((s) => s.id)
                    .sort()
                    .slice(0, take),
            ),
        replaceAttribution: (
            sale: Sale,
            rows: AttributionRow[],
            startedByCampaignId: string | null,
            closedByCampaignId: string | null,
            at: Date,
        ) => {
            for (let i = this.attributions.length - 1; i >= 0; i -= 1) {
                if (this.attributions[i].saleId === sale.id)
                    this.attributions.splice(i, 1);
            }
            for (const row of rows) {
                this.attributions.push({
                    id: randomUUID(),
                    workspaceId: sale.workspaceId,
                    saleId: sale.id,
                    ...row,
                });
            }
            Object.assign(this.sales.find((s) => s.id === sale.id) as Sale, {
                startedByCampaignId,
                closedByCampaignId,
                attributedAt: at,
            });
            return Promise.resolve();
        },
        listSales: (workspaceId: string, filter: SaleListFilter) => {
            const key = (sale: Sale) =>
                filter.sort === 'occurredAt'
                    ? sale.occurredAt.getTime()
                    : Number(sale.amountMinor);
            const sign = filter.dir === 'asc' ? 1 : -1;
            const order = (a: Sale, b: Sale) =>
                sign * (key(a) - key(b) || a.id.localeCompare(b.id));
            const after = filter.after;
            const pivot = after && {
                ...this.sales[0],
                id: after.id,
                occurredAt: new Date(after.value),
                amountMinor:
                    filter.sort === 'amountMinor' ? BigInt(after.value) : 0n,
            };
            return Promise.resolve(
                this.matching(workspaceId, filter)
                    .filter((s) => !pivot || order(s, pivot) > 0)
                    .sort(order)
                    .slice(0, filter.limit)
                    .map((s) => this.saleRow(s, filter.model)),
            );
        },
        saleSums: (workspaceId: string, filter: SaleFilter) => {
            const sums = new Map<string, SaleDaySum>();
            for (const sale of this.matching(workspaceId, filter)) {
                const day = fromDbDate(sale.day);
                const key = `${day}|${sale.currency}`;
                const row = sums.get(key) ?? {
                    day,
                    currency: sale.currency,
                    amountMinor: 0,
                    refundedMinor: 0,
                    sales: 0,
                };
                row.amountMinor += Number(sale.amountMinor);
                row.refundedMinor += Number(sale.refundedMinor);
                row.sales += 1;
                sums.set(key, row);
            }
            return Promise.resolve([...sums.values()]);
        },
        receipt: (workspaceId: string, id: string) => {
            const sale = this.sales.find(
                (s) => s.id === id && s.workspaceId === workspaceId,
            );
            if (!sale) return Promise.resolve(null);
            return Promise.resolve({
                ...this.saleRow(sale),
                attributions: this.attributions
                    .filter((a) => a.saleId === sale.id)
                    .map((a) => {
                        const campaign = this.campaign(a.campaignId);
                        const connection = this.spend.connections.find(
                            (c) =>
                                c.id ===
                                this.spend.campaigns.find(
                                    (k) => k.id === a.campaignId,
                                )?.connectionId,
                        );
                        const ad = this.spend.ads.find((x) => x.id === a.adId);
                        return {
                            ...a,
                            campaign: {
                                ...campaign,
                                connection: {
                                    id: connection?.id ?? '',
                                    name: connection?.name ?? '',
                                    channel: connection?.channel ?? null,
                                },
                            },
                            ad: ad ? { id: ad.id, name: ad.name } : null,
                            touchpoint: {
                                occurredAt: (
                                    this.touchpoints.find(
                                        (t) => t.id === a.touchpointId,
                                    ) as Touchpoint
                                ).occurredAt,
                            },
                        };
                    }),
            });
        },
        credit: (
            workspaceId: string,
            connectionId: string,
            from: string,
            to: string,
            model?: AttributionModel,
        ) => {
            const rows = new Map<
                string,
                {
                    day: string;
                    campaignId: string;
                    model: AttributionModel;
                    currency: string;
                    creditedMinor: number;
                    sales: Set<string>;
                }
            >();
            for (const a of this.attributions) {
                const sale = this.sales.find((s) => s.id === a.saleId) as Sale;
                if (
                    sale.workspaceId !== workspaceId ||
                    sale.connectionId !== connectionId ||
                    !inDays(sale.day, from, to) ||
                    (model && a.model !== model)
                )
                    continue;
                const id = `${fromDbDate(sale.day)}|${a.campaignId}|${a.model}|${sale.currency}`;
                const row = rows.get(id) ?? {
                    day: fromDbDate(sale.day),
                    campaignId: a.campaignId,
                    model: a.model,
                    currency: sale.currency,
                    creditedMinor: 0,
                    sales: new Set<string>(),
                };
                row.creditedMinor += Number(a.creditMinor);
                row.sales.add(sale.id);
                rows.set(id, row);
            }
            return Promise.resolve(
                [...rows.values()].map(({ sales, ...row }) => ({
                    ...row,
                    sales: sales.size,
                })),
            );
        },
        saleTotals: (
            workspaceId: string,
            connectionId: string,
            from: string,
            to: string,
        ) => {
            const totals = new Map<
                string,
                {
                    day: string;
                    currency: string;
                    netMinor: number;
                    sales: number;
                }
            >();
            for (const s of this.sales) {
                if (
                    s.workspaceId !== workspaceId ||
                    s.connectionId !== connectionId ||
                    !inDays(s.day, from, to)
                )
                    continue;
                const key = `${fromDbDate(s.day)}|${s.currency}`;
                const row = totals.get(key) ?? {
                    day: fromDbDate(s.day),
                    currency: s.currency,
                    netMinor: 0,
                    sales: 0,
                };
                row.netMinor += Number(s.amountMinor - s.refundedMinor);
                row.sales += 1;
                totals.set(key, row);
            }
            return Promise.resolve([...totals.values()]);
        },
        claims: (workspaceId: string, from: string, to: string) => {
            const rows = new Map<
                string,
                {
                    day: string;
                    connectionId: string;
                    currency: string;
                    claimedConversions: number;
                    claimedRevenueMinor: number;
                    spendMinor: number;
                }
            >();
            for (const s of this.spend.spend) {
                const ad = this.spend.ads.find((a) => a.id === s.adId);
                const connection = this.spend.connections.find(
                    (c) => c.id === ad?.connectionId,
                );
                if (
                    s.workspaceId !== workspaceId ||
                    !connection ||
                    connection.status === ConnectionStatus.DISCONNECTED ||
                    !inDays(s.date, from, to)
                )
                    continue;
                const id = `${fromDbDate(s.date)}|${connection.id}|${s.currency}`;
                const row = rows.get(id) ?? {
                    day: fromDbDate(s.date),
                    connectionId: connection.id,
                    currency: s.currency,
                    claimedConversions: 0,
                    claimedRevenueMinor: 0,
                    spendMinor: 0,
                };
                row.claimedConversions += s.claimedConversions;
                row.claimedRevenueMinor += Number(s.claimedRevenueMinor);
                row.spendMinor += Number(s.spendMinor);
                rows.set(id, row);
            }
            return Promise.resolve([...rows.values()]);
        },
    };

    private matching(workspaceId: string, filter: SaleFilter) {
        return this.sales.filter(
            (s) =>
                s.workspaceId === workspaceId &&
                inDays(s.day, filter.from, filter.to) &&
                (!filter.campaignId ||
                    this.attributions.some(
                        (a) =>
                            a.saleId === s.id &&
                            a.model === filter.model &&
                            a.campaignId === filter.campaignId,
                    )),
        );
    }

    private campaign(id: string | null) {
        const campaign = this.spend.campaigns.find((c) => c.id === id);
        return campaign ? { id: campaign.id, name: campaign.name } : null;
    }

    private saleRow(sale: Sale, model?: AttributionModel) {
        const connection = this.spend.connections.find(
            (c) => c.id === sale.connectionId,
        );
        return {
            ...sale,
            connection: { id: sale.connectionId, name: connection?.name ?? '' },
            startedByCampaign: this.campaign(sale.startedByCampaignId),
            closedByCampaign: this.campaign(sale.closedByCampaignId),
            attributions: this.attributions
                .filter(
                    (a) =>
                        a.saleId === sale.id && (!model || a.model === model),
                )
                .map((a) => ({
                    ...a,
                    campaign: this.campaign(a.campaignId) as {
                        id: string;
                        name: string;
                    },
                })),
        };
    }
}
