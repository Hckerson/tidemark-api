import type { MailMessage } from '@common/mail';
import { INVITATION_EXPIRY_DAYS, ROLE_LABELS } from '@common/enums/workspace';
import type { WorkspaceRole } from 'generated/prisma/client';

export const invitationMail = (
    to: string,
    workspaceName: string,
    role: WorkspaceRole,
    link: string,
): MailMessage => ({
    to,
    subject: `You are invited to ${workspaceName} on Tidemark`,
    text: [
        `You have been invited to join ${workspaceName} as ${ROLE_LABELS[role]}. The link works once and expires in ${INVITATION_EXPIRY_DAYS} days.`,
        link,
        `Accept it while signed in as ${to}. If you were not expecting this, ignore this email.`,
    ].join('\n\n'),
});
