import { WorkspaceRole } from 'generated/prisma/enums';

const { OWNER, ADMIN, EDITOR, VIEWER } = WorkspaceRole;

const EVERYONE = [OWNER, ADMIN, EDITOR, VIEWER];
const PLANNERS = [OWNER, ADMIN, EDITOR];
const MANAGERS = [OWNER, ADMIN];
const OWNER_ONLY = [OWNER];

export const PERMISSIONS = {
    'workspace.read': EVERYONE,
    export: EVERYONE,
    comment: EVERYONE,
    'view.personal': EVERYONE,
    'plan.edit': PLANNERS,
    'connection.create': PLANNERS,
    'connection.resync': PLANNERS,
    'connection.manage': MANAGERS,
    'connection.reconnect': MANAGERS,
    'workspace.settings': MANAGERS,
    'member.invite': MANAGERS,
    'member.remove': MANAGERS,
    'member.role': MANAGERS,
    'snapshot.manage': MANAGERS,
    'audit.read': MANAGERS,
    billing: OWNER_ONLY,
    'ownership.transfer': OWNER_ONLY,
    'workspace.delete': OWNER_ONLY,
} as const satisfies Record<string, readonly WorkspaceRole[]>;

export type WorkspaceAction = keyof typeof PERMISSIONS;

export interface MemberChange {
    targetRole?: WorkspaceRole;
    requestedRole?: WorkspaceRole;
    isCreator?: boolean;
}

const CREATOR_ACTIONS: readonly WorkspaceAction[] = ['connection.reconnect'];

const MEMBER_ACTIONS: readonly WorkspaceAction[] = [
    'member.invite',
    'member.remove',
    'member.role',
];

const ADMIN_MANAGEABLE: readonly WorkspaceRole[] = [EDITOR, VIEWER];

export const withinAdminLimit = (
    role: WorkspaceRole,
    { targetRole, requestedRole }: MemberChange,
): boolean =>
    role !== ADMIN ||
    [targetRole, requestedRole].every(
        (other) => other === undefined || ADMIN_MANAGEABLE.includes(other),
    );

export const can = (
    role: WorkspaceRole,
    action: WorkspaceAction,
    change: MemberChange = {},
): boolean =>
    ((PERMISSIONS[action] as readonly WorkspaceRole[]).includes(role) ||
        (CREATOR_ACTIONS.includes(action) &&
            change.isCreator === true &&
            can(role, 'connection.create'))) &&
    (!MEMBER_ACTIONS.includes(action) || withinAdminLimit(role, change));

export const rolesFor = (action: WorkspaceAction): readonly WorkspaceRole[] =>
    PERMISSIONS[action];
