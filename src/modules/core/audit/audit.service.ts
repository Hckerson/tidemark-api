import { Injectable } from '@nestjs/common';
import {
    AuditActorKind,
    Prisma,
    UserRole,
    type AuditEvent,
} from 'generated/prisma/client';
import { AuditRepo, type AuditDraft } from '@common/repos/audit.repo';
import type { AuditQueryDto } from './dto/audit-query.dto';
import type { AuthUser } from '@common/security';
import {
    ACTOR_LABELS,
    type AuditAction,
    type AuditTarget,
} from './audit-actions';

export interface AuditActor {
    id: string | null;
    kind: AuditActorKind;
}

export interface AuditEntry {
    action: AuditAction;
    actor: AuditActor;
    target: { type: AuditTarget; id: string };
    workspaceId?: string;
    before?: Prisma.InputJsonValue;
    after?: Prisma.InputJsonValue;
    reason?: string;
}

const KIND_BY_ROLE: Record<UserRole, AuditActorKind> = {
    USER: AuditActorKind.USER,
    SUPPORT: AuditActorKind.SUPPORT,
    ADMIN: AuditActorKind.PLATFORM_ADMIN,
};

export const actorOf = (user: Pick<AuthUser, 'id' | 'role'>): AuditActor => ({
    id: user.id,
    kind: KIND_BY_ROLE[user.role],
});

export const ANONYMOUS_ACTOR: AuditActor = {
    id: null,
    kind: AuditActorKind.ANONYMOUS,
};

/** A scheduled job changing tenant data. */
export const SYSTEM_ACTOR: AuditActor = {
    id: null,
    kind: AuditActorKind.SYSTEM,
};

@Injectable()
export class AuditService {
    constructor(private readonly audit: AuditRepo) {}

    draft({
        action,
        actor,
        target,
        workspaceId,
        before,
        after,
        reason,
    }: AuditEntry): AuditDraft {
        return {
            action,
            actorId: actor.id,
            actorKind: actor.kind,
            targetType: target.type,
            targetId: target.id,
            workspaceId,
            before,
            after,
            reason,
        };
    }

    async record(entry: AuditEntry): Promise<void> {
        await this.audit.append(this.draft(entry));
    }

    async list(workspaceId: string, page: AuditQueryDto) {
        const events = await this.audit.listForWorkspace(workspaceId, page);
        const names = await this.audit.actorNames(
            events.flatMap((e) => (e.actorId ? [e.actorId] : [])),
        );
        return events.map((event) => ({
            ...event,
            actorLabel: this.labelOf(event, names),
        }));
    }

    private labelOf(event: AuditEvent, names: Map<string, string>): string {
        if (event.actorKind === AuditActorKind.USER) {
            return names.get(event.actorId ?? '') ?? ACTOR_LABELS.FORMER_USER;
        }
        return ACTOR_LABELS[event.actorKind];
    }
}
