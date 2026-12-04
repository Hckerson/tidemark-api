import {
    CanActivate,
    createParamDecorator,
    ExecutionContext,
    Injectable,
    UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import type { Connection, Workspace } from 'generated/prisma/client';
import {
    INGEST_KEY_INVALID,
    INGEST_KEY_PREFIX,
} from '@common/enums/attribution';
import { SaleRepo } from '@common/repos/sale.repo';
import { hashToken } from '@lib/token';

export interface IngestScope {
    workspace: Workspace;
    connection: Connection;
}

type IngestRequest = Request & { ingest?: IngestScope };

const BEARER = 'Bearer ';

@Injectable()
export class IngestKeyGuard implements CanActivate {
    constructor(private readonly sales: SaleRepo) {}

    async canActivate(context: ExecutionContext): Promise<boolean> {
        const request = context.switchToHttp().getRequest<IngestRequest>();
        const header = request.headers.authorization ?? '';
        const raw = header.startsWith(BEARER)
            ? header.slice(BEARER.length)
            : '';
        const key = raw.startsWith(INGEST_KEY_PREFIX)
            ? await this.sales.findKey(hashToken(raw))
            : null;
        if (!key || key.connection.status === 'DISCONNECTED') {
            throw new UnauthorizedException(INGEST_KEY_INVALID);
        }
        await this.sales.touchKey(key.id, new Date());
        request.ingest = {
            workspace: key.workspace,
            connection: key.connection,
        };
        return true;
    }
}

export const Ingest = createParamDecorator(
    (_data: unknown, ctx: ExecutionContext): IngestScope =>
        ctx.switchToHttp().getRequest<IngestRequest>().ingest as IngestScope,
);
