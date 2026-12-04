import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import {
    ApiBearerAuth,
    ApiOperation,
    ApiParam,
    ApiResponse,
    ApiTags,
} from '@nestjs/swagger';
import { ApiEnvelope } from '@common/decorators/api-envelope.decorator';
import { AuditQueryDto } from '@core/audit/dto/audit-query.dto';
import { WORKSPACE_NOT_FOUND } from '@common/enums/workspace';
import { JwtAuthGuard } from '@common/security';
import { AuditService } from '@core/audit/audit.service';
import { AuditEventDto } from '@core/audit/dto/audit-event.dto';
import { Can } from './can.decorator';
import { Scope } from './scope.decorator';
import { WorkspaceGuard } from './workspace.guard';
import type { WorkspaceScope } from './workspace.types';

@ApiTags('audit')
@ApiBearerAuth()
@ApiParam({ name: 'slug' })
@ApiResponse({ status: 404, description: WORKSPACE_NOT_FOUND })
@UseGuards(JwtAuthGuard, WorkspaceGuard)
@Controller('workspaces/:slug/audit-events')
export class AuditEventsController {
    constructor(private readonly audit: AuditService) {}

    @Get()
    @Can('audit.read')
    @ApiOperation({ summary: 'The workspace audit trail, newest first' })
    @ApiEnvelope(AuditEventDto, { isArray: true })
    @ApiResponse({ status: 403, description: 'Owner or Admin only' })
    list(@Scope() { workspace }: WorkspaceScope, @Query() page: AuditQueryDto) {
        return this.audit.list(workspace.id, page);
    }
}
