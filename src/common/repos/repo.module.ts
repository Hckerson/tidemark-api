import { UserRepo } from './user.repo';
import { AuditRepo } from './audit.repo';
import { WorkspaceRepo } from './workspace.repo';
import { MembershipRepo } from './membership.repo';
import { InvitationRepo } from './invitation.repo';
import { OwnershipRepo } from './ownership.repo';
import { ConnectionRepo } from './connection.repo';
import { SpendRepo } from './spend.repo';
import { SaleRepo } from './sale.repo';
import { FxRepo } from './fx.repo';
import { Global, Module } from '@nestjs/common';

const repos = [
    UserRepo,
    AuditRepo,
    WorkspaceRepo,
    MembershipRepo,
    InvitationRepo,
    OwnershipRepo,
    ConnectionRepo,
    SpendRepo,
    SaleRepo,
    FxRepo,
];

@Global()
@Module({
    providers: repos,
    exports: repos,
})
export class RepoModule {}
