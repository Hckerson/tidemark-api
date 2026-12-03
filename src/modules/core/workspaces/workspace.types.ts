import type { Workspace } from 'generated/prisma/client';
import type { MemberRow } from '@common/repos/membership.repo';
import type { RequestWithUser } from '@common/interfaces/req';

export interface WorkspaceScope {
    workspace: Workspace;
    membership: MemberRow;
}

export interface WorkspaceRequest extends RequestWithUser {
    scope?: WorkspaceScope;
}

export type ResolvedWorkspace = WorkspaceScope | { movedTo: string };
