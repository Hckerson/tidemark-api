import { Injectable } from '@nestjs/common';
import type {
    HomeView,
    Membership,
    User,
    WorkspaceRole,
} from 'generated/prisma/client';
import { PrismaService } from '@common/database/prisma.service';
import { repoCall } from './repo-call';
import type { AuditDraft } from './audit.repo';

export type MemberRow = Membership & {
    user: Pick<User, 'id' | 'fullName' | 'email'>;
};

const memberInclude = {
    user: { select: { id: true, fullName: true, email: true } },
} as const;

@Injectable()
export class MembershipRepo {
    constructor(private readonly prisma: PrismaService) {}

    find(workspaceId: string, userId: string): Promise<MemberRow | null> {
        return repoCall('Failed to find membership', () =>
            this.prisma.membership.findUnique({
                where: { workspaceId_userId: { workspaceId, userId } },
                include: memberInclude,
            }),
        );
    }

    list(workspaceId: string): Promise<MemberRow[]> {
        return repoCall('Failed to list members', () =>
            this.prisma.membership.findMany({
                where: { workspaceId },
                include: memberInclude,
                orderBy: { createdAt: 'asc' },
            }),
        );
    }

    async hasEmail(workspaceId: string, email: string): Promise<boolean> {
        const count = await repoCall('Failed to check member email', () =>
            this.prisma.membership.count({
                where: { workspaceId, user: { email } },
            }),
        );
        return count > 0;
    }

    setRole(
        workspaceId: string,
        userId: string,
        role: WorkspaceRole,
        audit: AuditDraft,
    ): Promise<MemberRow> {
        return repoCall('Failed to change role', () =>
            this.prisma.$transaction(async (tx) => {
                await tx.auditEvent.create({ data: audit });
                return tx.membership.update({
                    where: { workspaceId_userId: { workspaceId, userId } },
                    data: { role, homeView: null },
                    include: memberInclude,
                });
            }),
        );
    }

    setHomeView(
        workspaceId: string,
        userId: string,
        homeView: HomeView | null,
    ): Promise<MemberRow> {
        return repoCall('Failed to set home view', () =>
            this.prisma.membership.update({
                where: { workspaceId_userId: { workspaceId, userId } },
                data: { homeView },
                include: memberInclude,
            }),
        );
    }

    remove(workspaceId: string, userId: string, audit: AuditDraft) {
        return repoCall('Failed to remove member', () =>
            this.prisma.$transaction(async (tx) => {
                await tx.auditEvent.create({ data: audit });
                await tx.membership.delete({
                    where: { workspaceId_userId: { workspaceId, userId } },
                });
            }),
        );
    }
}
