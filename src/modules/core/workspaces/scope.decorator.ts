import {
    createParamDecorator,
    ExecutionContext,
    NotFoundException,
} from '@nestjs/common';
import { WORKSPACE_NOT_FOUND } from '@common/enums/workspace';
import type { WorkspaceRequest, WorkspaceScope } from './workspace.types';

export const Scope = createParamDecorator(
    (_data: unknown, ctx: ExecutionContext): WorkspaceScope => {
        const { scope } = ctx.switchToHttp().getRequest<WorkspaceRequest>();
        if (!scope) throw new NotFoundException(WORKSPACE_NOT_FOUND);
        return scope;
    },
);
