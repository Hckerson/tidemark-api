import { Injectable } from '@nestjs/common';
import { WorkspaceRole, type OwnershipTransfer } from 'generated/prisma/client';
import { PrismaService } from '@common/database/prisma.service';
import { repoCall } from './repo-call';
import type { AuditDraft } from './audit.repo';

const open = { acceptedAt: null, cancelledAt: null } as const;

@Injectable()
export class OwnershipRepo {
    constructor(private readonly prisma: PrismaService) {}

    findOpen(workspaceId: string): Promise<OwnershipTransfer | null> {
        return repoCall('Failed to find transfer', () =>
            this.prisma.ownershipTransfer.findFirst({
                where: { workspaceId, ...open },
            }),
        );
    }

    open(
        workspaceId: string,
        fromUserId: string,
        toUserId: string,
        audit: AuditDraft,
    ): Promise<OwnershipTransfer> {
        return repoCall('Failed to open transfer', () =>
            this.prisma.$transaction(async (tx) => {
                const transfer = await tx.ownershipTransfer.create({
                    data: { workspaceId, fromUserId, toUserId },
                });
                await tx.auditEvent.create({
                    data: { ...audit, targetId: transfer.id },
                });
                return transfer;
            }),
        );
    }

    cancel(
        workspaceId: string,
        id: string,
        at: Date,
        audit: AuditDraft,
    ): Promise<boolean> {
        return repoCall('Failed to cancel transfer', () =>
            this.prisma.$transaction(async (tx) => {
                const { count } = await tx.ownershipTransfer.updateMany({
                    where: { id, workspaceId, ...open },
                    data: { cancelledAt: at },
                });
                if (count === 1) await tx.auditEvent.create({ data: audit });
                return count === 1;
            }),
        );
    }

    complete(
        transfer: OwnershipTransfer,
        at: Date,
        audit: AuditDraft,
    ): Promise<boolean> {
        const { id, workspaceId, fromUserId, toUserId } = transfer;
        return repoCall('Failed to complete transfer', () =>
            this.prisma.$transaction(async (tx) => {
                const { count } = await tx.ownershipTransfer.updateMany({
                    where: { id, ...open },
                    data: { acceptedAt: at },
                });
                if (count !== 1) return false;

                await tx.membership.update({
                    where: {
                        workspaceId_userId: { workspaceId, userId: fromUserId },
                    },
                    data: { role: WorkspaceRole.ADMIN, homeView: null },
                });
                await tx.membership.update({
                    where: {
                        workspaceId_userId: { workspaceId, userId: toUserId },
                    },
                    data: { role: WorkspaceRole.OWNER, homeView: null },
                });
                await tx.workspace.update({
                    where: { id: workspaceId },
                    data: { ownerId: toUserId },
                });
                await tx.auditEvent.create({ data: audit });
                return true;
            }),
        );
    }
}
