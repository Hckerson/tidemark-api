export const AUDIT_ACTIONS = {
    passwordResetRequested: 'auth.password_reset_requested',
    passwordResetCompleted: 'auth.password_reset_completed',
    passwordChanged: 'auth.password_changed',
    emailVerified: 'auth.email_verified',
    sessionsRevoked: 'auth.sessions_revoked',
    workspaceCreated: 'workspace.created',
    workspaceSettingsChanged: 'workspace.settings_changed',
    workspaceRenamed: 'workspace.renamed',
    workspaceDeleted: 'workspace.deleted',
    workspaceStaffAccess: 'workspace.staff_access',
    memberRoleChanged: 'member.role_changed',
    memberRemoved: 'member.removed',
    invitationSent: 'invitation.sent',
    invitationRevoked: 'invitation.revoked',
    invitationAccepted: 'invitation.accepted',
    ownershipTransferOpened: 'ownership.transfer_opened',
    ownershipTransferCancelled: 'ownership.transfer_cancelled',
    ownershipTransferred: 'ownership.transferred',
} as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[keyof typeof AUDIT_ACTIONS];

export const AUDIT_TARGETS = {
    user: 'user',
    workspace: 'workspace',
    membership: 'membership',
    invitation: 'invitation',
    ownershipTransfer: 'ownership_transfer',
} as const;

export type AuditTarget = (typeof AUDIT_TARGETS)[keyof typeof AUDIT_TARGETS];
