import { Injectable, Logger } from '@nestjs/common';
import { SyncKind } from 'generated/prisma/enums';
import {
    ConnectionRepo,
    type RunEnqueuer,
} from '@common/repos/connection.repo';
import { catchUpRun } from './sync-runs';
import { AUDIT_ACTIONS, AUDIT_TARGETS } from '@core/audit/audit-actions';
import { AuditService, SYSTEM_ACTOR } from '@core/audit/audit.service';
import { ConnectorRegistry } from './connector.registry';

/** The cron handlers: open hourly catch-up runs and purge expired disconnections. */
@Injectable()
export class SyncScheduler {
    private readonly logger = new Logger(SyncScheduler.name);

    constructor(
        private readonly connections: ConnectionRepo,
        private readonly registry: ConnectorRegistry,
        private readonly audit: AuditService,
    ) {}

    async scheduleDue(enqueue: RunEnqueuer): Promise<number> {
        const providers = this.registry
            .all()
            .filter((c) => c.spend !== undefined)
            .map((c) => c.provider);
        const due = await this.connections.dueForSync(providers);
        let opened = 0;
        for (const connection of due) {
            const { created } = await this.connections.openRun(
                connection.workspaceId,
                connection.id,
                catchUpRun(connection, SyncKind.SCHEDULED, null),
                undefined,
                enqueue,
            );
            if (created) opened += 1;
        }
        return opened;
    }

    async purge(now = new Date()): Promise<number> {
        const purged = await this.connections.purgeExpired(now, (c) =>
            this.audit.draft({
                action: AUDIT_ACTIONS.connectionPurged,
                actor: SYSTEM_ACTOR,
                target: { type: AUDIT_TARGETS.connection, id: c.id },
                workspaceId: c.workspaceId,
                before: {
                    name: c.name,
                    provider: c.provider,
                    disconnectedAt: c.disconnectedAt?.toISOString() ?? null,
                    purgeAfter: c.purgeAfter?.toISOString() ?? null,
                },
            }),
        );
        if (purged)
            this.logger.log(`Purged ${purged} disconnected connections`);
        return purged;
    }
}
