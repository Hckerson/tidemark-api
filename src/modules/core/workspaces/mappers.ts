import type {
    HomeView,
    Invitation,
    Membership,
    OwnershipTransfer,
    Workspace,
    WorkspaceRole,
} from 'generated/prisma/client';
import { ROLE_HOME_VIEWS } from '@common/enums/workspace';
import type { MemberRow } from '@common/repos/membership.repo';

export const effectiveHomeView = ({
    role,
    homeView,
}: {
    role: WorkspaceRole;
    homeView: HomeView | null;
}): HomeView =>
    homeView && ROLE_HOME_VIEWS[role].includes(homeView)
        ? homeView
        : ROLE_HOME_VIEWS[role][0];

export const toWorkspace = ({
    id,
    name,
    slug,
    currency,
    timezone,
    paceTolerancePct,
    defaultModel,
    ownerId,
    createdAt,
    conversionSourceId,
}: Workspace) => ({
    id,
    name,
    slug,
    currency,
    timezone,
    paceTolerancePct,
    defaultModel,
    ownerId,
    createdAt,
    conversionSourceId,
    deduplication: conversionSourceId !== null,
});

export const toMyWorkspace = (
    workspace: Workspace,
    membership: Membership,
) => ({
    workspace: toWorkspace(workspace),
    role: membership.role,
    homeView: effectiveHomeView(membership),
});

export const toMember = (row: MemberRow) => ({
    userId: row.user.id,
    fullName: row.user.fullName,
    email: row.user.email,
    role: row.role,
    homeView: effectiveHomeView(row),
    joinedAt: row.createdAt,
});

export const toInvitation = ({
    id,
    email,
    role,
    invitedById,
    createdAt,
    expiresAt,
}: Invitation) => ({ id, email, role, invitedById, createdAt, expiresAt });

export const toTransfer = ({
    id,
    fromUserId,
    toUserId,
    createdAt,
}: OwnershipTransfer) => ({ id, fromUserId, toUserId, createdAt });
