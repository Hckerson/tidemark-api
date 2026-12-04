import { Injectable } from '@nestjs/common';
import type { AuditEvent, Prisma } from 'generated/prisma/client';
import { PrismaService } from '@common/database/prisma.service';
import { repoCall } from './repo-call';

export type AuditDraft = Prisma.AuditEventUncheckedCreateInput;

export interface AuditPage {
    sort: 'at' | 'action' | 'actorKind';
    dir: 'asc' | 'desc';
    limit: number;
    offset: number;
}

@Injectable()
export class AuditRepo {
    constructor(private readonly prisma: PrismaService) {}

    append(event: AuditDraft): Promise<AuditEvent> {
        return repoCall('Failed to append audit event', () =>
            this.prisma.auditEvent.create({ data: event }),
        );
    }

    listForWorkspace(
        workspaceId: string,
        page: AuditPage,
    ): Promise<AuditEvent[]> {
        return repoCall('Failed to list audit events', () =>
            this.prisma.auditEvent.findMany({
                where: { workspaceId },
                orderBy: [{ [page.sort]: page.dir }, { id: page.dir }],
                take: page.limit,
                skip: page.offset,
            }),
        );
    }

    async actorNames(ids: string[]): Promise<Map<string, string>> {
        if (!ids.length) return new Map();
        const users = await repoCall('Failed to read actor names', () =>
            this.prisma.user.findMany({
                where: { id: { in: [...new Set(ids)] } },
                select: { id: true, fullName: true },
            }),
        );
        return new Map(users.map((u) => [u.id, u.fullName]));
    }
}
