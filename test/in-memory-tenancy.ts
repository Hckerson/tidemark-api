import { randomUUID } from 'node:crypto';
import { HttpStatus } from '@nestjs/common';
import {
    AttributionModel,
    Prisma,
    WorkspaceRole,
    type AuditEvent,
    type HomeView,
    type Invitation,
    type Membership,
    type OwnershipTransfer,
    type User,
    type Workspace,
} from 'generated/prisma/client';
import { RepoError } from '@common/errors/repo.error';
import { UNIQUE_VIOLATION } from '@common/enums/prisma';
import type { AuditDraft, AuditPage } from '@common/repos/audit.repo';
import { byOrder } from './sort';
import type { InvitationDraft } from '@common/repos/invitation.repo';
import type { MemberRow } from '@common/repos/membership.repo';
import type {
    WorkspaceDraft,
    WorkspaceSettings,
} from '@common/repos/workspace.repo';

interface Alias {
    workspaceId: string;
    slug: string;
    expiresAt: Date;
}

type UserLookup = (id: string) => User | undefined;

const conflict = () =>
    new RepoError(
        'In-memory unique violation',
        HttpStatus.CONFLICT,
        new Prisma.PrismaClientKnownRequestError('Prisma', {
            code: UNIQUE_VIOLATION,
            clientVersion: 'test',
        }),
    );

const isOpenInvitation = (invitation: Invitation) =>
    !invitation.acceptedAt && !invitation.revokedAt;

const isOpenTransfer = (transfer: OwnershipTransfer) =>
    !transfer.acceptedAt && !transfer.cancelledAt;

export class InMemoryTenancy {
    readonly workspaces = new Map<string, Workspace>();
    readonly aliases: Alias[] = [];
    readonly memberships: Membership[] = [];
    readonly invitations: Invitation[] = [];
    readonly transfers: OwnershipTransfer[] = [];
    readonly audit: AuditEvent[] = [];

    constructor(private readonly userOf: UserLookup) {}

    readonly auditRepo = {
        append: (draft: AuditDraft) => Promise.resolve(this.append(draft)),
        listForWorkspace: (workspaceId: string, page: AuditPage) =>
            Promise.resolve(
                this.audit
                    .filter((event) => event.workspaceId === workspaceId)
                    .map((event, seq) => ({ event, seq }))
                    .sort(
                        (a, b) =>
                            byOrder<AuditEvent>([{ [page.sort]: page.dir }])(
                                a.event,
                                b.event,
                            ) ||
                            (page.dir === 'asc'
                                ? a.seq - b.seq
                                : b.seq - a.seq),
                    )
                    .map(({ event }) => event)
                    .slice(page.offset, page.offset + page.limit),
            ),
        actorNames: (ids: string[]) =>
            Promise.resolve(
                new Map(
                    ids.flatMap((id) => {
                        const user = this.userOf(id);
                        return user ? [[id, user.fullName] as const] : [];
                    }),
                ),
            ),
    };

    readonly workspaceRepo = {
        create: (draft: WorkspaceDraft, audit: AuditDraft) => {
            if (this.slugTaken(draft.slug)) return Promise.reject(conflict());
            const now = new Date();
            const workspace: Workspace = {
                id: randomUUID(),
                ...draft,
                paceTolerancePct: 10,
                defaultModel: AttributionModel.POSITION_BASED,
                createdAt: now,
                updatedAt: now,
                deletedAt: null,
                conversionSourceId: null,
                lookbackDays: 30,
            };
            this.workspaces.set(workspace.id, workspace);
            this.addMember(workspace.id, draft.ownerId, WorkspaceRole.OWNER);
            this.append({
                ...audit,
                workspaceId: workspace.id,
                targetId: workspace.id,
            });
            return Promise.resolve(workspace);
        },
        findLive: (slug: string) =>
            Promise.resolve(
                [...this.workspaces.values()].find(
                    (w) => w.slug === slug && !w.deletedAt,
                ) ?? null,
            ),
        findByAlias: (slug: string, now: Date) => {
            const alias = this.aliases.find(
                (a) => a.slug === slug && a.expiresAt > now,
            );
            const workspace = alias && this.workspaces.get(alias.workspaceId);
            return Promise.resolve(
                workspace && !workspace.deletedAt ? workspace : null,
            );
        },
        slugHolder: (slug: string, now: Date) => {
            const workspace = [...this.workspaces.values()].find(
                (w) => w.slug === slug,
            );
            const alias = this.aliases.find(
                (a) => a.slug === slug && a.expiresAt > now,
            );
            return Promise.resolve(workspace?.id ?? alias?.workspaceId ?? null);
        },
        listForUser: (userId: string) =>
            Promise.resolve(
                this.memberships
                    .filter((m) => m.userId === userId)
                    .map((m) => ({
                        ...m,
                        workspace: this.workspaces.get(
                            m.workspaceId,
                        ) as Workspace,
                    }))
                    .filter((row) => !row.workspace.deletedAt),
            ),
        update: (id: string, settings: WorkspaceSettings) =>
            Promise.resolve(this.patchWorkspace(id, settings)),
        rename: (
            workspace: Workspace,
            slug: string,
            aliasExpiresAt: Date,
            audit: AuditDraft,
        ) => {
            this.removeAlias(slug);
            this.aliases.push({
                workspaceId: workspace.id,
                slug: workspace.slug,
                expiresAt: aliasExpiresAt,
            });
            this.append(audit);
            return Promise.resolve(this.patchWorkspace(workspace.id, { slug }));
        },
        restorable: (ownerId: string, since: Date) =>
            Promise.resolve(
                [...this.workspaces.values()]
                    .filter(
                        (w) =>
                            w.ownerId === ownerId &&
                            w.deletedAt &&
                            w.deletedAt >= since,
                    )
                    .sort(
                        (a, b) =>
                            (b.deletedAt as Date).getTime() -
                            (a.deletedAt as Date).getTime(),
                    ),
            ),
        restore: (
            slug: string,
            ownerId: string,
            since: Date,
            audit: (workspace: Workspace) => AuditDraft,
        ) => {
            const found = [...this.workspaces.values()].find(
                (w) =>
                    w.slug === slug &&
                    w.ownerId === ownerId &&
                    w.deletedAt &&
                    w.deletedAt >= since,
            );
            if (!found) return Promise.resolve(null);
            this.append(audit(found));
            return Promise.resolve(
                this.patchWorkspace(found.id, { deletedAt: null }),
            );
        },
        softDelete: (id: string, at: Date, audit: AuditDraft) => {
            this.append(audit);
            return Promise.resolve(this.patchWorkspace(id, { deletedAt: at }));
        },
    };

    readonly membershipRepo = {
        find: (workspaceId: string, userId: string) =>
            Promise.resolve(this.row(workspaceId, userId)),
        list: (workspaceId: string) =>
            Promise.resolve(
                this.memberships
                    .filter((m) => m.workspaceId === workspaceId)
                    .map((m) => this.toRow(m)),
            ),
        hasEmail: (workspaceId: string, email: string) =>
            Promise.resolve(
                this.memberships.some(
                    (m) =>
                        m.workspaceId === workspaceId &&
                        this.userOf(m.userId)?.email === email,
                ),
            ),
        setRole: (
            workspaceId: string,
            userId: string,
            role: WorkspaceRole,
            audit: AuditDraft,
        ) => {
            this.append(audit);
            return Promise.resolve(
                this.patchMember(workspaceId, userId, { role, homeView: null }),
            );
        },
        setHomeView: (
            workspaceId: string,
            userId: string,
            homeView: HomeView | null,
        ) =>
            Promise.resolve(
                this.patchMember(workspaceId, userId, { homeView }),
            ),
        remove: (workspaceId: string, userId: string, audit: AuditDraft) => {
            this.append(audit);
            const index = this.memberships.findIndex(
                (m) => m.workspaceId === workspaceId && m.userId === userId,
            );
            this.memberships.splice(index, 1);
            return Promise.resolve();
        },
    };

    readonly invitationRepo = {
        send: (
            workspaceId: string,
            draft: InvitationDraft,
            audit: AuditDraft,
        ) => {
            const existing = this.invitations.find(
                (i) =>
                    i.workspaceId === workspaceId &&
                    i.email === draft.email &&
                    isOpenInvitation(i),
            );
            const invitation: Invitation = existing
                ? Object.assign(existing, draft)
                : {
                      id: randomUUID(),
                      workspaceId,
                      ...draft,
                      createdAt: new Date(),
                      acceptedAt: null,
                      revokedAt: null,
                  };
            if (!existing) this.invitations.push(invitation);
            this.append({ ...audit, targetId: invitation.id });
            return Promise.resolve({ ...invitation });
        },
        listOpen: (workspaceId: string, now: Date) =>
            Promise.resolve(
                this.invitations.filter(
                    (i) =>
                        i.workspaceId === workspaceId &&
                        isOpenInvitation(i) &&
                        i.expiresAt > now,
                ),
            ),
        revoke: (
            workspaceId: string,
            id: string,
            at: Date,
            audit: AuditDraft,
        ) => {
            const invitation = this.invitations.find(
                (i) =>
                    i.id === id &&
                    i.workspaceId === workspaceId &&
                    isOpenInvitation(i),
            );
            if (!invitation) return Promise.resolve(false);
            invitation.revokedAt = at;
            this.append(audit);
            return Promise.resolve(true);
        },
        openForEmail: (email: string, now: Date) =>
            Promise.resolve(
                this.invitations
                    .filter((i) => i.email === email)
                    .reverse()
                    .flatMap((i) => this.openWithWorkspace(i, now) ?? []),
            ),
        findOpenById: (id: string, now: Date) =>
            Promise.resolve(
                this.openWithWorkspace(
                    this.invitations.find((i) => i.id === id),
                    now,
                ),
            ),
        findOpenByToken: (tokenHash: string, now: Date) => {
            const invitation = this.invitations.find(
                (i) =>
                    i.tokenHash === tokenHash &&
                    isOpenInvitation(i) &&
                    i.expiresAt > now,
            );
            const workspace =
                invitation && this.workspaces.get(invitation.workspaceId);
            return Promise.resolve(
                invitation && workspace && !workspace.deletedAt
                    ? {
                          ...invitation,
                          workspace,
                          invitedBy: {
                              fullName:
                                  this.userOf(invitation.invitedById)
                                      ?.fullName ?? '',
                          },
                      }
                    : null,
            );
        },
        inviterByToken: (tokenHash: string) => {
            const invitation = this.invitations.find(
                (i) => i.tokenHash === tokenHash,
            );
            return Promise.resolve(
                invitation
                    ? (this.userOf(invitation.invitedById)?.fullName ?? null)
                    : null,
            );
        },
        accept: (
            invitation: Invitation,
            userId: string,
            now: Date,
            audit: AuditDraft,
        ) => {
            const stored = this.invitations.find((i) => i.id === invitation.id);
            if (
                !stored ||
                !isOpenInvitation(stored) ||
                stored.expiresAt <= now
            ) {
                return Promise.resolve(null);
            }
            if (this.row(stored.workspaceId, userId)) {
                return Promise.reject(conflict());
            }
            stored.acceptedAt = now;
            const membership = this.addMember(
                stored.workspaceId,
                userId,
                stored.role,
            );
            this.append(audit);
            return Promise.resolve(membership);
        },
    };

    readonly ownershipRepo = {
        findOpen: (workspaceId: string) =>
            Promise.resolve(
                this.transfers.find(
                    (t) => t.workspaceId === workspaceId && isOpenTransfer(t),
                ) ?? null,
            ),
        open: (
            workspaceId: string,
            fromUserId: string,
            toUserId: string,
            audit: AuditDraft,
        ) => {
            const transfer: OwnershipTransfer = {
                id: randomUUID(),
                workspaceId,
                fromUserId,
                toUserId,
                createdAt: new Date(),
                acceptedAt: null,
                cancelledAt: null,
            };
            this.transfers.push(transfer);
            this.append({ ...audit, targetId: transfer.id });
            return Promise.resolve(transfer);
        },
        cancel: (
            workspaceId: string,
            id: string,
            at: Date,
            audit: AuditDraft,
        ) => {
            const transfer = this.transfers.find(
                (t) =>
                    t.id === id &&
                    t.workspaceId === workspaceId &&
                    isOpenTransfer(t),
            );
            if (!transfer) return Promise.resolve(false);
            transfer.cancelledAt = at;
            this.append(audit);
            return Promise.resolve(true);
        },
        complete: (
            transfer: OwnershipTransfer,
            at: Date,
            audit: AuditDraft,
        ) => {
            const stored = this.transfers.find((t) => t.id === transfer.id);
            if (!stored || !isOpenTransfer(stored))
                return Promise.resolve(false);
            stored.acceptedAt = at;
            this.patchMember(stored.workspaceId, stored.fromUserId, {
                role: WorkspaceRole.ADMIN,
                homeView: null,
            });
            this.patchMember(stored.workspaceId, stored.toUserId, {
                role: WorkspaceRole.OWNER,
                homeView: null,
            });
            this.patchWorkspace(stored.workspaceId, {
                ownerId: stored.toUserId,
            });
            this.append(audit);
            return Promise.resolve(true);
        },
    };

    private openWithWorkspace(invitation: Invitation | undefined, now: Date) {
        const workspace =
            invitation && this.workspaces.get(invitation.workspaceId);
        return invitation &&
            workspace &&
            !workspace.deletedAt &&
            isOpenInvitation(invitation) &&
            invitation.expiresAt > now
            ? {
                  ...invitation,
                  workspace,
                  invitedBy: {
                      fullName:
                          this.userOf(invitation.invitedById)?.fullName ?? '',
                  },
              }
            : null;
    }

    append(draft: AuditDraft): AuditEvent {
        const event: AuditEvent = {
            id: randomUUID(),
            workspaceId: draft.workspaceId ?? null,
            actorId: draft.actorId ?? null,
            actorKind: draft.actorKind,
            action: draft.action,
            targetType: draft.targetType,
            targetId: draft.targetId,
            before: (draft.before ?? null) as AuditEvent['before'],
            after: (draft.after ?? null) as AuditEvent['after'],
            reason: draft.reason ?? null,
            at: new Date(),
        };
        this.audit.push(event);
        return event;
    }

    private slugTaken(slug: string) {
        return [...this.workspaces.values()].some((w) => w.slug === slug);
    }

    private removeAlias(slug: string) {
        const index = this.aliases.findIndex((a) => a.slug === slug);
        if (index >= 0) this.aliases.splice(index, 1);
    }

    patchWorkspace(id: string, patch: Partial<Workspace>): Workspace {
        const current = this.workspaces.get(id) as Workspace;
        const updated = { ...current, ...patch, updatedAt: new Date() };
        this.workspaces.set(id, updated);
        return updated;
    }

    private addMember(
        workspaceId: string,
        userId: string,
        role: WorkspaceRole,
    ): Membership {
        const membership: Membership = {
            id: randomUUID(),
            workspaceId,
            userId,
            role,
            homeView: null,
            createdAt: new Date(),
        };
        this.memberships.push(membership);
        return membership;
    }

    private patchMember(
        workspaceId: string,
        userId: string,
        patch: Partial<Membership>,
    ): MemberRow {
        const membership = this.memberships.find(
            (m) => m.workspaceId === workspaceId && m.userId === userId,
        ) as Membership;
        Object.assign(membership, patch);
        return this.toRow(membership);
    }

    private row(workspaceId: string, userId: string): MemberRow | null {
        const membership = this.memberships.find(
            (m) => m.workspaceId === workspaceId && m.userId === userId,
        );
        return membership ? this.toRow(membership) : null;
    }

    private toRow(membership: Membership): MemberRow {
        const user = this.userOf(membership.userId) as User;
        return {
            ...membership,
            user: { id: user.id, fullName: user.fullName, email: user.email },
        };
    }
}
