import { Injectable } from '@nestjs/common';
import type {
    Invitation,
    Membership,
    Workspace,
    WorkspaceRole,
} from 'generated/prisma/client';
import { PrismaService } from '@common/database/prisma.service';
import { repoCall } from './repo-call';
import type { AuditDraft } from './audit.repo';

export interface InvitationDraft {
    email: string;
    role: WorkspaceRole;
    tokenHash: string;
    invitedById: string;
    expiresAt: Date;
}

export type InvitationWithWorkspace = Invitation & {
    workspace: Workspace;
    invitedBy: { fullName: string };
};

const open = { acceptedAt: null, revokedAt: null } as const;

@Injectable()
export class InvitationRepo {
    constructor(private readonly prisma: PrismaService) {}

    send(
        workspaceId: string,
        draft: InvitationDraft,
        audit: AuditDraft,
    ): Promise<Invitation> {
        return repoCall('Failed to send invitation', () =>
            this.prisma.$transaction(async (tx) => {
                const existing = await tx.invitation.findFirst({
                    where: { workspaceId, email: draft.email, ...open },
                });
                const invitation = existing
                    ? await tx.invitation.update({
                          where: { id: existing.id },
                          data: draft,
                      })
                    : await tx.invitation.create({
                          data: { ...draft, workspaceId },
                      });
                await tx.auditEvent.create({
                    data: { ...audit, targetId: invitation.id },
                });
                return invitation;
            }),
        );
    }

    listOpen(workspaceId: string, now: Date): Promise<Invitation[]> {
        return repoCall('Failed to list invitations', () =>
            this.prisma.invitation.findMany({
                where: { workspaceId, ...open, expiresAt: { gt: now } },
                orderBy: { createdAt: 'asc' },
            }),
        );
    }

    revoke(
        workspaceId: string,
        id: string,
        at: Date,
        audit: AuditDraft,
    ): Promise<boolean> {
        return repoCall('Failed to revoke invitation', () =>
            this.prisma.$transaction(async (tx) => {
                const { count } = await tx.invitation.updateMany({
                    where: { id, workspaceId, ...open },
                    data: { revokedAt: at },
                });
                if (count === 1) await tx.auditEvent.create({ data: audit });
                return count === 1;
            }),
        );
    }

    findOpenByToken(
        tokenHash: string,
        now: Date,
    ): Promise<InvitationWithWorkspace | null> {
        return repoCall('Failed to find invitation', () =>
            this.prisma.invitation.findFirst({
                where: {
                    tokenHash,
                    ...open,
                    expiresAt: { gt: now },
                    workspace: { deletedAt: null },
                },
                include: {
                    workspace: true,
                    invitedBy: { select: { fullName: true } },
                },
            }),
        );
    }

    /** PG13: open invitations addressed to this email, in live workspaces, newest first. */
    openForEmail(email: string, now: Date): Promise<InvitationWithWorkspace[]> {
        return repoCall('Failed to list invitations', () =>
            this.prisma.invitation.findMany({
                where: {
                    email,
                    ...open,
                    expiresAt: { gt: now },
                    workspace: { deletedAt: null },
                },
                include: {
                    workspace: true,
                    invitedBy: { select: { fullName: true } },
                },
                orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            }),
        );
    }

    findOpenById(
        id: string,
        now: Date,
    ): Promise<InvitationWithWorkspace | null> {
        return repoCall('Failed to find invitation', () =>
            this.prisma.invitation.findFirst({
                where: {
                    id,
                    ...open,
                    expiresAt: { gt: now },
                    workspace: { deletedAt: null },
                },
                include: {
                    workspace: true,
                    invitedBy: { select: { fullName: true } },
                },
            }),
        );
    }

    /** The inviter's name for any invitation, open or not, so a dead link can say who to ask. */
    inviterByToken(tokenHash: string): Promise<string | null> {
        return repoCall('Failed to find invitation', () =>
            this.prisma.invitation
                .findUnique({
                    where: { tokenHash },
                    select: { invitedBy: { select: { fullName: true } } },
                })
                .then((row) => row?.invitedBy.fullName ?? null),
        );
    }

    accept(
        invitation: Invitation,
        userId: string,
        now: Date,
        audit: AuditDraft,
    ): Promise<Membership | null> {
        return repoCall('Failed to accept invitation', () =>
            this.prisma.$transaction(async (tx) => {
                const { count } = await tx.invitation.updateMany({
                    where: {
                        id: invitation.id,
                        ...open,
                        expiresAt: { gt: now },
                    },
                    data: { acceptedAt: now },
                });
                if (count !== 1) return null;

                const membership = await tx.membership.create({
                    data: {
                        workspaceId: invitation.workspaceId,
                        userId,
                        role: invitation.role,
                    },
                });
                await tx.auditEvent.create({ data: audit });
                return membership;
            }),
        );
    }
}
