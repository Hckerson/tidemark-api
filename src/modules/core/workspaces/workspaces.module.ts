import { Module } from '@nestjs/common';
import { AdminWorkspacesController } from './admin-workspaces.controller';
import { AuditEventsController } from './audit-events.controller';
import {
    InvitationLinksController,
    InvitationsController,
} from './invitations.controller';
import { InvitationsService } from './invitations.service';
import { MembersController } from './members.controller';
import { MembersService } from './members.service';
import { OwnershipController } from './ownership.controller';
import { OwnershipService } from './ownership.service';
import { WorkspaceGuard } from './workspace.guard';
import {
    WorkspaceController,
    WorkspacesController,
} from './workspaces.controller';
import { WorkspacesService } from './workspaces.service';

@Module({
    controllers: [
        WorkspacesController,
        WorkspaceController,
        MembersController,
        InvitationsController,
        InvitationLinksController,
        OwnershipController,
        AuditEventsController,
        AdminWorkspacesController,
    ],
    providers: [
        WorkspacesService,
        MembersService,
        InvitationsService,
        OwnershipService,
        WorkspaceGuard,
    ],
    exports: [WorkspacesService, WorkspaceGuard],
})
export class WorkspacesModule {}
