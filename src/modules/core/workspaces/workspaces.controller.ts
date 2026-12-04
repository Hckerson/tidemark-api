import {
    Body,
    Controller,
    Delete,
    Get,
    HttpCode,
    HttpStatus,
    Param,
    Patch,
    Post,
    Query,
    UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
    ApiBearerAuth,
    ApiOperation,
    ApiParam,
    ApiResponse,
    ApiTags,
} from '@nestjs/swagger';
import { ApiEnvelope } from '@common/decorators/api-envelope.decorator';
import {
    SLUG_CHECK_THROTTLE_LIMIT,
    THROTTLE_TTL_MS,
} from '@common/enums/cache';
import { SLUG_TAKEN, WORKSPACE_NOT_FOUND } from '@common/enums/workspace';
import { CurrentUser, JwtAuthGuard, type AuthUser } from '@common/security';
import { Can } from './can.decorator';
import {
    CreateWorkspaceDto,
    MyWorkspaceDto,
    SlugAvailabilityDto,
    SlugAvailabilityQueryDto,
    RestorableWorkspaceDto,
    UpdateWorkspaceDto,
    WorkspaceDetailDto,
} from './dto';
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

    @Get('restorable')
    @ApiOperation({
        summary:
            'Workspaces I own that were deleted in the last 30 days (PG13, BR19)',
    })
    @ApiEnvelope(RestorableWorkspaceDto, { isArray: true })
    restorable(@CurrentUser() user: AuthUser) {
        return this.workspaces.restorable(user);
    }

    @Post(':slug/restore')
    @HttpCode(HttpStatus.OK)
    @ApiOperation({
        summary: 'Restore a workspace I own within 30 days of deleting it',
    })
    @ApiParam({ name: 'slug' })
    @ApiEnvelope(MyWorkspaceDto)
    @ApiResponse({ status: 404, description: WORKSPACE_NOT_FOUND })
    restore(@Param('slug') slug: string, @CurrentUser() user: AuthUser) {
        return this.workspaces.restore(slug, user);
    }

    @Get('slug-availability')
    @Throttle({
        default: { ttl: THROTTLE_TTL_MS, limit: SLUG_CHECK_THROTTLE_LIMIT },
    })
    @ApiOperation({
        summary:
            'Check a workspace slug against the create rules, live workspaces and 90-day aliases (PG11)',
    })
    @ApiEnvelope(SlugAvailabilityDto)
    @ApiResponse({ status: 429, description: 'Too many checks; slow down' })
    slugAvailability(@Query() query: SlugAvailabilityQueryDto) {
        return this.workspaces.slugAvailability(query.slug);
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
    @ApiEnvelope(WorkspaceDetailDto)
    get(@Scope() scope: WorkspaceScope) {
        return this.workspaces.detail(scope);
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
