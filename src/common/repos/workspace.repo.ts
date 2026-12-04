import { Injectable } from '@nestjs/common';
import {
    WorkspaceRole,
    type Membership,
    type Workspace,
} from 'generated/prisma/client';
import { PrismaService } from '@common/database/prisma.service';
import { repoCall } from './repo-call';
import type { AuditDraft } from './audit.repo';

export type WorkspaceDraft = Pick<
    Workspace,
    'name' | 'slug' | 'currency' | 'timezone' | 'ownerId'
>;

export type WorkspaceSettings = Partial<
    Pick<
        Workspace,
        | 'name'
        | 'currency'
        | 'timezone'
        | 'paceTolerancePct'
        | 'defaultModel'
        | 'lookbackDays'
    >
>;

export type MembershipWithWorkspace = Membership & { workspace: Workspace };

@Injectable()
export class WorkspaceRepo {
    constructor(private readonly prisma: PrismaService) {}

    create(draft: WorkspaceDraft, audit: AuditDraft): Promise<Workspace> {
        return repoCall('Failed to create workspace', () =>
            this.prisma.$transaction(async (tx) => {
                const workspace = await tx.workspace.create({ data: draft });
                await tx.membership.create({
                    data: {
                        workspaceId: workspace.id,
                        userId: draft.ownerId,
                        role: WorkspaceRole.OWNER,
                    },
                });
                await tx.auditEvent.create({
                    data: {
                        ...audit,
                        workspaceId: workspace.id,
                        targetId: workspace.id,
                    },
                });
                return workspace;
            }),
        );
    }

    findLive(slug: string): Promise<Workspace | null> {
        return repoCall('Failed to find workspace', () =>
            this.prisma.workspace.findFirst({
                where: { slug, deletedAt: null },
            }),
        );
    }

    async findByAlias(slug: string, now: Date): Promise<Workspace | null> {
        const alias = await repoCall('Failed to find workspace alias', () =>
            this.prisma.workspaceSlugAlias.findFirst({
                where: {
                    slug,
                    expiresAt: { gt: now },
                    workspace: { deletedAt: null },
                },
                include: { workspace: true },
            }),
        );
        return alias?.workspace ?? null;
    }

    async slugHolder(slug: string, now: Date): Promise<string | null> {
        const [workspace, alias] = await repoCall('Failed to check slug', () =>
            Promise.all([
                this.prisma.workspace.findFirst({ where: { slug } }),
                this.prisma.workspaceSlugAlias.findFirst({
                    where: { slug, expiresAt: { gt: now } },
                }),
            ]),
        );
        return workspace?.id ?? alias?.workspaceId ?? null;
    }

    listForUser(userId: string): Promise<MembershipWithWorkspace[]> {
        return repoCall('Failed to list workspaces', () =>
            this.prisma.membership.findMany({
                where: { userId, workspace: { deletedAt: null } },
                include: { workspace: true },
                orderBy: { workspace: { name: 'asc' } },
            }),
        );
    }

    update(id: string, settings: WorkspaceSettings): Promise<Workspace> {
        return repoCall('Failed to update workspace', () =>
            this.prisma.workspace.update({ where: { id }, data: settings }),
        );
    }

    rename(
        workspace: Workspace,
        slug: string,
        aliasExpiresAt: Date,
        audit: AuditDraft,
    ): Promise<Workspace> {
        return repoCall('Failed to rename workspace', () =>
            this.prisma.$transaction(async (tx) => {
                await tx.workspaceSlugAlias.deleteMany({ where: { slug } });
                await tx.workspaceSlugAlias.create({
                    data: {
                        workspaceId: workspace.id,
                        slug: workspace.slug,
                        expiresAt: aliasExpiresAt,
                    },
                });
                await tx.auditEvent.create({ data: audit });
                return tx.workspace.update({
                    where: { id: workspace.id },
                    data: { slug },
                });
            }),
        );
    }

    /** BR19: workspaces this person owns that were deleted since `since`, newest first. */
    restorable(ownerId: string, since: Date): Promise<Workspace[]> {
        return repoCall('Failed to list deleted workspaces', () =>
            this.prisma.workspace.findMany({
                where: { ownerId, deletedAt: { gte: since } },
                orderBy: [{ deletedAt: 'desc' }, { id: 'desc' }],
            }),
        );
    }

    /** Clears `deletedAt` and returns the workspace, or null when it was not restorable. */
    restore(
        slug: string,
        ownerId: string,
        since: Date,
        audit: (workspace: Workspace) => AuditDraft,
    ): Promise<Workspace | null> {
        return repoCall('Failed to restore workspace', () =>
            this.prisma.$transaction(async (tx) => {
                const found = await tx.workspace.findFirst({
                    where: { slug, ownerId, deletedAt: { gte: since } },
                });
                if (!found) return null;
                await tx.auditEvent.create({ data: audit(found) });
                return tx.workspace.update({
                    where: { id: found.id },
                    data: { deletedAt: null },
                });
            }),
        );
    }

    softDelete(id: string, at: Date, audit: AuditDraft): Promise<Workspace> {
        return repoCall('Failed to delete workspace', () =>
            this.prisma.$transaction(async (tx) => {
                await tx.auditEvent.create({ data: audit });
                return tx.workspace.update({
                    where: { id },
                    data: { deletedAt: at },
                });
            }),
        );
    }
}
