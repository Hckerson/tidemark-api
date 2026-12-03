import {
    BadRequestException,
    ConflictException,
    Injectable,
    NotFoundException,
} from '@nestjs/common';
import {
    NO_OPEN_TRANSFER,
    TRANSFER_ALREADY_OPEN,
    TRANSFER_TARGET_NOT_MEMBER,
} from '@common/enums/workspace';
import { MembershipRepo } from '@common/repos/membership.repo';
import { OwnershipRepo } from '@common/repos/ownership.repo';
import type { AuthUser } from '@common/security';
import { AUDIT_ACTIONS, AUDIT_TARGETS } from '@core/audit/audit-actions';
import {
    actorOf,
    AuditService,
    type AuditEntry,
} from '@core/audit/audit.service';
import { toTransfer } from './mappers';
import type { WorkspaceScope } from './workspace.types';

@Injectable()
export class OwnershipService {
    constructor(
        private readonly transfers: OwnershipRepo,
        private readonly memberships: MembershipRepo,
        private readonly audit: AuditService,
    ) {}

    async current({ workspace }: WorkspaceScope) {
        return toTransfer(await this.openTransfer(workspace.id));
    }

    async open(
        { workspace }: WorkspaceScope,
        caller: AuthUser,
        toUserId: string,
    ) {
        if (await this.transfers.findOpen(workspace.id)) {
            throw new ConflictException(TRANSFER_ALREADY_OPEN);
        }
        const receiver =
            toUserId !== caller.id &&
            (await this.memberships.find(workspace.id, toUserId));
        if (!receiver)
            throw new BadRequestException(TRANSFER_TARGET_NOT_MEMBER);

        const transfer = await this.transfers.open(
            workspace.id,
            caller.id,
            toUserId,
            this.draft(
                caller,
                workspace.id,
                AUDIT_ACTIONS.ownershipTransferOpened,
                '',
                {
                    fromUserId: caller.id,
                    toUserId,
                },
            ),
        );
        return toTransfer(transfer);
    }

    async accept({ workspace }: WorkspaceScope, caller: AuthUser) {
        const transfer = await this.openTransfer(workspace.id);
        if (transfer.toUserId !== caller.id) {
            throw new NotFoundException(NO_OPEN_TRANSFER);
        }
        const done = await this.transfers.complete(
            transfer,
            new Date(),
            this.draft(
                caller,
                workspace.id,
                AUDIT_ACTIONS.ownershipTransferred,
                transfer.id,
                {
                    fromUserId: transfer.fromUserId,
                    toUserId: transfer.toUserId,
                },
            ),
        );
        if (!done) throw new NotFoundException(NO_OPEN_TRANSFER);
    }

    async cancel({ workspace }: WorkspaceScope, caller: AuthUser) {
        const transfer = await this.openTransfer(workspace.id);
        const cancelled = await this.transfers.cancel(
            workspace.id,
            transfer.id,
            new Date(),
            this.draft(
                caller,
                workspace.id,
                AUDIT_ACTIONS.ownershipTransferCancelled,
                transfer.id,
            ),
        );
        if (!cancelled) throw new NotFoundException(NO_OPEN_TRANSFER);
    }

    private async openTransfer(workspaceId: string) {
        const transfer = await this.transfers.findOpen(workspaceId);
        if (!transfer) throw new NotFoundException(NO_OPEN_TRANSFER);
        return transfer;
    }

    private draft(
        caller: AuthUser,
        workspaceId: string,
        action: AuditEntry['action'],
        transferId: string,
        after?: AuditEntry['after'],
    ) {
        return this.audit.draft({
            action,
            actor: actorOf(caller),
            target: { type: AUDIT_TARGETS.ownershipTransfer, id: transferId },
            workspaceId,
            after,
        });
    }
}
