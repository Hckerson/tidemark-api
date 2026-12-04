import { Inject, Injectable } from '@nestjs/common';
import { WorkspaceRepo } from '@common/repos/workspace.repo';
import type { AuthUser } from '@common/security';
import { AUDIT_ACTIONS, AUDIT_TARGETS } from '@core/audit/audit-actions';
import { actorOf, AuditService } from '@core/audit/audit.service';
import type { WorkspaceScope } from '@core/workspaces/workspace.types';
import { ATTRIBUTION_QUEUE, type AttributionQueue } from './attribution.queue';

@Injectable()
export class AttributionSettingsService {
    constructor(
        private readonly workspaces: WorkspaceRepo,
        private readonly audit: AuditService,
        @Inject(ATTRIBUTION_QUEUE) private readonly queue: AttributionQueue,
    ) {}

    async setLookback(
        { workspace }: WorkspaceScope,
        caller: AuthUser,
        lookbackDays: number,
    ) {
        if (lookbackDays !== workspace.lookbackDays) {
            await this.workspaces.update(workspace.id, { lookbackDays });
            await this.audit.record({
                action: AUDIT_ACTIONS.workspaceSettingsChanged,
                actor: actorOf(caller),
                target: { type: AUDIT_TARGETS.workspace, id: workspace.id },
                workspaceId: workspace.id,
                before: { lookbackDays: workspace.lookbackDays },
                after: { lookbackDays },
            });
            await this.queue.enqueue([
                { name: 'attribution.workspace', workspaceId: workspace.id },
            ]);
        }
        return { lookbackDays };
    }
}
