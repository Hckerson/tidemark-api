import { Injectable } from '@nestjs/common';
import {
    ConnectionStatus,
    Prisma,
    SyncKind,
    SyncStatus,
    type Connection,
    type SpendImport,
} from 'generated/prisma/client';
import { PrismaService } from '@common/database/prisma.service';
import { SPEND_INGEST_BATCH } from '@common/enums/connections';
import { toDbDate } from '@lib/calendar-day';
import type { CampaignNode, SpendRow } from '@common/interfaces/spend';
import { repoCall } from './repo-call';
import type { AuditDraft } from './audit.repo';

type Tx = Prisma.TransactionClient;

export interface IngestBatch {
    structure: CampaignNode[];
    rows: SpendRow[];
    syncRunId: string;
    provisionalFrom: string | null;
}

export interface ImportDraft {
    structure: CampaignNode[];
    rows: SpendRow[];
    filename: string;
    sha256: string;
    uploadedById: string;
    from: string;
    to: string;
    daysTotal: number;
    at: Date;
}

export interface SpendTotal {
    spendMinor: number;
    impressions: number;
    clicks: number;
}

export interface CampaignSpend extends SpendTotal {
    id: string;
    connectionId: string;
    name: string;
    status: string;
    currency: string;
}

export interface DailySpend extends SpendTotal {
    date: string;
    currency: string;
}

export interface CampaignDaySpend {
    campaignId: string;
    day: string;
    currency: string;
    spendMinor: number;
}

export interface SpendFilter {
    from: string;
    to: string;
    campaignId?: string;
}

const LEVELS = [
    ['Campaign', null],
    ['AdGroup', 'campaignId'],
    ['Ad', 'adGroupId'],
] as const;

type Level = (typeof LEVELS)[number][0];

interface Node {
    externalId: string;
    name: string;
    status: string;
    parent: string | null;
}

const nodesOf = (structure: CampaignNode[]): Record<Level, Node[]> => ({
    Campaign: structure.map((c) => ({ ...c, parent: null })),
    AdGroup: structure.flatMap((c) =>
        c.adGroups.map((g) => ({ ...g, parent: c.externalId })),
    ),
    Ad: structure.flatMap((c) =>
        c.adGroups.flatMap((g) =>
            g.ads.map((a) => ({ ...a, parent: g.externalId })),
        ),
    ),
});

const chunks = <T>(items: T[], size: number): T[][] =>
    Array.from({ length: Math.ceil(items.length / size) }, (_, i) =>
        items.slice(i * size, (i + 1) * size),
    );

const totals = Prisma.sql`
    COALESCE(SUM(s."spendMinor"), 0)::float8 AS "spendMinor",
    COALESCE(SUM(s.impressions), 0)::int AS impressions,
    COALESCE(SUM(s.clicks), 0)::int AS clicks`;

@Injectable()
export class SpendRepo {
    constructor(private readonly prisma: PrismaService) {}

    ingest(connection: Connection, batch: IngestBatch): Promise<number> {
        return repoCall('Failed to store spend', () =>
            this.prisma.$transaction((tx) => this.write(tx, connection, batch)),
        );
    }

    findImport(connectionId: string, sha256: string) {
        return repoCall('Failed to read imports', () =>
            this.prisma.spendImport.findUnique({
                where: { connectionId_sha256: { connectionId, sha256 } },
            }),
        );
    }

    listImports(workspaceId: string, connectionId: string) {
        return repoCall('Failed to list imports', () =>
            this.prisma.spendImport.findMany({
                where: { workspaceId, connectionId },
                orderBy: { createdAt: 'desc' },
            }),
        );
    }

    importFile(
        connection: Connection,
        draft: ImportDraft,
        audit: AuditDraft,
    ): Promise<SpendImport> {
        return repoCall('Failed to import spend', () =>
            this.prisma.$transaction(
                async (tx) => {
                    const run = await tx.syncRun.create({
                        data: {
                            workspaceId: connection.workspaceId,
                            connectionId: connection.id,
                            kind: SyncKind.IMPORT,
                            status: SyncStatus.SUCCEEDED,
                            from: toDbDate(draft.from),
                            to: toDbDate(draft.to),
                            daysTotal: draft.daysTotal,
                            daysDone: draft.daysTotal,
                            requestedById: draft.uploadedById,
                            startedAt: draft.at,
                            finishedAt: draft.at,
                        },
                    });
                    const rowsUpserted = await this.write(tx, connection, {
                        structure: draft.structure,
                        rows: draft.rows,
                        syncRunId: run.id,
                        provisionalFrom: null,
                    });
                    await tx.syncRun.update({
                        where: { id: run.id },
                        data: { rowsUpserted },
                    });
                    await tx.connection.update({
                        where: { id: connection.id },
                        data: {
                            status: ConnectionStatus.HEALTHY,
                            lastSyncedAt: draft.at,
                            lastSucceededAt: draft.at,
                        },
                    });
                    const created = await tx.spendImport.create({
                        data: {
                            workspaceId: connection.workspaceId,
                            connectionId: connection.id,
                            syncRunId: run.id,
                            uploadedById: draft.uploadedById,
                            filename: draft.filename,
                            sha256: draft.sha256,
                            rows: draft.rows.length,
                            rowsUpserted,
                        },
                    });
                    await tx.auditEvent.create({
                        data: { ...audit, targetId: created.id },
                    });
                    return created;
                },
                { timeout: 120_000 },
            ),
        );
    }

    campaigns(workspaceId: string, { from, to }: SpendFilter) {
        return repoCall(
            'Failed to read campaigns',
            () =>
                this.prisma.$queryRaw<CampaignSpend[]>`
                SELECT c.id, c."connectionId", c.name, c.status::text AS status, k.currency, ${totals}
                FROM "Campaign" c
                JOIN "Connection" k ON k.id = c."connectionId"
                LEFT JOIN "AdGroup" g ON g."campaignId" = c.id
                LEFT JOIN "Ad" a ON a."adGroupId" = g.id
                LEFT JOIN "SpendDaily" s ON s."adId" = a.id
                    AND s.date BETWEEN ${toDbDate(from)} AND ${toDbDate(to)}
                WHERE c."workspaceId" = ${workspaceId}
                    AND k.status <> 'DISCONNECTED'
                GROUP BY c.id, k.currency
                ORDER BY "spendMinor" DESC, c.name`,
        );
    }

    campaign(workspaceId: string, id: string, { from, to }: SpendFilter) {
        return repoCall('Failed to read campaign', async () => {
            const [campaign] = await this.campaigns(workspaceId, {
                from,
                to,
            }).then((rows) => rows.filter((row) => row.id === id));
            if (!campaign) return null;
            const ads = await this.prisma.$queryRaw<
                (SpendTotal & {
                    id: string;
                    name: string;
                    status: string;
                    adGroupId: string;
                    adGroupName: string;
                })[]
            >`
                SELECT a.id, a.name, a.status::text AS status, g.id AS "adGroupId", g.name AS "adGroupName", ${totals}
                FROM "AdGroup" g
                JOIN "Ad" a ON a."adGroupId" = g.id
                LEFT JOIN "SpendDaily" s ON s."adId" = a.id
                    AND s.date BETWEEN ${toDbDate(from)} AND ${toDbDate(to)}
                WHERE g."campaignId" = ${id} AND g."workspaceId" = ${workspaceId}
                GROUP BY a.id, g.id
                ORDER BY g.name, a.name`;
            return { campaign, ads };
        });
    }

    daily(workspaceId: string, { from, to, campaignId }: SpendFilter) {
        const scope = campaignId
            ? Prisma.sql`AND g."campaignId" = ${campaignId}`
            : Prisma.empty;
        return repoCall(
            'Failed to read spend',
            () =>
                this.prisma.$queryRaw<DailySpend[]>`
                SELECT to_char(s.date, 'YYYY-MM-DD') AS date, s.currency, ${totals}
                FROM "SpendDaily" s
                JOIN "Ad" a ON a.id = s."adId"
                JOIN "AdGroup" g ON g.id = a."adGroupId"
                JOIN "Connection" k ON k.id = a."connectionId"
                WHERE s."workspaceId" = ${workspaceId}
                    AND k.status <> 'DISCONNECTED'
                    AND s.date BETWEEN ${toDbDate(from)} AND ${toDbDate(to)} ${scope}
                GROUP BY s.date, s.currency
                ORDER BY s.date`,
        );
    }

    /** Spend per campaign per day, so each day converts at its own rate (A13). */
    campaignDays(workspaceId: string, { from, to }: SpendFilter) {
        return repoCall(
            'Failed to read spend',
            () =>
                this.prisma.$queryRaw<CampaignDaySpend[]>`
                SELECT g."campaignId", to_char(s.date, 'YYYY-MM-DD') AS day, s.currency,
                    SUM(s."spendMinor")::float8 AS "spendMinor"
                FROM "SpendDaily" s
                JOIN "Ad" a ON a.id = s."adId"
                JOIN "AdGroup" g ON g.id = a."adGroupId"
                JOIN "Connection" k ON k.id = a."connectionId"
                WHERE s."workspaceId" = ${workspaceId}
                    AND k.status <> 'DISCONNECTED'
                    AND s.date BETWEEN ${toDbDate(from)} AND ${toDbDate(to)}
                GROUP BY g."campaignId", s.date, s.currency`,
        );
    }

    private async write(
        tx: Tx,
        connection: Connection,
        { structure, rows, syncRunId, provisionalFrom }: IngestBatch,
    ): Promise<number> {
        const nodes = nodesOf(structure);
        const ids: Partial<Record<Level, Map<string, string>>> = {};
        for (const [level, parentColumn] of LEVELS) {
            const parents = parentColumn
                ? ids[level === 'AdGroup' ? 'Campaign' : 'AdGroup']
                : undefined;
            const list = nodes[level];
            const parentIds = list.map((n) =>
                n.parent ? (parents?.get(n.parent) ?? null) : null,
            );
            const table = Prisma.raw(`"${level}"`);
            const parentInsert = parentColumn
                ? Prisma.raw(`, "${parentColumn}"`)
                : Prisma.empty;
            const parentSelect = parentColumn
                ? Prisma.sql`, unnest(${parentIds}::text[])`
                : Prisma.empty;
            const parentUpdate = parentColumn
                ? Prisma.raw(`, "${parentColumn}" = EXCLUDED."${parentColumn}"`)
                : Prisma.empty;
            const returned = await tx.$queryRaw<
                { id: string; externalId: string }[]
            >`
                INSERT INTO ${table} (id, "workspaceId", "connectionId", "externalId", name, status ${parentInsert})
                SELECT gen_random_uuid()::text, ${connection.workspaceId}, ${connection.id},
                    unnest(${list.map((n) => n.externalId)}::text[]),
                    unnest(${list.map((n) => n.name)}::text[]),
                    unnest(${list.map((n) => n.status)}::"DeliveryStatus"[]) ${parentSelect}
                ON CONFLICT ("connectionId", "externalId")
                DO UPDATE SET name = EXCLUDED.name, status = EXCLUDED.status ${parentUpdate}
                RETURNING id, "externalId"`;
            ids[level] = new Map(returned.map((r) => [r.externalId, r.id]));
        }

        const adIds = ids.Ad as Map<string, string>;
        let written = 0;
        for (const batch of chunks(rows, SPEND_INGEST_BATCH)) {
            written += await tx.$executeRaw`
                INSERT INTO "SpendDaily" (id, "workspaceId", "adId", date, "spendMinor", currency, impressions, clicks, "claimedConversions", "claimedRevenueMinor", provisional, "syncRunId")
                SELECT gen_random_uuid()::text, ${connection.workspaceId}, r.ad, r.day, r.spend, ${connection.currency}, r.imp, r.clk, r.conv, r.claimed,
                    ${provisionalFrom}::date IS NOT NULL AND r.day >= ${provisionalFrom}::date, ${syncRunId}
                FROM unnest(
                    ${batch.map((r) => adIds.get(r.adExternalId) as string)}::text[],
                    ${batch.map((r) => r.date)}::date[],
                    ${batch.map((r) => r.spendMinor.toString())}::bigint[],
                    ${batch.map((r) => r.impressions)}::int[],
                    ${batch.map((r) => r.clicks)}::int[],
                    ${batch.map((r) => r.claimedConversions ?? 0)}::int[],
                    ${batch.map((r) => (r.claimedRevenueMinor ?? 0n).toString())}::bigint[]
                ) AS r(ad, day, spend, imp, clk, conv, claimed)
                ON CONFLICT ("adId", date) DO UPDATE SET
                    "spendMinor" = EXCLUDED."spendMinor", currency = EXCLUDED.currency,
                    impressions = EXCLUDED.impressions, clicks = EXCLUDED.clicks,
                    "claimedConversions" = EXCLUDED."claimedConversions", "claimedRevenueMinor" = EXCLUDED."claimedRevenueMinor",
                    provisional = EXCLUDED.provisional, "syncRunId" = EXCLUDED."syncRunId"`;
        }
        return written;
    }
}
