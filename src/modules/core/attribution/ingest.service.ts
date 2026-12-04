import {
    BadRequestException,
    ConflictException,
    Inject,
    Injectable,
    NotFoundException,
    UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
    ConnectionKind,
    ConnectionProvider,
    ConnectionStatus,
} from 'generated/prisma/enums';
import type { Connection, Workspace } from 'generated/prisma/client';
import {
    IMPORT_HAS_ERRORS,
    INGEST_KEY_NOT_FOUND,
    INGEST_KEY_PREFIX,
    INGEST_KEY_SHOWN,
    INGEST_ONLY,
    SALES_SOURCE_ONLY,
} from '@common/enums/attribution';
import { CONNECTION_NOT_FOUND, CSV_MAX_BYTES } from '@common/enums/connections';
import { DEV_CUSTOMER_KEY_SECRET } from '@common/enums/env';
import { ConnectionRepo } from '@common/repos/connection.repo';
import { SaleRepo, type TouchDraftRow } from '@common/repos/sale.repo';
import type { AuthUser } from '@common/security';
import { hashToken, newToken } from '@lib/token';
import { AUDIT_ACTIONS, AUDIT_TARGETS } from '@core/audit/audit-actions';
import { actorOf, AuditService } from '@core/audit/audit.service';
import type { WorkspaceScope } from '@core/workspaces/workspace.types';
import { ATTRIBUTION_QUEUE, type AttributionQueue } from './attribution.queue';
import { readTable, type TableColumns } from './csv-table';
import {
    parseSale,
    parseTouch,
    SALE_CSV_COLUMNS,
    saleFromCsv,
    TOUCH_CSV_COLUMNS,
    touchFromCsv,
    type Parsed,
    type Tenant,
    type TouchDraft,
} from './items';
import { matchTouch } from './matching';

export interface Rejected {
    index: number;
    errors: Record<string, string[]>;
}

const LIVE: readonly ConnectionStatus[] = [
    ConnectionStatus.CONNECTING,
    ConnectionStatus.HEALTHY,
];

const toKey = (key: {
    id: string;
    prefix: string;
    createdAt: Date;
    lastUsedAt: Date | null;
}) => ({
    id: key.id,
    prefix: key.prefix,
    createdAt: key.createdAt.toISOString(),
    lastUsedAt: key.lastUsedAt?.toISOString() ?? null,
});

@Injectable()
export class IngestService {
    constructor(
        private readonly sales: SaleRepo,
        private readonly connections: ConnectionRepo,
        private readonly config: ConfigService,
        private readonly audit: AuditService,
        @Inject(ATTRIBUTION_QUEUE) private readonly queue: AttributionQueue,
    ) {}

    async createKey(
        { workspace }: WorkspaceScope,
        caller: AuthUser,
        id: string,
    ) {
        const connection = await this.ingestConnection(workspace.id, id);
        const raw = INGEST_KEY_PREFIX + newToken();
        const key = await this.sales.createKey(
            workspace.id,
            connection.id,
            {
                prefix: raw.slice(
                    0,
                    INGEST_KEY_PREFIX.length + INGEST_KEY_SHOWN,
                ),
                keyHash: hashToken(raw),
                createdById: caller.id,
            },
            this.audit.draft({
                action: AUDIT_ACTIONS.ingestKeyCreated,
                actor: actorOf(caller),
                target: { type: AUDIT_TARGETS.ingestKey, id: '' },
                workspaceId: workspace.id,
                after: { connectionId: connection.id },
            }),
        );
        return { ...toKey(key), key: raw };
    }

    async listKeys({ workspace }: WorkspaceScope, id: string) {
        await this.ingestConnection(workspace.id, id);
        return (await this.sales.listKeys(workspace.id, id)).map(toKey);
    }

    async revokeKey(
        { workspace }: WorkspaceScope,
        caller: AuthUser,
        connectionId: string,
        keyId: string,
    ) {
        const revoked = await this.sales.revokeKey(
            workspace.id,
            connectionId,
            keyId,
            new Date(),
            this.audit.draft({
                action: AUDIT_ACTIONS.ingestKeyRevoked,
                actor: actorOf(caller),
                target: { type: AUDIT_TARGETS.ingestKey, id: keyId },
                workspaceId: workspace.id,
            }),
        );
        if (!revoked) throw new NotFoundException(INGEST_KEY_NOT_FOUND);
    }

    async ingestSales(
        workspace: Workspace,
        connection: Connection,
        items: unknown[],
    ) {
        const { valid, rejected } = this.split(items, (item) =>
            parseSale(item, this.tenant(workspace)),
        );
        const result = await this.sales.upsertSales(
            workspace.id,
            connection.id,
            valid,
        );
        await this.markHealthy(connection);
        await this.queue.enqueue(
            result.changed.map((saleId) => ({
                name: 'attribution.sale',
                saleId,
            })),
        );
        return {
            accepted: valid.length,
            duplicates: result.duplicates,
            rejected,
        };
    }

    async ingestTouchpoints(workspace: Workspace, items: unknown[]) {
        const { valid, rejected } = this.split(items, (item) =>
            parseTouch(item, this.tenant(workspace)),
        );
        const result = await this.storeTouches(workspace.id, valid);
        return {
            accepted: valid.length,
            duplicates: result.duplicates,
            rejected,
        };
    }

    async importSales(
        { workspace }: WorkspaceScope,
        caller: AuthUser,
        id: string,
        dryRun: boolean,
        body: unknown,
    ) {
        const connection = await this.csvSaleSource(workspace.id, id);
        const drafts = this.readCsv(body, SALE_CSV_COLUMNS, (row) =>
            parseSale(saleFromCsv(row), this.tenant(workspace)),
        );
        if (dryRun)
            return { dryRun, rows: drafts.length, accepted: 0, duplicates: 0 };
        const result = await this.sales.upsertSales(
            workspace.id,
            connection.id,
            drafts,
            this.importAudit(
                workspace,
                caller,
                AUDIT_ACTIONS.salesImported,
                connection,
                drafts.length,
            ),
        );
        await this.markHealthy(connection);
        await this.queue.enqueue(
            result.changed.map((saleId) => ({
                name: 'attribution.sale',
                saleId,
            })),
        );
        return {
            dryRun,
            rows: drafts.length,
            accepted: result.changed.length,
            duplicates: result.duplicates,
        };
    }

    async importTouchpoints(
        { workspace }: WorkspaceScope,
        caller: AuthUser,
        id: string,
        dryRun: boolean,
        body: unknown,
    ) {
        const connection = await this.csvSaleSource(workspace.id, id);
        const drafts = this.readCsv(body, TOUCH_CSV_COLUMNS, (row) =>
            parseTouch(touchFromCsv(row), this.tenant(workspace)),
        );
        if (dryRun)
            return { dryRun, rows: drafts.length, accepted: 0, duplicates: 0 };
        const result = await this.storeTouches(
            workspace.id,
            drafts,
            this.importAudit(
                workspace,
                caller,
                AUDIT_ACTIONS.touchpointsImported,
                connection,
                drafts.length,
            ),
        );
        return {
            dryRun,
            rows: drafts.length,
            accepted: result.changed.length,
            duplicates: result.duplicates,
        };
    }

    private async storeTouches(
        workspaceId: string,
        drafts: TouchDraft[],
        audit?: ReturnType<AuditService['draft']>,
    ) {
        const campaigns = await this.sales.campaignIndex(workspaceId);
        const rows: TouchDraftRow[] = drafts.map((draft) => ({
            ...draft,
            ...matchTouch(draft, campaigns),
        }));
        const result = await this.sales.upsertTouchpoints(
            workspaceId,
            rows,
            audit,
        );
        const earliest = new Map<string, Date>();
        for (const t of result.changed) {
            const seen = earliest.get(t.customerKey);
            if (!seen || t.occurredAt < seen)
                earliest.set(t.customerKey, t.occurredAt);
        }
        await this.queue.enqueue(
            [...earliest].map(([customerKey, since]) => ({
                name: 'attribution.customer',
                workspaceId,
                customerKey,
                since: since.toISOString(),
            })),
        );
        return result;
    }

    private split<T>(items: unknown[], parse: (item: unknown) => Parsed<T>) {
        const valid: T[] = [];
        const rejected: Rejected[] = [];
        items.forEach((item, index) => {
            const parsed = parse(item);
            if (parsed.ok) valid.push(parsed.value);
            else rejected.push({ index, errors: parsed.errors });
        });
        return { valid, rejected };
    }

    private readCsv<T>(
        body: unknown,
        columns: TableColumns,
        parse: (row: Record<string, string>) => Parsed<T>,
    ): T[] {
        const csv = typeof body === 'string' ? body : '';
        if (!csv.trim() || Buffer.byteLength(csv) > CSV_MAX_BYTES) {
            throw new BadRequestException(IMPORT_HAS_ERRORS);
        }
        const table = readTable(csv, columns);
        const errors: Record<string, string[]> = {};
        const add = (line: number, column: string, messages: string[]) => {
            (errors[column ? `line ${line}, ${column}` : `line ${line}`] ??=
                []).push(...messages);
        };
        if (!table.ok) {
            table.issues.forEach((i) => add(i.line, i.column, [i.message]));
            throw new UnprocessableEntityException({
                message: IMPORT_HAS_ERRORS,
                errors,
            });
        }
        const drafts: T[] = [];
        for (const { line, values } of table.rows) {
            const parsed = parse(values);
            if (parsed.ok) drafts.push(parsed.value);
            else
                Object.entries(parsed.errors).forEach(([field, m]) =>
                    add(line, field, m),
                );
        }
        if (Object.keys(errors).length) {
            throw new UnprocessableEntityException({
                message: IMPORT_HAS_ERRORS,
                errors,
            });
        }
        return drafts;
    }

    private tenant(workspace: Workspace): Tenant {
        return {
            workspaceId: workspace.id,
            timezone: workspace.timezone,
            secret:
                this.config.get<string>('CUSTOMER_KEY_SECRET') ??
                DEV_CUSTOMER_KEY_SECRET,
        };
    }

    private async markHealthy(connection: Connection) {
        const at = new Date();
        await this.connections.transition(
            connection.workspaceId,
            connection.id,
            {
                from: LIVE,
                to: ConnectionStatus.HEALTHY,
                patch: { lastSyncedAt: at, lastSucceededAt: at },
            },
        );
    }

    private importAudit(
        workspace: Workspace,
        caller: AuthUser,
        action: (typeof AUDIT_ACTIONS)['salesImported' | 'touchpointsImported'],
        connection: Connection,
        rows: number,
    ) {
        return this.audit.draft({
            action,
            actor: actorOf(caller),
            target: { type: AUDIT_TARGETS.connection, id: connection.id },
            workspaceId: workspace.id,
            after: { rows },
        });
    }

    private async ingestConnection(workspaceId: string, id: string) {
        const connection = await this.connections.find(workspaceId, id);
        if (!connection) throw new NotFoundException(CONNECTION_NOT_FOUND);
        if (
            connection.provider !== ConnectionProvider.INGEST_API ||
            connection.status === ConnectionStatus.DISCONNECTED
        ) {
            throw new ConflictException(INGEST_ONLY);
        }
        return connection;
    }

    private async csvSaleSource(workspaceId: string, id: string) {
        const connection = await this.connections.find(workspaceId, id);
        if (!connection) throw new NotFoundException(CONNECTION_NOT_FOUND);
        if (
            connection.provider !== ConnectionProvider.CSV ||
            connection.kind !== ConnectionKind.SALE_SOURCE ||
            !LIVE.includes(connection.status)
        ) {
            throw new ConflictException(SALES_SOURCE_ONLY);
        }
        return connection;
    }
}
