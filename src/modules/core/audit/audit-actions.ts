export const AUDIT_ACTIONS = {
    passwordResetRequested: 'auth.password_reset_requested',
    passwordResetCompleted: 'auth.password_reset_completed',
    passwordChanged: 'auth.password_changed',
    emailVerified: 'auth.email_verified',
    emailChanged: 'auth.email_changed',
    sessionsRevoked: 'auth.sessions_revoked',
    workspaceCreated: 'workspace.created',
    workspaceSettingsChanged: 'workspace.settings_changed',
    workspaceRenamed: 'workspace.renamed',
    workspaceDeleted: 'workspace.deleted',
    workspaceRestored: 'workspace.restored',
    workspaceStaffAccess: 'workspace.staff_access',
    memberRoleChanged: 'member.role_changed',
    memberRemoved: 'member.removed',
    invitationSent: 'invitation.sent',
    invitationRevoked: 'invitation.revoked',
    invitationAccepted: 'invitation.accepted',
    ownershipTransferOpened: 'ownership.transfer_opened',
    ownershipTransferCancelled: 'ownership.transfer_cancelled',
    ownershipTransferred: 'ownership.transferred',
    connectionAdded: 'connection.added',
    connectionPaused: 'connection.paused',
    connectionResumed: 'connection.resumed',
    connectionReconnected: 'connection.reconnected',
    connectionRemoved: 'connection.removed',
    connectionResyncRequested: 'connection.resync_requested',
    connectionPurged: 'connection.purged',
    conversionSourceChanged: 'conversion_source.changed',
    spendImported: 'spend.imported',
    ingestKeyCreated: 'ingest_key.created',
    ingestKeyRevoked: 'ingest_key.revoked',
    salesImported: 'sales.imported',
    touchpointsImported: 'touchpoints.imported',
} as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[keyof typeof AUDIT_ACTIONS];

export const AUDIT_TARGETS = {
    user: 'user',
    workspace: 'workspace',
    membership: 'membership',
    invitation: 'invitation',
    ownershipTransfer: 'ownership_transfer',
    connection: 'connection',
    spendImport: 'spend_import',
    ingestKey: 'ingest_key',
} as const;

export type AuditTarget = (typeof AUDIT_TARGETS)[keyof typeof AUDIT_TARGETS];

/** How the audit read names an actor who is not a workspace member (BR23). */
export const ACTOR_LABELS = {
    SYSTEM: 'Tidemark (scheduled job)',
    SUPPORT: 'Tidemark support',
    PLATFORM_ADMIN: 'Tidemark admin',
    ANONYMOUS: 'Signed-out visitor',
    FORMER_USER: 'Former user',
} as const;
