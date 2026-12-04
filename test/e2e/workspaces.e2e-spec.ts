import { HttpStatus } from '@nestjs/common';
import request from 'supertest';
import { UserRole } from 'generated/prisma/enums';
import { PasswordUtil } from '@lib/password';
import {
    ADMIN_LIMIT,
    invitationInvalid,
    INVITE_EMAIL_MISMATCH,
    INVITE_PATH,
    WORKSPACE_NOT_FOUND,
} from '@common/enums/workspace';
import { bootTestApp, type TestAppContext } from '../apitest';

const SECRET = 'correct-horse-battery';

interface Envelope<T> {
    data: T;
    message: string;
    errors?: Record<string, string[]>;
}

interface Mine {
    workspace: { id: string; slug: string; name: string };
    role: string;
    homeView: string;
}

interface AuditRow {
    action: string;
}

const bodyOf = <T>(response: request.Response) => response.body as Envelope<T>;

type Person = 'owner' | 'admin' | 'editor' | 'viewer' | 'outsider' | 'staff';

describe('Workspaces, members and invitations (e2e)', () => {
    let ctx: TestAppContext;
    const tokens = {} as Record<Person, string>;
    const ids = {} as Record<Person, string>;

    const as = (person: Person) => ({
        get: (path: string) =>
            request(ctx.httpServer)
                .get(`/api${path}`)
                .set('Authorization', `Bearer ${tokens[person]}`),
        post: (path: string, body: object = {}) =>
            request(ctx.httpServer)
                .post(`/api${path}`)
                .set('Authorization', `Bearer ${tokens[person]}`)
                .send(body),
        patch: (path: string, body: object) =>
            request(ctx.httpServer)
                .patch(`/api${path}`)
                .set('Authorization', `Bearer ${tokens[person]}`)
                .send(body),
        delete: (path: string) =>
            request(ctx.httpServer)
                .delete(`/api${path}`)
                .set('Authorization', `Bearer ${tokens[person]}`),
    });

    const invite = async (person: Person, role: string) => {
        const email = `${person}@example.com`;
        await as('owner')
            .post('/workspaces/acme-ltd/invitations', { email, role })
            .expect(HttpStatus.CREATED);
        return ctx.mail.linkTo(email, INVITE_PATH);
    };

    beforeAll(async () => {
        ctx = await bootTestApp({ inMemory: true });
        const passwordHash = await PasswordUtil.hash(SECRET);
        const people: Person[] = [
            'owner',
            'admin',
            'editor',
            'viewer',
            'outsider',
            'staff',
        ];
        for (const person of people) {
            const email = `${person}@example.com`;
            const user = ctx.userRepo?.seed({
                fullName: person,
                email,
                passwordHash,
                role: person === 'staff' ? UserRole.ADMIN : UserRole.USER,
            });
            ids[person] = user?.id ?? '';
            const login = await request(ctx.httpServer)
                .post('/api/auth/login')
                .send({ email, password: SECRET })
                .expect(HttpStatus.OK);
            tokens[person] = bodyOf<{ accessToken: string }>(
                login,
            ).data.accessToken;
        }
    });

    afterAll(async () => {
        await ctx?.close();
    });

    it('creates a workspace with the caller as Owner and lists it', async () => {
        const created = await as('owner')
            .post('/workspaces', { name: 'Acme Ltd' })
            .expect(HttpStatus.CREATED);
        expect(bodyOf<Mine>(created).data).toMatchObject({
            workspace: { slug: 'acme-ltd', name: 'Acme Ltd' },
            role: 'OWNER',
            homeView: 'GROWTH_LEAD',
        });

        const mine = await as('owner').get('/workspaces').expect(HttpStatus.OK);
        expect(bodyOf<Mine[]>(mine).data.map((m) => m.workspace.slug)).toEqual([
            'acme-ltd',
        ]);
    });

    it('refuses a reserved slug', async () => {
        const refused = await as('owner')
            .post('/workspaces', { name: 'Settings', slug: 'settings' })
            .expect(HttpStatus.UNPROCESSABLE_ENTITY);
        expect(bodyOf<unknown>(refused).errors).toHaveProperty('slug');
    });

    it('invites by email, refuses the wrong account and accepts once', async () => {
        const adminLink = await invite('admin', 'ADMIN');
        const editorLink = await invite('editor', 'EDITOR');
        const viewerLink = await invite('viewer', 'VIEWER');

        const preview = await request(ctx.httpServer)
            .get(`/api/invitations/${editorLink}`)
            .expect(HttpStatus.OK);
        expect(
            bodyOf<{ role: string; inviterName: string }>(preview).data,
        ).toMatchObject({ role: 'EDITOR', inviterName: 'owner' });

        const wrong = await as('viewer')
            .post(`/invitations/${editorLink}/accept`)
            .expect(HttpStatus.FORBIDDEN);
        expect(bodyOf<unknown>(wrong).message).toBe(INVITE_EMAIL_MISMATCH);

        await as('admin')
            .post(`/invitations/${adminLink}/accept`)
            .expect(HttpStatus.OK);
        await as('editor')
            .post(`/invitations/${editorLink}/accept`)
            .expect(HttpStatus.OK);
        await as('viewer')
            .post(`/invitations/${viewerLink}/accept`)
            .expect(HttpStatus.OK);

        const reused = await as('viewer')
            .post(`/invitations/${viewerLink}/accept`)
            .expect(HttpStatus.GONE);
        expect(bodyOf<unknown>(reused).message).toBe(
            invitationInvalid('owner'),
        );

        const members = await as('viewer')
            .get('/workspaces/acme-ltd/members')
            .expect(HttpStatus.OK);
        expect(bodyOf<unknown[]>(members).data).toHaveLength(4);
    });

    it('never lets one user read another workspace, and never says which exist', async () => {
        await as('outsider')
            .post('/workspaces', { name: 'Globex', slug: 'globex' })
            .expect(HttpStatus.CREATED);

        const foreign = await as('owner')
            .get('/workspaces/globex')
            .expect(HttpStatus.NOT_FOUND);
        const reverse = await as('outsider')
            .get('/workspaces/acme-ltd/members')
            .expect(HttpStatus.NOT_FOUND);
        const unknown = await as('owner')
            .get('/workspaces/no-such-place')
            .expect(HttpStatus.NOT_FOUND);

        for (const response of [foreign, reverse, unknown]) {
            expect(bodyOf<unknown>(response).message).toBe(WORKSPACE_NOT_FOUND);
        }
        const mine = await as('outsider').get('/workspaces');
        expect(bodyOf<Mine[]>(mine).data.map((m) => m.workspace.slug)).toEqual([
            'globex',
        ]);
    });

    it('refuses a Viewer the settings and names who can', async () => {
        const refused = await as('viewer')
            .patch('/workspaces/acme-ltd', { name: 'Hijacked' })
            .expect(HttpStatus.FORBIDDEN);
        expect(bodyOf<unknown>(refused).message).toBe(
            'Only a workspace Owner or Admin can do this',
        );
    });

    it('holds an Admin to Editors and Viewers', async () => {
        const promote = await as('admin')
            .patch(`/workspaces/acme-ltd/members/${ids.editor}`, {
                role: 'ADMIN',
            })
            .expect(HttpStatus.FORBIDDEN);
        expect(bodyOf<unknown>(promote).message).toBe(ADMIN_LIMIT);

        await as('admin')
            .post('/workspaces/acme-ltd/invitations', {
                email: 'new-admin@example.com',
                role: 'ADMIN',
            })
            .expect(HttpStatus.FORBIDDEN);

        await as('admin')
            .patch(`/workspaces/acme-ltd/members/${ids.editor}`, {
                role: 'VIEWER',
            })
            .expect(HttpStatus.OK);
        await as('owner')
            .patch(`/workspaces/acme-ltd/members/${ids.editor}`, {
                role: 'EDITOR',
            })
            .expect(HttpStatus.OK);
    });

    it('lets a member choose a home view their role allows', async () => {
        const chosen = await as('viewer')
            .patch('/workspaces/acme-ltd/members/me', { homeView: 'EXECUTIVE' })
            .expect(HttpStatus.OK);
        expect(bodyOf<{ homeView: string }>(chosen).data.homeView).toBe(
            'EXECUTIVE',
        );

        await as('viewer')
            .patch('/workspaces/acme-ltd/members/me', { homeView: 'MARKETER' })
            .expect(HttpStatus.BAD_REQUEST);
    });

    it('renames, redirecting members from the old slug only', async () => {
        await as('owner')
            .patch('/workspaces/acme-ltd', { slug: 'acme' })
            .expect(HttpStatus.OK);

        const moved = await as('viewer')
            .get('/workspaces/acme-ltd/members')
            .expect(HttpStatus.PERMANENT_REDIRECT);
        expect(moved.headers.location).toBe('/api/workspaces/acme/members');

        await as('outsider')
            .get('/workspaces/acme-ltd')
            .expect(HttpStatus.NOT_FOUND);
        await as('outsider')
            .post('/workspaces', { name: 'Squatter', slug: 'acme-ltd' })
            .expect(HttpStatus.CONFLICT);
    });

    it('answers slug availability for signed-in users, counting live aliases', async () => {
        const check = async (slug: string) =>
            bodyOf<{ available: boolean; suggestion: string | null }>(
                await as('outsider')
                    .get(
                        `/workspaces/slug-availability?slug=${encodeURIComponent(slug)}`,
                    )
                    .expect(HttpStatus.OK),
            ).data;
        expect(await check('initech')).toEqual({
            available: true,
            suggestion: null,
        });
        for (const taken of [
            'globex',
            'acme',
            'acme-ltd',
            'settings',
            'slug-availability',
            'ab',
            'Bad Slug',
        ]) {
            const answer = await check(taken);
            expect(answer.available).toBe(false);
            expect(answer.suggestion).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
            expect(answer.suggestion).not.toBe(taken);
        }
        expect((await check('Bad Slug')).suggestion).toBe('bad-slug');
        await request(ctx.httpServer)
            .get('/api/workspaces/slug-availability?slug=acme')
            .expect(HttpStatus.UNAUTHORIZED);
    });

    it('moves ownership only when the receiver accepts', async () => {
        await as('admin')
            .post('/workspaces/acme/ownership-transfer', {
                toUserId: ids.admin,
            })
            .expect(HttpStatus.FORBIDDEN);
        await as('owner')
            .post('/workspaces/acme/ownership-transfer', {
                toUserId: ids.admin,
            })
            .expect(HttpStatus.CREATED);
        await as('editor')
            .post('/workspaces/acme/ownership-transfer/accept')
            .expect(HttpStatus.NOT_FOUND);
        await as('admin')
            .post('/workspaces/acme/ownership-transfer/accept')
            .expect(HttpStatus.NO_CONTENT);

        const former = await as('owner').get('/workspaces/acme');
        const current = await as('admin').get('/workspaces/acme');
        expect(bodyOf<Mine>(former).data.role).toBe('ADMIN');
        expect(bodyOf<Mine>(current).data.role).toBe('OWNER');
    });

    it('keeps an audit trail that only Owners and Admins can read', async () => {
        await as('viewer')
            .get('/workspaces/acme/audit-events')
            .expect(HttpStatus.FORBIDDEN);

        const trail = await as('admin')
            .get('/workspaces/acme/audit-events')
            .expect(HttpStatus.OK);
        const actions = bodyOf<AuditRow[]>(trail).data.map((row) => row.action);
        expect(actions).toEqual(
            expect.arrayContaining([
                'workspace.created',
                'invitation.sent',
                'invitation.accepted',
                'member.role_changed',
                'workspace.renamed',
                'ownership.transfer_opened',
                'ownership.transferred',
            ]),
        );

        const sorted = bodyOf<AuditRow[]>(
            await as('admin')
                .get(
                    '/workspaces/acme/audit-events?sort=action&dir=asc&limit=100',
                )
                .expect(HttpStatus.OK),
        ).data.map((row) => row.action);
        expect(sorted).toEqual([...sorted].sort());
        expect(sorted).toEqual(expect.arrayContaining(actions));
        await as('admin')
            .get('/workspaces/acme/audit-events?sort=secret')
            .expect(HttpStatus.UNPROCESSABLE_ENTITY);
    });

    it('lets platform staff in only with a reason, and records it', async () => {
        await as('owner')
            .get('/admin/workspaces/globex?reason=x')
            .expect(HttpStatus.FORBIDDEN);
        await as('staff')
            .get('/admin/workspaces/globex')
            .expect(HttpStatus.UNPROCESSABLE_ENTITY);
        await as('staff')
            .get('/admin/workspaces/globex?reason=Ticket%20482')
            .expect(HttpStatus.OK);

        const access = ctx.tenancy?.audit.find(
            (event) => event.action === 'workspace.staff_access',
        );
        expect(access).toMatchObject({
            actorKind: 'PLATFORM_ADMIN',
            reason: 'Ticket 482',
        });
    });

    it('lists the invitations addressed to me and accepts one by id', async () => {
        await as('admin')
            .post('/workspaces/acme/invitations', {
                email: 'outsider@example.com',
                role: 'VIEWER',
            })
            .expect(HttpStatus.CREATED);
        type Pending = {
            id: string;
            workspaceSlug: string;
            role: string;
            inviterName: string;
        };
        const pending = bodyOf<Pending[]>(
            await as('outsider').get('/invitations/mine').expect(HttpStatus.OK),
        ).data;
        expect(pending).toEqual([
            expect.objectContaining({
                workspaceSlug: 'acme',
                role: 'VIEWER',
                inviterName: 'admin',
            }),
        ]);
        expect(
            bodyOf<Pending[]>(await as('viewer').get('/invitations/mine')).data,
        ).toEqual([]);
        await as('viewer')
            .post(`/invitations/mine/${pending[0].id}/accept`)
            .expect(HttpStatus.FORBIDDEN);
        const joined = await as('outsider')
            .post(`/invitations/mine/${pending[0].id}/accept`)
            .expect(HttpStatus.OK);
        expect(bodyOf<Mine>(joined).data.role).toBe('VIEWER');
        expect(
            bodyOf<Pending[]>(await as('outsider').get('/invitations/mine'))
                .data,
        ).toEqual([]);
        await as('outsider')
            .post(`/invitations/mine/${pending[0].id}/accept`)
            .expect(HttpStatus.GONE);
    });

    it('deletes for the Owner only, after which it is gone', async () => {
        await as('owner')
            .delete('/workspaces/acme')
            .expect(HttpStatus.FORBIDDEN);
        await as('admin')
            .delete('/workspaces/acme')
            .expect(HttpStatus.NO_CONTENT);
        await as('admin').get('/workspaces/acme').expect(HttpStatus.NOT_FOUND);
    });

    it('lets the Owner restore a deleted workspace within 30 days', async () => {
        type Restorable = {
            slug: string;
            deletedAt: string;
            restorableUntil: string;
        };
        expect(
            bodyOf<Restorable[]>(
                await as('owner').get('/workspaces/restorable'),
            ).data,
        ).toEqual([]);
        const [deleted] = bodyOf<Restorable[]>(
            await as('admin')
                .get('/workspaces/restorable')
                .expect(HttpStatus.OK),
        ).data;
        expect(deleted.slug).toBe('acme');
        expect(
            Date.parse(deleted.restorableUntil) - Date.parse(deleted.deletedAt),
        ).toBe(30 * 24 * 60 * 60 * 1000);
        await as('owner')
            .post('/workspaces/acme/restore')
            .expect(HttpStatus.NOT_FOUND);
        const restored = await as('admin')
            .post('/workspaces/acme/restore')
            .expect(HttpStatus.OK);
        expect(bodyOf<Mine>(restored).data.role).toBe('OWNER');
        await as('viewer').get('/workspaces/acme').expect(HttpStatus.OK);
        expect(
            ctx.tenancy?.audit.some(
                (event) => event.action === 'workspace.restored',
            ),
        ).toBe(true);
        await as('admin')
            .post('/workspaces/acme/restore')
            .expect(HttpStatus.NOT_FOUND);
    });

    it('records auth events too', async () => {
        await as('editor')
            .post('/auth/logout-all')
            .expect(HttpStatus.NO_CONTENT);
        await as('editor').get('/workspaces').expect(HttpStatus.UNAUTHORIZED);

        const revoked = ctx.tenancy?.audit.find(
            (event) => event.action === 'auth.sessions_revoked',
        );
        expect(revoked).toMatchObject({
            actorId: ids.editor,
            targetId: ids.editor,
        });
    });
});
