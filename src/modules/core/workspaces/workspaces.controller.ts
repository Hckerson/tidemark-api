import {
    Body,
    Controller,
    Delete,
    Get,
    HttpCode,
    HttpStatus,
    Patch,
    Post,
    UseGuards,
} from '@nestjs/common';
import {
    ApiBearerAuth,
    ApiOperation,
    ApiParam,
    ApiResponse,
    ApiTags,
} from '@nestjs/swagger';
import { ApiEnvelope } from '@common/decorators/api-envelope.decorator';
import { SLUG_TAKEN, WORKSPACE_NOT_FOUND } from '@common/enums/workspace';
import { CurrentUser, JwtAuthGuard, type AuthUser } from '@common/security';
import { Can } from './can.decorator';
import { CreateWorkspaceDto, MyWorkspaceDto, UpdateWorkspaceDto } from './dto';
import { toMyWorkspace } from './mappers';
import { Scope } from './scope.decorator';
import { WorkspaceGuard } from './workspace.guard';
import type { WorkspaceScope } from './workspace.types';
import { WorkspacesService } from './workspaces.service';

@ApiTags('workspaces')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('workspaces')
export class WorkspacesController {
    constructor(private readonly workspaces: WorkspacesService) {}

    @Post()
    @ApiOperation({
        summary: 'Create a workspace; the caller becomes its Owner',
    })
    @ApiEnvelope(MyWorkspaceDto, { status: 201 })
    @ApiResponse({ status: 409, description: SLUG_TAKEN })
    create(@CurrentUser() user: AuthUser, @Body() dto: CreateWorkspaceDto) {
        return this.workspaces.create(user, dto);
    }

    @Get()
    @ApiOperation({ summary: 'List my workspaces with my role and home view' })
    @ApiEnvelope(MyWorkspaceDto, { isArray: true })
    listMine(@CurrentUser() user: AuthUser) {
        return this.workspaces.listMine(user.id);
    }
}

@ApiTags('workspaces')
@ApiBearerAuth()
@ApiParam({ name: 'slug' })
@ApiResponse({ status: 404, description: WORKSPACE_NOT_FOUND })
@ApiResponse({ status: 308, description: 'Renamed; follow Location' })
@UseGuards(JwtAuthGuard, WorkspaceGuard)
@Controller('workspaces/:slug')
export class WorkspaceController {
    constructor(private readonly workspaces: WorkspacesService) {}

    @Get()
    @ApiOperation({ summary: 'Get a workspace I belong to' })
    @ApiEnvelope(MyWorkspaceDto)
    get(@Scope() { workspace, membership }: WorkspaceScope) {
        return toMyWorkspace(workspace, membership);
    }

    @Patch()
    @Can('workspace.settings')
    @ApiOperation({
        summary:
            'Change settings or rename (the old slug redirects for 90 days)',
    })
    @ApiEnvelope(MyWorkspaceDto)
    @ApiResponse({ status: 403, description: 'Owner or Admin only' })
    @ApiResponse({ status: 409, description: SLUG_TAKEN })
    update(
        @Scope() scope: WorkspaceScope,
        @CurrentUser() user: AuthUser,
        @Body() dto: UpdateWorkspaceDto,
    ) {
        return this.workspaces.update(scope, user, dto);
    }

    @Delete()
    @HttpCode(HttpStatus.NO_CONTENT)
    @Can('workspace.delete')
    @ApiOperation({ summary: 'Delete a workspace (recoverable for 30 days)' })
    @ApiResponse({ status: 204, description: 'Deleted' })
    @ApiResponse({ status: 403, description: 'Owner only' })
    async remove(
        @Scope() scope: WorkspaceScope,
        @CurrentUser() user: AuthUser,
    ) {
        await this.workspaces.remove(scope, user);
    }
}
