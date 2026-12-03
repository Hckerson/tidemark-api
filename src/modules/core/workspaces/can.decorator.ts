import { SetMetadata } from '@nestjs/common';
import type { WorkspaceAction } from './permissions';

export const CAN_KEY = 'workspace-action';

export const Can = (action: WorkspaceAction) => SetMetadata(CAN_KEY, action);
