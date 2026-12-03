import { WorkspaceRole } from 'generated/prisma/enums';
import { can, type WorkspaceAction } from './permissions';

const { OWNER, ADMIN, EDITOR, VIEWER } = WorkspaceRole;

const MATRIX: [WorkspaceAction, boolean, boolean, boolean, boolean][] = [
    ['workspace.read', true, true, true, true],
    ['export', true, true, true, true],
    ['comment', true, true, true, true],
    ['view.personal', true, true, true, true],
    ['plan.edit', true, true, true, false],
    ['connection.create', true, true, true, false],
    ['connection.resync', true, true, true, false],
    ['connection.manage', true, true, false, false],
    ['connection.reconnect', true, true, false, false],
    ['workspace.settings', true, true, false, false],
    ['member.invite', true, true, false, false],
    ['member.remove', true, true, false, false],
    ['member.role', true, true, false, false],
    ['snapshot.manage', true, true, false, false],
    ['audit.read', true, true, false, false],
    ['billing', true, false, false, false],
    ['ownership.transfer', true, false, false, false],
    ['workspace.delete', true, false, false, false],
];

describe('can() against the permission matrix', () => {
    it.each(MATRIX)(
        '%s: Owner %s, Admin %s, Editor %s, Viewer %s',
        (action, ...allowed) => {
            expect(
                [OWNER, ADMIN, EDITOR, VIEWER].map((role) => can(role, action)),
            ).toEqual(allowed);
        },
    );
});

describe('the Admin limit on member actions', () => {
    it.each([EDITOR, VIEWER])('lets an Admin invite as %s', (requestedRole) => {
        expect(can(ADMIN, 'member.invite', { requestedRole })).toBe(true);
    });

    it.each([ADMIN, OWNER])(
        'refuses an Admin inviting as %s',
        (requestedRole) => {
            expect(can(ADMIN, 'member.invite', { requestedRole })).toBe(false);
        },
    );

    it('refuses an Admin promoting an Editor to Admin', () => {
        expect(
            can(ADMIN, 'member.role', {
                targetRole: EDITOR,
                requestedRole: ADMIN,
            }),
        ).toBe(false);
    });

    it('refuses an Admin removing another Admin', () => {
        expect(can(ADMIN, 'member.remove', { targetRole: ADMIN })).toBe(false);
    });

    it('lets an Admin move an Editor to Viewer', () => {
        expect(
            can(ADMIN, 'member.role', {
                targetRole: EDITOR,
                requestedRole: VIEWER,
            }),
        ).toBe(true);
    });

    it('lets an Owner promote to Admin', () => {
        expect(
            can(OWNER, 'member.role', {
                targetRole: EDITOR,
                requestedRole: ADMIN,
            }),
        ).toBe(true);
    });
});

describe('reconnecting (BR25)', () => {
    it('lets the Editor who created the connection reconnect it', () => {
        expect(can(EDITOR, 'connection.reconnect', { isCreator: true })).toBe(
            true,
        );
    });

    it('refuses any other Editor', () => {
        expect(can(EDITOR, 'connection.reconnect', { isCreator: false })).toBe(
            false,
        );
    });

    it('never lets a Viewer reconnect, even one recorded as creator', () => {
        expect(can(VIEWER, 'connection.reconnect', { isCreator: true })).toBe(
            false,
        );
    });
});
