import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
    PostgreSqlContainer,
    type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import { AuditActorKind, WorkspaceRole } from 'generated/prisma/enums';
import { PrismaService } from '@common/database/prisma.service';
import { InvitationRepo } from '@common/repos/invitation.repo';
import { WorkspaceRepo } from '@common/repos/workspace.repo';
import { DAY_MS } from '@common/enums/workspace';
import { bootTestApp, type TestAppContext } from '../apitest';

const audit = {
    actorId: null,
    actorKind: AuditActorKind.ANONYMOUS,
    action: 'test.event',
    targetType: 'test',
    targetId: 'test',
};

describe('Workspace constraints against Postgres (integration)', () => {
    let pg: StartedPostgreSqlContainer;
    let ctx: TestAppContext;
    let prisma: PrismaService;

    const user = (email = `${randomUUID().slice(0, 8)}@example.com`) =>
        prisma.user.create({
            data: { fullName: 'Test', email, passwordHash: 'x' },
        });

    beforeAll(async () => {
        pg = await new PostgreSqlContainer('postgres:17-alpine').start();
        const databaseUrl = pg.getConnectionUri();
        execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
            env: { ...process.env, DATABASE_URL: databaseUrl },
            stdio: 'pipe',
            shell: process.platform === 'win32',
        });
        ctx = await bootTestApp({ env: { DATABASE_URL: databaseUrl } });
        prisma = ctx.app.get(PrismaService);
    });

    afterAll(async () => {
        await ctx?.close();
        await pg?.stop();
    });

    const workspace = async () => {
        const owner = await user();
        const created = await ctx.app.get(WorkspaceRepo).create(
            {
                name: 'Acme',
                slug: `acme-${randomUUID().slice(0, 6)}`,
                currency: 'GBP',
                timezone: 'Europe/London',
                ownerId: owner.id,
            },
            audit,
        );
        return { created, owner };
    };

    it('refuses a second Owner at the database', async () => {
        const { created } = await workspace();
        const other = await user();

        await expect(
            prisma.membership.create({
                data: {
                    workspaceId: created.id,
                    userId: other.id,
                    role: WorkspaceRole.OWNER,
                },
            }),
        ).rejects.toThrow();
    });

    it('lets exactly one of two concurrent accepts through', async () => {
        const { created, owner } = await workspace();
        const invitee = await user();
        const invitation = await ctx.app.get(InvitationRepo).send(
            created.id,
            {
                email: invitee.email,
                role: WorkspaceRole.EDITOR,
                tokenHash: randomUUID(),
                invitedById: owner.id,
                expiresAt: new Date(Date.now() + DAY_MS),
            },
            audit,
        );

        const repo = ctx.app.get(InvitationRepo);
        const results = await Promise.allSettled([
            repo.accept(invitation, invitee.id, new Date(), audit),
            repo.accept(invitation, invitee.id, new Date(), audit),
        ]);
        const memberships = await prisma.membership.count({
            where: { workspaceId: created.id, userId: invitee.id },
        });

        expect(memberships).toBe(1);
        expect(
            results.filter((r) => r.status === 'fulfilled' && r.value).length,
        ).toBe(1);
    });

    it('stops redirecting a renamed slug once its alias expires', async () => {
        const { created } = await workspace();
        const repo = ctx.app.get(WorkspaceRepo);
        const old = created.slug;
        await repo.rename(
            created,
            `${old}-new`,
            new Date(Date.now() + DAY_MS),
            {
                ...audit,
                workspaceId: created.id,
            },
        );

        expect(await repo.findByAlias(old, new Date())).toMatchObject({
            id: created.id,
        });
        expect(
            await repo.findByAlias(old, new Date(Date.now() + 2 * DAY_MS)),
        ).toBeNull();
    });

    it('keeps the audit trail append-only', async () => {
        const event = await prisma.auditEvent.create({ data: audit });

        await expect(
            prisma.auditEvent.update({
                where: { id: event.id },
                data: { action: 'tampered' },
            }),
        ).rejects.toThrow();
        await expect(
            prisma.auditEvent.delete({ where: { id: event.id } }),
        ).rejects.toThrow();
    });
});
