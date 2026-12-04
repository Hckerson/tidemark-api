import { HomeView, WorkspaceRole } from 'generated/prisma/enums';

export const RESERVED_WORKSPACE_SLUGS = [
    'health',
    'notifications',
    'profile',
    'settings',
    'slug-availability',
] as const;

export const SLUG_MIN_LENGTH = 3;

export const SLUG_MAX_LENGTH = 48;

export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const SLUG_SUFFIX_LENGTH = 6;

export const SLUG_REDIRECT_DAYS = 90;

/** BR19: a deleted workspace can be restored by its Owner for this long, then it is purged. */
export const WORKSPACE_RECOVERY_DAYS = 30;

export const INVITATION_EXPIRY_DAYS = 7;

export const DAY_MS = 24 * 60 * 60 * 1000;

export const PACE_TOLERANCE_MAX_PCT = 100;

export const INVITE_PATH = '/invite';

export const ROLE_HOME_VIEWS: Record<WorkspaceRole, readonly HomeView[]> = {
    OWNER: [HomeView.GROWTH_LEAD, HomeView.WORKSPACE_ADMIN],
    ADMIN: [HomeView.GROWTH_LEAD, HomeView.WORKSPACE_ADMIN],
    EDITOR: [HomeView.MARKETER],
    VIEWER: [HomeView.FINANCE, HomeView.EXECUTIVE],
};

export const ROLE_LABELS: Record<WorkspaceRole, string> = {
    OWNER: 'Owner',
    ADMIN: 'Admin',
    EDITOR: 'Editor',
    VIEWER: 'Viewer',
};

export const WORKSPACE_NOT_FOUND = 'Workspace not found';

export const SLUG_MOVED = 'This workspace has a new address';

export const SLUG_TAKEN = 'That workspace address is taken. Choose another';

export const SLUG_RESERVED =
    'That workspace address is reserved. Choose another';

export const INVALID_CURRENCY = 'currency must be an ISO 4217 code';

export const INVALID_TIMEZONE = 'timezone must be an IANA time zone';

export const ADMIN_LIMIT = 'An Admin can only manage Editors and Viewers';

export const OWNER_BY_TRANSFER = 'The Owner changes only by ownership transfer';

export const ALREADY_MEMBER = 'That person is already a member';

export const MEMBER_NOT_FOUND = 'Member not found';

export const HOME_VIEW_NOT_ALLOWED =
    'That home view is not available for your role';

export const INVITATION_INVALID =
    'This invitation has expired, was revoked or was already used. Ask for a new one';

export const invitationInvalid = (inviterName: string | null) =>
    inviterName
        ? `This invitation has expired, was revoked or was already used. Ask ${inviterName} for a new one`
        : INVITATION_INVALID;

export const INVITE_EMAIL_MISMATCH =
    'This invitation was sent to a different email. Sign out and continue as the invited email';

export const INVITATION_NOT_FOUND = 'Invitation not found';

export const TRANSFER_TARGET_NOT_MEMBER =
    'Ownership can only go to a member of this workspace';

export const TRANSFER_ALREADY_OPEN = 'An ownership transfer is already waiting';

export const NO_OPEN_TRANSFER =
    'There is no ownership transfer waiting for you';

export const REASON_REQUIRED = 'State a reason to open a customer workspace';
