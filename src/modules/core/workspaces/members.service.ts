import {
    BadRequestException,
    ForbiddenException,
    Injectable,
    NotFoundException,
} from '@nestjs/common';
import { WorkspaceRole, type HomeView } from 'generated/prisma/client';
import {
    ADMIN_LIMIT,
    HOME_VIEW_NOT_ALLOWED,
    MEMBER_NOT_FOUND,
    OWNER_BY_TRANSFER,
    ROLE_HOME_VIEWS,
} from '@common/enums/workspace';
import { MembershipRepo } from '@common/repos/membership.repo';
import type { AuthUser } from '@common/security';
import { AUDIT_ACTIONS, AUDIT_TARGETS } from '@core/audit/audit-actions';
import { actorOf, AuditService } from '@core/audit/audit.service';
import { toMember } from './mappers';
import { can, type WorkspaceAction } from './permissions';
import type { WorkspaceScope } from './workspace.types';

@Injectable()
export class MembersService {
    constructor(
        private readonly memberships: MembershipRepo,
        private readonly audit: AuditService,
    ) {}

    async list({ workspace }: WorkspaceScope) {
        return (await this.memberships.list(workspace.id)).map(toMember);
    }

    async get({ workspace }: WorkspaceScope, userId: string) {
        return toMember(await this.target(workspace.id, userId));
    }

    async changeRole(
        scope: WorkspaceScope,
        caller: AuthUser,
        userId: string,
        role: WorkspaceRole,
    ) {
        const target = await this.target(scope.workspace.id, userId);
        this.assertMayChange(scope, 'member.role', target.role, role);
        if (target.role === role) return toMember(target);

        const updated = await this.memberships.setRole(
            scope.workspace.id,
            userId,
            role,
            this.audit.draft({
                action: AUDIT_ACTIONS.memberRoleChanged,
                actor: actorOf(caller),
                target: { type: AUDIT_TARGETS.membership, id: target.id },
                workspaceId: scope.workspace.id,
                before: { userId, role: target.role },
                after: { userId, role },
            }),
        );
        return toMember(updated);
    }

    async remove(scope: WorkspaceScope, caller: AuthUser, userId: string) {
        const target = await this.target(scope.workspace.id, userId);
        this.assertMayChange(scope, 'member.remove', target.role);
        await this.memberships.remove(
            scope.workspace.id,
            userId,
            this.audit.draft({
                action: AUDIT_ACTIONS.memberRemoved,
                actor: actorOf(caller),
                target: { type: AUDIT_TARGETS.membership, id: target.id },
                workspaceId: scope.workspace.id,
                before: { userId, role: target.role },
            }),
        );
    }

    async setHomeView(
        { workspace, membership }: WorkspaceScope,
        homeView: HomeView | null,
    ) {
        if (homeView && !ROLE_HOME_VIEWS[membership.role].includes(homeView)) {
            throw new BadRequestException(HOME_VIEW_NOT_ALLOWED);
        }
        return toMember(
            await this.memberships.setHomeView(
                workspace.id,
                membership.userId,
                homeView,
            ),
        );
    }

    private async target(workspaceId: string, userId: string) {
        const target = await this.memberships.find(workspaceId, userId);
        if (!target) throw new NotFoundException(MEMBER_NOT_FOUND);
        return target;
    }

    private assertMayChange(
        { membership }: WorkspaceScope,
        action: WorkspaceAction,
        targetRole: WorkspaceRole,
        requestedRole?: WorkspaceRole,
    ) {
        if (targetRole === WorkspaceRole.OWNER) {
            throw new ForbiddenException(OWNER_BY_TRANSFER);
        }
        if (!can(membership.role, action, { targetRole, requestedRole })) {
            throw new ForbiddenException(ADMIN_LIMIT);
        }
    }
}
