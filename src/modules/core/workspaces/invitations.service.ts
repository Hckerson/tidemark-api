import {
    ConflictException,
    ForbiddenException,
    GoneException,
    Inject,
    Injectable,
    NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
    ADMIN_LIMIT,
    ALREADY_MEMBER,
    DAY_MS,
    INVITATION_EXPIRY_DAYS,
    INVITATION_INVALID,
    invitationInvalid,
    INVITATION_NOT_FOUND,
    INVITE_EMAIL_MISMATCH,
    INVITE_PATH,
} from '@common/enums/workspace';
import { MAILER, type Mailer } from '@common/mail';
import {
    InvitationRepo,
    type InvitationWithWorkspace,
} from '@common/repos/invitation.repo';
import { MembershipRepo } from '@common/repos/membership.repo';
import type { AuthUser } from '@common/security';
import { AUDIT_ACTIONS, AUDIT_TARGETS } from '@core/audit/audit-actions';
import { actorOf, AuditService } from '@core/audit/audit.service';
import { hashToken, newToken } from '@lib/token';
import type { CreateInvitationDto } from './dto';
import { invitationMail } from './invitation-mail';
import { toInvitation, toMyWorkspace } from './mappers';
import { can } from './permissions';
import type { WorkspaceScope } from './workspace.types';

const normalise = (email: string) => email.trim().toLowerCase();

@Injectable()
export class InvitationsService {
    constructor(
        private readonly invitations: InvitationRepo,
        private readonly memberships: MembershipRepo,
        private readonly audit: AuditService,
        private readonly config: ConfigService,
        @Inject(MAILER) private readonly mailer: Mailer,
    ) {}

    async invite(
        { workspace, membership }: WorkspaceScope,
        caller: AuthUser,
        dto: CreateInvitationDto,
    ) {
        if (
            !can(membership.role, 'member.invite', { requestedRole: dto.role })
        ) {
            throw new ForbiddenException(ADMIN_LIMIT);
        }
        const email = normalise(dto.email);
        if (await this.memberships.hasEmail(workspace.id, email)) {
            throw new ConflictException(ALREADY_MEMBER);
        }

        const token = newToken();
        const invitation = await this.invitations.send(
            workspace.id,
            {
                email,
                role: dto.role,
                tokenHash: hashToken(token),
                invitedById: caller.id,
                expiresAt: new Date(
                    Date.now() + INVITATION_EXPIRY_DAYS * DAY_MS,
                ),
            },
            this.audit.draft({
                action: AUDIT_ACTIONS.invitationSent,
                actor: actorOf(caller),
                target: { type: AUDIT_TARGETS.invitation, id: '' },
                workspaceId: workspace.id,
                after: { email, role: dto.role },
            }),
        );
        const link = `${this.config.get<string>('FRONTEND_URL')}${INVITE_PATH}/${token}`;
        await this.mailer.send(
            invitationMail(email, workspace.name, dto.role, link),
        );
        return toInvitation(invitation);
    }

    async list({ workspace }: WorkspaceScope) {
        const open = await this.invitations.listOpen(workspace.id, new Date());
        return open.map(toInvitation);
    }

    async revoke({ workspace }: WorkspaceScope, caller: AuthUser, id: string) {
        const revoked = await this.invitations.revoke(
            workspace.id,
            id,
            new Date(),
            this.audit.draft({
                action: AUDIT_ACTIONS.invitationRevoked,
                actor: actorOf(caller),
                target: { type: AUDIT_TARGETS.invitation, id },
                workspaceId: workspace.id,
            }),
        );
        if (!revoked) throw new NotFoundException(INVITATION_NOT_FOUND);
    }

    async preview(token: string) {
        const invitation = await this.open(token);
        return {
            workspaceName: invitation.workspace.name,
            role: invitation.role,
            email: invitation.email,
            expiresAt: invitation.expiresAt,
            inviterName: invitation.invitedBy.fullName,
        };
    }

    /** PG13: invitations waiting for the signed-in email, accepted by id (the token is never stored). */
    async mine(caller: AuthUser) {
        const invitations = await this.invitations.openForEmail(
            normalise(caller.email),
            new Date(),
        );
        return invitations.map((invitation) => ({
            id: invitation.id,
            workspaceName: invitation.workspace.name,
            workspaceSlug: invitation.workspace.slug,
            role: invitation.role,
            inviterName: invitation.invitedBy.fullName,
            expiresAt: invitation.expiresAt,
        }));
    }

    async acceptMine(id: string, caller: AuthUser) {
        const invitation = await this.invitations.findOpenById(id, new Date());
        if (!invitation) throw new GoneException(INVITATION_INVALID);
        return this.join(invitation, caller);
    }

    async accept(token: string, caller: AuthUser) {
        return this.join(await this.open(token), caller);
    }

    private async join(invitation: InvitationWithWorkspace, caller: AuthUser) {
        if (invitation.email !== normalise(caller.email)) {
            throw new ForbiddenException(INVITE_EMAIL_MISMATCH);
        }
        if (await this.memberships.find(invitation.workspaceId, caller.id)) {
            throw new ConflictException(ALREADY_MEMBER);
        }

        const membership = await this.invitations.accept(
            invitation,
            caller.id,
            new Date(),
            this.audit.draft({
                action: AUDIT_ACTIONS.invitationAccepted,
                actor: actorOf(caller),
                target: { type: AUDIT_TARGETS.invitation, id: invitation.id },
                workspaceId: invitation.workspaceId,
                after: { userId: caller.id, role: invitation.role },
            }),
        );
        if (!membership) throw new GoneException(INVITATION_INVALID);
        return toMyWorkspace(invitation.workspace, membership);
    }

    private async open(token: string) {
        const invitation = await this.invitations.findOpenByToken(
            hashToken(token),
            new Date(),
        );
        if (!invitation) {
            throw new GoneException(
                invitationInvalid(
                    await this.invitations.inviterByToken(hashToken(token)),
                ),
            );
        }
        return invitation;
    }
}
