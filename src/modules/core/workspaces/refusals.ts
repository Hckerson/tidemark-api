import { ROLE_LABELS } from '@common/enums/workspace';
import { rolesFor, type WorkspaceAction } from './permissions';

const either = new Intl.ListFormat('en-GB', { type: 'disjunction' });

export const notPermitted = (action: WorkspaceAction): string =>
    `Only a workspace ${either.format(rolesFor(action).map((role) => ROLE_LABELS[role]))} can do this`;
