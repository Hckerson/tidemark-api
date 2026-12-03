import { Injectable } from '@nestjs/common';
import type { AuditEvent, Prisma } from 'generated/prisma/client';
import { PrismaService } from '@common/database/prisma.service';
import { repoCall } from './repo-call';

export type AuditDraft = Prisma.AuditEventUncheckedCreateInput;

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
        take: number,
        skip: number,
    ): Promise<AuditEvent[]> {
        return repoCall('Failed to list audit events', () =>
            this.prisma.auditEvent.findMany({
                where: { workspaceId },
                orderBy: [{ at: 'desc' }, { id: 'desc' }],
                take,
                skip,
            }),
        );
    }
}
