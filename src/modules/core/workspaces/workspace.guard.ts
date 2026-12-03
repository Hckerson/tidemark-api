import {
    CanActivate,
    ExecutionContext,
    ForbiddenException,
    HttpException,
    HttpStatus,
    Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Response } from 'express';
import { SLUG_MOVED } from '@common/enums/workspace';
import { CAN_KEY } from './can.decorator';
import { can, type WorkspaceAction } from './permissions';
import { notPermitted } from './refusals';
import { WorkspacesService } from './workspaces.service';
import type { WorkspaceRequest } from './workspace.types';

const SLUG_SEGMENT = (slug: string) => `/workspaces/${slug}`;

@Injectable()
export class WorkspaceGuard implements CanActivate {
    constructor(
        private readonly reflector: Reflector,
        private readonly workspaces: WorkspacesService,
    ) {}

    async canActivate(context: ExecutionContext): Promise<boolean> {
        const http = context.switchToHttp();
        const request = http.getRequest<WorkspaceRequest>();
        const slug = String(request.params.slug);
        const resolved = await this.workspaces.resolve(slug, request.user.id);

        if ('movedTo' in resolved) {
            http.getResponse<Response>().setHeader(
                'Location',
                request.originalUrl.replace(
                    SLUG_SEGMENT(slug),
                    SLUG_SEGMENT(resolved.movedTo),
                ),
            );
            throw new HttpException(SLUG_MOVED, HttpStatus.PERMANENT_REDIRECT);
        }

        const action = this.reflector.getAllAndOverride<WorkspaceAction>(
            CAN_KEY,
            [context.getHandler(), context.getClass()],
        );
        if (action && !can(resolved.membership.role, action)) {
            throw new ForbiddenException(notPermitted(action));
        }

        request.scope = resolved;
        return true;
    }
}
