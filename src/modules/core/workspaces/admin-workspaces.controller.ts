import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import {
    ApiBearerAuth,
    ApiOperation,
    ApiResponse,
    ApiTags,
} from '@nestjs/swagger';
import { UserRole } from 'generated/prisma/enums';
import { ApiEnvelope } from '@common/decorators/api-envelope.decorator';
import { WORKSPACE_NOT_FOUND } from '@common/enums/workspace';
import {
    CurrentUser,
    JwtAuthGuard,
    Roles,
    RolesGuard,
    type AuthUser,
} from '@common/security';
import { StaffAccessQueryDto, WorkspaceDto } from './dto';
import { WorkspacesService } from './workspaces.service';

@ApiTags('admin')
@ApiBearerAuth()
@Roles(UserRole.ADMIN, UserRole.SUPPORT)
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('admin/workspaces')
export class AdminWorkspacesController {
    constructor(private readonly workspaces: WorkspacesService) {}

    @Get(':slug')
    @ApiOperation({
        summary:
            'Read-only staff access to a workspace, recorded in its audit trail',
    })
    @ApiEnvelope(WorkspaceDto)
    @ApiResponse({ status: 403, description: 'Platform staff only' })
    @ApiResponse({ status: 404, description: WORKSPACE_NOT_FOUND })
    open(
        @Param('slug') slug: string,
        @Query() { reason }: StaffAccessQueryDto,
        @CurrentUser() user: AuthUser,
    ) {
        return this.workspaces.openForStaff(slug, user, reason);
    }
}
