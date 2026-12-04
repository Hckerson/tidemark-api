import {
    ConflictException,
    Injectable,
    NotFoundException,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import type { Workspace } from 'generated/prisma/client';
import { ConnectionStatus } from 'generated/prisma/enums';
import {
    DAY_MS,
    SLUG_MAX_LENGTH,
    SLUG_REDIRECT_DAYS,
    SLUG_SUFFIX_LENGTH,
    SLUG_TAKEN,
    WORKSPACE_NOT_FOUND,
    WORKSPACE_RECOVERY_DAYS,
} from '@common/enums/workspace';
import { ConnectionRepo } from '@common/repos/connection.repo';
import { MembershipRepo } from '@common/repos/membership.repo';
import { WorkspaceRepo } from '@common/repos/workspace.repo';
import type { AuthUser } from '@common/security';
import { AUDIT_ACTIONS, AUDIT_TARGETS } from '@core/audit/audit-actions';
import { actorOf, AuditService } from '@core/audit/audit.service';
import type { CreateWorkspaceDto, UpdateWorkspaceDto } from './dto';
import { isWorkspaceSlug } from './dto/validators';
import { toMyWorkspace, toWorkspace } from './mappers';
import type { ResolvedWorkspace, WorkspaceScope } from './workspace.types';

const SLUG_ATTEMPTS = 5;

const slugify = (name: string) =>
    name
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, SLUG_MAX_LENGTH - SLUG_SUFFIX_LENGTH - 1);

const suffix = () =>
    randomBytes(SLUG_SUFFIX_LENGTH)
        .toString('base64url')
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '0')
        .slice(0, SLUG_SUFFIX_LENGTH);

@Injectable()
export class WorkspacesService {
    constructor(
        private readonly workspaces: WorkspaceRepo,
        private readonly memberships: MembershipRepo,
        private readonly audit: AuditService,
        private readonly connections: ConnectionRepo,
    ) {}

    async create(caller: AuthUser, dto: CreateWorkspaceDto) {
        const slug = await this.freeSlug(dto.name, dto.slug);
        const workspace = await this.workspaces.create(
            {
                name: dto.name,
                slug,
                currency: dto.currency ?? 'GBP',
                timezone: dto.timezone ?? 'Europe/London',
                ownerId: caller.id,
            },
            this.audit.draft({
                action: AUDIT_ACTIONS.workspaceCreated,
                actor: actorOf(caller),
                target: { type: AUDIT_TARGETS.workspace, id: '' },
                after: { name: dto.name, slug },
            }),
        );
        const membership = await this.memberships.find(workspace.id, caller.id);
        if (!membership) throw new NotFoundException(WORKSPACE_NOT_FOUND);
        return toMyWorkspace(workspace, membership);
    }

    async listMine(userId: string) {
        const rows = await this.workspaces.listForUser(userId);
        return rows.map((row) => toMyWorkspace(row.workspace, row));
    }

    async resolve(slug: string, userId: string): Promise<ResolvedWorkspace> {
        const workspace = await this.workspaces.findLive(slug);
        if (!workspace) {
            const moved = await this.workspaces.findByAlias(slug, new Date());
            const member = moved
                ? await this.memberships.find(moved.id, userId)
                : null;
            if (moved && member) return { movedTo: moved.slug };
            throw new NotFoundException(WORKSPACE_NOT_FOUND);
        }

        const membership = await this.memberships.find(workspace.id, userId);
        if (!membership) throw new NotFoundException(WORKSPACE_NOT_FOUND);
        return { workspace, membership };
    }

    async openForStaff(slug: string, caller: AuthUser, reason: string) {
        const workspace = await this.workspaces.findLive(slug);
        if (!workspace) throw new NotFoundException(WORKSPACE_NOT_FOUND);
        await this.audit.record({
            action: AUDIT_ACTIONS.workspaceStaffAccess,
            actor: actorOf(caller),
            target: { type: AUDIT_TARGETS.workspace, id: workspace.id },
            workspaceId: workspace.id,
            reason,
        });
        return toWorkspace(workspace);
    }

    async update(
        { workspace, membership }: WorkspaceScope,
        caller: AuthUser,
        { slug, ...settings }: UpdateWorkspaceDto,
    ) {
        let current = workspace;
        const changed = Object.entries(settings).filter(
            ([key, value]) =>
                value !== undefined &&
                value !== current[key as keyof Workspace],
        );

        if (changed.length) {
            const after = Object.fromEntries(changed);
            const before = Object.fromEntries(
                changed.map(([key]) => [key, current[key as keyof Workspace]]),
            );
            current = await this.workspaces.update(current.id, after);
            await this.audit.record({
                action: AUDIT_ACTIONS.workspaceSettingsChanged,
                actor: actorOf(caller),
                target: { type: AUDIT_TARGETS.workspace, id: current.id },
                workspaceId: current.id,
                before,
                after,
            });
        }

        if (slug && slug !== current.slug) {
            await this.assertSlugFree(slug, current.id);
            current = await this.workspaces.rename(
                current,
                slug,
                new Date(Date.now() + SLUG_REDIRECT_DAYS * DAY_MS),
                this.audit.draft({
                    action: AUDIT_ACTIONS.workspaceRenamed,
                    actor: actorOf(caller),
                    target: { type: AUDIT_TARGETS.workspace, id: current.id },
                    workspaceId: current.id,
                    before: { slug: current.slug },
                    after: { slug },
                }),
            );
        }

        return toMyWorkspace(current, membership);
    }

    async remove({ workspace }: WorkspaceScope, caller: AuthUser) {
        await this.workspaces.softDelete(
            workspace.id,
            new Date(),
            this.audit.draft({
                action: AUDIT_ACTIONS.workspaceDeleted,
                actor: actorOf(caller),
                target: { type: AUDIT_TARGETS.workspace, id: workspace.id },
                workspaceId: workspace.id,
                before: { name: workspace.name, slug: workspace.slug },
            }),
        );
    }

    async restorable(caller: AuthUser) {
        return (
            await this.workspaces.restorable(caller.id, this.recoverySince())
        ).map((workspace) => ({
            ...toWorkspace(workspace),
            deletedAt: (workspace.deletedAt as Date).toISOString(),
            restorableUntil: new Date(
                (workspace.deletedAt as Date).getTime() +
                    WORKSPACE_RECOVERY_DAYS * DAY_MS,
            ).toISOString(),
        }));
    }

    async restore(slug: string, caller: AuthUser) {
        const restored = await this.workspaces.restore(
            slug,
            caller.id,
            this.recoverySince(),
            (workspace) =>
                this.audit.draft({
                    action: AUDIT_ACTIONS.workspaceRestored,
                    actor: actorOf(caller),
                    target: { type: AUDIT_TARGETS.workspace, id: workspace.id },
                    workspaceId: workspace.id,
                    before: {
                        deletedAt: workspace.deletedAt?.toISOString() ?? null,
                    },
                }),
        );
        if (!restored) throw new NotFoundException(WORKSPACE_NOT_FOUND);
        const membership = await this.memberships.find(restored.id, caller.id);
        if (!membership) throw new NotFoundException(WORKSPACE_NOT_FOUND);
        return toMyWorkspace(restored, membership);
    }

    private recoverySince() {
        return new Date(Date.now() - WORKSPACE_RECOVERY_DAYS * DAY_MS);
    }

    async detail({ workspace, membership }: WorkspaceScope) {
        const days = (await this.connections.list(workspace.id))
            .filter((c) => c.status !== ConnectionStatus.DISCONNECTED)
            .flatMap((c) => (c.dataFrom ? [c.dataFrom] : []))
            .sort();
        return {
            ...toMyWorkspace(workspace, membership),
            dataFrom: days[0] ?? null,
        };
    }

    /** PG11: a slug is available when it passes the create rules and no workspace or live alias holds it. */
    async slugAvailability(slug: string) {
        const now = new Date();
        const available =
            isWorkspaceSlug(slug) &&
            !(await this.workspaces.slugHolder(slug, now));
        return {
            available,
            suggestion: available ? null : await this.suggest(slug, now),
        };
    }

    private async freeSlug(name: string, requested?: string) {
        if (requested) {
            await this.assertSlugFree(requested);
            return requested;
        }

        const free = await this.suggest(name, new Date());
        if (!free) throw new ConflictException(SLUG_TAKEN);
        return free;
    }

    private async suggest(name: string, now: Date): Promise<string | null> {
        const base = slugify(name);
        for (let attempt = 0; attempt < SLUG_ATTEMPTS; attempt += 1) {
            const candidate =
                attempt === 0 && isWorkspaceSlug(base)
                    ? base
                    : [base, suffix()].filter(Boolean).join('-');
            if (!(await this.workspaces.slugHolder(candidate, now))) {
                return candidate;
            }
        }
        return null;
    }

    private async assertSlugFree(slug: string, ownId?: string) {
        const holder = await this.workspaces.slugHolder(slug, new Date());
        if (holder && holder !== ownId) throw new ConflictException(SLUG_TAKEN);
    }
}
