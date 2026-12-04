import { Injectable } from '@nestjs/common';
import {
    MatchedBy,
    Prisma,
    type AttributionModel,
    type Connection,
    type IngestKey,
    type Sale,
    type SaleAttribution,
    type Touchpoint,
    type Workspace,
} from 'generated/prisma/client';
import { PrismaService } from '@common/database/prisma.service';
import { fromDbDate, toDbDate } from '@lib/calendar-day';
import { repoCall } from './repo-call';
import type { AuditDraft } from './audit.repo';

type Tx = Prisma.TransactionClient;

export interface SaleDraftRow {
    externalId: string;
    occurredAt: Date;
    day: string;
    amountMinor: bigint;
    refundedMinor: bigint;
    currency: string;
    reference: string | null;
    customerKey: string;
}

export type TouchDraftRow = Omit<
    Prisma.TouchpointUncheckedCreateInput,
    'id' | 'workspaceId' | 'createdAt'
>;

export interface AttributionRow {
    model: AttributionModel;
    touchpointId: string;
    campaignId: string;
    adId: string | null;
    position: SaleAttribution['position'];
    creditMinor: bigint;
}

export interface UpsertResult {
    changed: string[];
    duplicates: number;
}

export type KeyWithScope = IngestKey & {
    connection: Connection;
    workspace: Workspace;
};

export interface SaleListFilter {
    from: string;
    to: string;
    model: AttributionModel;
    campaignId?: string;
    sort: 'occurredAt' | 'amountMinor';
    dir: 'asc' | 'desc';
    /** Keyset: the last row's sort value (ISO date or minor units) and id. */
    after?: { value: string; id: string };
    limit: number;
}

export type SaleFilter = Pick<
    SaleListFilter,
    'from' | 'to' | 'model' | 'campaignId'
>;

export interface SaleDaySum {
    day: string;
    currency: string;
    amountMinor: number;
    refundedMinor: number;
    sales: number;
}

const saleWhere = (
    workspaceId: string,
    filter: SaleFilter,
): Prisma.SaleWhereInput => ({
    workspaceId,
    day: { gte: toDbDate(filter.from), lte: toDbDate(filter.to) },
    ...(filter.campaignId && {
        attributions: {
            some: { model: filter.model, campaignId: filter.campaignId },
        },
    }),
});

export type SaleRow = Sale & {
    connection: { id: string; name: string };
    startedByCampaign: { id: string; name: string } | null;
    closedByCampaign: { id: string; name: string } | null;
    attributions: (SaleAttribution & {
        campaign: { id: string; name: string };
    })[];
};

export interface CreditRow {
    day: string;
    campaignId: string;
    model: AttributionModel;
    currency: string;
    creditedMinor: number;
    sales: number;
}

export interface SaleTotal {
    day: string;
    currency: string;
    netMinor: number;
    sales: number;
}

export interface ClaimRow {
    day: string;
    connectionId: string;
    currency: string;
    claimedConversions: number;
    claimedRevenueMinor: number;
    spendMinor: number;
}

const saleInclude = (model?: AttributionModel) =>
    ({
        connection: { select: { id: true, name: true } },
        startedByCampaign: { select: { id: true, name: true } },
        closedByCampaign: { select: { id: true, name: true } },
        attributions: {
            where: model ? { model } : undefined,
            include: { campaign: { select: { id: true, name: true } } },
            orderBy: [{ model: 'asc' }, { position: 'asc' }],
        },
    }) satisfies Prisma.SaleInclude;

const sameSale = (a: Sale, b: SaleDraftRow) =>
    a.occurredAt.getTime() === b.occurredAt.getTime() &&
    a.amountMinor === b.amountMinor &&
    a.refundedMinor === b.refundedMinor &&
    a.currency === b.currency &&
    a.reference === b.reference &&
    a.customerKey === b.customerKey;

@Injectable()
export class SaleRepo {
    constructor(private readonly prisma: PrismaService) {}

    createKey(
        workspaceId: string,
        connectionId: string,
        data: { prefix: string; keyHash: string; createdById: string },
        audit: AuditDraft,
    ): Promise<IngestKey> {
        return repoCall('Failed to create ingest key', () =>
            this.prisma.$transaction(async (tx) => {
                const key = await tx.ingestKey.create({
                    data: { ...data, workspaceId, connectionId },
                });
                await tx.auditEvent.create({
                    data: { ...audit, targetId: key.id },
                });
                return key;
            }),
        );
    }

    listKeys(workspaceId: string, connectionId: string): Promise<IngestKey[]> {
        return repoCall('Failed to list ingest keys', () =>
            this.prisma.ingestKey.findMany({
                where: { workspaceId, connectionId, revokedAt: null },
                orderBy: { createdAt: 'asc' },
            }),
        );
    }

    revokeKey(
        workspaceId: string,
        connectionId: string,
        id: string,
        at: Date,
        audit: AuditDraft,
    ): Promise<boolean> {
        return repoCall('Failed to revoke ingest key', () =>
            this.prisma.$transaction(async (tx) => {
                const { count } = await tx.ingestKey.updateMany({
                    where: { id, workspaceId, connectionId, revokedAt: null },
                    data: { revokedAt: at },
                });
                if (count === 1) await tx.auditEvent.create({ data: audit });
                return count === 1;
            }),
        );
    }

    findKey(keyHash: string): Promise<KeyWithScope | null> {
        return repoCall('Failed to read ingest key', () =>
            this.prisma.ingestKey.findFirst({
                where: {
                    keyHash,
                    revokedAt: null,
                    workspace: { deletedAt: null },
                },
                include: { connection: true, workspace: true },
            }),
        );
    }

    touchKey(id: string, at: Date): Promise<void> {
        return repoCall('Failed to update ingest key', async () => {
            await this.prisma.ingestKey.update({
                where: { id },
                data: { lastUsedAt: at },
            });
        });
    }

    upsertSales(
        workspaceId: string,
        connectionId: string,
        drafts: SaleDraftRow[],
        audit?: AuditDraft,
    ): Promise<UpsertResult> {
        return repoCall('Failed to store sales', () =>
            this.prisma.$transaction(async (tx) => {
                const existing = new Map(
                    (
                        await tx.sale.findMany({
                            where: {
                                connectionId,
                                externalId: {
                                    in: drafts.map((d) => d.externalId),
                                },
                            },
                        })
                    ).map((s) => [s.externalId, s]),
                );
                const changed: string[] = [];
                let duplicates = 0;
                for (const draft of drafts) {
                    const current = existing.get(draft.externalId);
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
                    };
                    const row = current
                        ? await tx.sale.update({
                              where: { id: current.id },
                              data,
                          })
                        : await tx.sale.create({
                              data: { ...data, workspaceId, connectionId },
                          });
                    changed.push(row.id);
                }
                if (audit) await tx.auditEvent.create({ data: audit });
                return { changed, duplicates };
            }),
        );
    }

    upsertTouchpoints(
        workspaceId: string,
        drafts: TouchDraftRow[],
        audit?: AuditDraft,
    ): Promise<{ changed: Touchpoint[]; duplicates: number }> {
        return repoCall('Failed to store touchpoints', () =>
            this.prisma.$transaction(async (tx) => {
                const existing = new Set(
                    (
                        await tx.touchpoint.findMany({
                            where: {
                                workspaceId,
                                externalId: {
                                    in: drafts.map((d) => d.externalId),
                                },
                            },
                            select: { externalId: true },
                        })
                    ).map((t) => t.externalId),
                );
                const changed: Touchpoint[] = [];
                for (const draft of drafts.filter(
                    (d) => !existing.has(d.externalId),
                )) {
                    changed.push(
                        await tx.touchpoint.create({
                            data: { ...draft, workspaceId },
                        }),
                    );
                }
                if (audit) await tx.auditEvent.create({ data: audit });
                return { changed, duplicates: drafts.length - changed.length };
            }),
        );
    }

    campaignIndex(workspaceId: string) {
        return repoCall('Failed to read campaigns', () =>
            this.prisma.campaign
                .findMany({
                    where: { workspaceId },
                    select: {
                        id: true,
                        externalId: true,
                        name: true,
                        adGroups: {
                            select: {
                                ads: {
                                    select: {
                                        id: true,
                                        externalId: true,
                                        name: true,
                                    },
                                },
                            },
                        },
                    },
                })
                .then((rows) =>
                    rows.map(({ adGroups, ...campaign }) => ({
                        ...campaign,
                        ads: adGroups.flatMap((g) => g.ads),
                    })),
                ),
        );
    }

    unmatchedTouches(workspaceId: string): Promise<Touchpoint[]> {
        return repoCall('Failed to read touchpoints', () =>
            this.prisma.touchpoint.findMany({
                where: { workspaceId, matchedBy: MatchedBy.NONE },
            }),
        );
    }

    setMatches(
        workspaceId: string,
        matches: {
            id: string;
            campaignId: string | null;
            adId: string | null;
            matchedBy: MatchedBy;
        }[],
    ): Promise<void> {
        return repoCall('Failed to match touchpoints', () =>
            this.prisma.$transaction(async (tx) => {
                for (const { id, ...match } of matches) {
                    await tx.touchpoint.updateMany({
                        where: { id, workspaceId },
                        data: match,
                    });
                }
            }),
        );
    }

    saleForAttribution(saleId: string) {
        return repoCall('Failed to read sale', () =>
            this.prisma.sale.findUnique({
                where: { id: saleId },
                include: { workspace: { select: { lookbackDays: true } } },
            }),
        );
    }

    countedTouches(
        workspaceId: string,
        customerKey: string,
        from: Date,
        to: Date,
    ): Promise<Touchpoint[]> {
        return repoCall('Failed to read touchpoints', () =>
            this.prisma.touchpoint.findMany({
                where: {
                    workspaceId,
                    customerKey,
                    occurredAt: { gte: from, lte: to },
                    matchedBy: { not: MatchedBy.NONE },
                    campaignId: { not: null },
                },
            }),
        );
    }

    saleIds(
        workspaceId: string,
        filter: { customerKey?: string; from?: Date; to?: Date },
        after: string | undefined,
        take: number,
    ): Promise<string[]> {
        return repoCall('Failed to read sales', () =>
            this.prisma.sale
                .findMany({
                    where: {
                        workspaceId,
                        customerKey: filter.customerKey,
                        occurredAt: { gte: filter.from, lte: filter.to },
                        ...(after && { id: { gt: after } }),
                    },
                    select: { id: true },
                    orderBy: { id: 'asc' },
                    take,
                })
                .then((rows) => rows.map((row) => row.id)),
        );
    }

    /** Replaces one sale's credit and rebuilds the rollup for its day, in one transaction. */
    replaceAttribution(
        sale: Sale,
        rows: AttributionRow[],
        startedByCampaignId: string | null,
        closedByCampaignId: string | null,
        at: Date,
    ): Promise<void> {
        return repoCall('Failed to store attribution', () =>
            this.prisma.$transaction(async (tx) => {
                const previous = await tx.sale.findUniqueOrThrow({
                    where: { id: sale.id },
                    select: { day: true },
                });
                await tx.saleAttribution.deleteMany({
                    where: { saleId: sale.id },
                });
                await tx.saleAttribution.createMany({
                    data: rows.map((row) => ({
                        ...row,
                        saleId: sale.id,
                        workspaceId: sale.workspaceId,
                    })),
                });
                await tx.sale.update({
                    where: { id: sale.id },
                    data: {
                        startedByCampaignId,
                        closedByCampaignId,
                        attributedAt: at,
                    },
                });
                const days = new Set([
                    fromDbDate(previous.day),
                    fromDbDate(sale.day),
                ]);
                for (const day of days)
                    await this.rebuildDay(tx, sale.workspaceId, day);
            }),
        );
    }

    listSales(workspaceId: string, filter: SaleListFilter): Promise<SaleRow[]> {
        const { sort, dir, after } = filter;
        const op = dir === 'asc' ? 'gt' : 'lt';
        const value =
            after &&
            (sort === 'occurredAt'
                ? new Date(after.value)
                : BigInt(after.value));
        return repoCall('Failed to list sales', () =>
            this.prisma.sale.findMany({
                where: {
                    ...saleWhere(workspaceId, filter),
                    ...(after && {
                        OR: [
                            { [sort]: { [op]: value } },
                            { [sort]: value, id: { [op]: after.id } },
                        ],
                    }),
                },
                include: saleInclude(filter.model),
                orderBy: [{ [sort]: dir }, { id: dir }],
                take: filter.limit,
            }),
        );
    }

    /** Count and per-day, per-currency sums over the whole filtered set (IC28, IC29). */
    saleSums(workspaceId: string, filter: SaleFilter): Promise<SaleDaySum[]> {
        return repoCall('Failed to total sales', () =>
            this.prisma.sale
                .groupBy({
                    by: ['day', 'currency'],
                    where: saleWhere(workspaceId, filter),
                    _sum: { amountMinor: true, refundedMinor: true },
                    _count: { _all: true },
                })
                .then((rows) =>
                    rows.map((row) => ({
                        day: fromDbDate(row.day),
                        currency: row.currency,
                        amountMinor: Number(row._sum.amountMinor ?? 0n),
                        refundedMinor: Number(row._sum.refundedMinor ?? 0n),
                        sales: row._count._all,
                    })),
                ),
        );
    }

    receipt(workspaceId: string, id: string) {
        return repoCall('Failed to read sale', () =>
            this.prisma.sale.findFirst({
                where: { id, workspaceId },
                include: {
                    ...saleInclude(),
                    attributions: {
                        include: {
                            campaign: {
                                select: {
                                    id: true,
                                    name: true,
                                    connection: {
                                        select: {
                                            id: true,
                                            name: true,
                                            channel: true,
                                        },
                                    },
                                },
                            },
                            ad: { select: { id: true, name: true } },
                            touchpoint: { select: { occurredAt: true } },
                        },
                    },
                },
            }),
        );
    }

    credit(
        workspaceId: string,
        connectionId: string,
        from: string,
        to: string,
        model?: AttributionModel,
    ): Promise<CreditRow[]> {
        return repoCall('Failed to read credit', () =>
            this.prisma.creditDaily
                .groupBy({
                    by: ['date', 'campaignId', 'model', 'currency'],
                    where: {
                        workspaceId,
                        connectionId,
                        model,
                        date: { gte: toDbDate(from), lte: toDbDate(to) },
                    },
                    _sum: { creditedMinor: true, sales: true },
                })
                .then((rows) =>
                    rows.map((row) => ({
                        day: fromDbDate(row.date),
                        campaignId: row.campaignId,
                        model: row.model,
                        currency: row.currency,
                        creditedMinor: Number(row._sum.creditedMinor ?? 0n),
                        sales: row._sum.sales ?? 0,
                    })),
                ),
        );
    }

    saleTotals(
        workspaceId: string,
        connectionId: string,
        from: string,
        to: string,
    ): Promise<SaleTotal[]> {
        return repoCall(
            'Failed to read sales totals',
            () =>
                this.prisma.$queryRaw<SaleTotal[]>`
                SELECT to_char(day, 'YYYY-MM-DD') AS day, currency, SUM("amountMinor" - "refundedMinor")::float8 AS "netMinor", COUNT(*)::int AS sales
                FROM "Sale"
                WHERE "workspaceId" = ${workspaceId} AND "connectionId" = ${connectionId}
                    AND day BETWEEN ${toDbDate(from)} AND ${toDbDate(to)}
                GROUP BY day, currency`,
        );
    }

    claims(workspaceId: string, from: string, to: string): Promise<ClaimRow[]> {
        return repoCall(
            'Failed to read platform claims',
            () =>
                this.prisma.$queryRaw<ClaimRow[]>`
                SELECT to_char(s.date, 'YYYY-MM-DD') AS day, a."connectionId", s.currency,
                    SUM(s."claimedConversions")::int AS "claimedConversions",
                    SUM(s."claimedRevenueMinor")::float8 AS "claimedRevenueMinor",
                    SUM(s."spendMinor")::float8 AS "spendMinor"
                FROM "SpendDaily" s JOIN "Ad" a ON a.id = s."adId"
                JOIN "Connection" k ON k.id = a."connectionId"
                WHERE s."workspaceId" = ${workspaceId} AND k.status <> 'DISCONNECTED'
                    AND s.date BETWEEN ${toDbDate(from)} AND ${toDbDate(to)}
                GROUP BY s.date, a."connectionId", s.currency`,
        );
    }

    private async rebuildDay(tx: Tx, workspaceId: string, day: string) {
        const date = toDbDate(day);
        await tx.creditDaily.deleteMany({ where: { workspaceId, date } });
        await tx.$executeRaw`
            INSERT INTO "CreditDaily" (id, "workspaceId", date, "connectionId", "campaignId", model, currency, "creditedMinor", sales)
            SELECT gen_random_uuid()::text, ${workspaceId}, ${date}, s."connectionId", a."campaignId", a.model, s.currency,
                SUM(a."creditMinor"), COUNT(DISTINCT s.id)::int
            FROM "SaleAttribution" a JOIN "Sale" s ON s.id = a."saleId"
            WHERE s."workspaceId" = ${workspaceId} AND s.day = ${date}
            GROUP BY s."connectionId", a."campaignId", a.model, s.currency`;
    }
}
