import {
    Body,
    Controller,
    Delete,
    Get,
    HttpCode,
    HttpStatus,
    Param,
    Patch,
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
import {
    ADMIN_LIMIT,
    HOME_VIEW_NOT_ALLOWED,
    MEMBER_NOT_FOUND,
    WORKSPACE_NOT_FOUND,
} from '@common/enums/workspace';
import { uuidPipe } from '@common/pipes/uuid.pipe';
import { CurrentUser, JwtAuthGuard, type AuthUser } from '@common/security';
import { Can } from './can.decorator';
import { MemberDto, UpdateHomeViewDto, UpdateMemberRoleDto } from './dto';
import { MembersService } from './members.service';
import { Scope } from './scope.decorator';
import { WorkspaceGuard } from './workspace.guard';
import type { WorkspaceScope } from './workspace.types';

@ApiTags('members')
@ApiBearerAuth()
@ApiParam({ name: 'slug' })
@ApiResponse({ status: 404, description: WORKSPACE_NOT_FOUND })
@UseGuards(JwtAuthGuard, WorkspaceGuard)
@Controller('workspaces/:slug/members')
export class MembersController {
    constructor(private readonly members: MembersService) {}

    @Get()
    @ApiOperation({ summary: 'List members' })
    @ApiEnvelope(MemberDto, { isArray: true })
    list(@Scope() scope: WorkspaceScope) {
        return this.members.list(scope);
    }

    @Patch('me')
    @ApiOperation({ summary: 'Set my home view in this workspace' })
    @ApiEnvelope(MemberDto)
    @ApiResponse({ status: 400, description: HOME_VIEW_NOT_ALLOWED })
    setHomeView(
        @Scope() scope: WorkspaceScope,
        @Body() dto: UpdateHomeViewDto,
    ) {
        return this.members.setHomeView(scope, dto.homeView);
    }

    @Get(':userId')
    @ApiOperation({ summary: 'Get one member' })
    @ApiEnvelope(MemberDto)
    @ApiResponse({ status: 404, description: MEMBER_NOT_FOUND })
    get(
        @Scope() scope: WorkspaceScope,
        @Param('userId', uuidPipe) userId: string,
    ) {
        return this.members.get(scope, userId);
    }

    @Patch(':userId')
    @Can('member.role')
    @ApiOperation({ summary: "Change a member's role" })
    @ApiEnvelope(MemberDto)
    @ApiResponse({ status: 403, description: ADMIN_LIMIT })
    changeRole(
        @Scope() scope: WorkspaceScope,
        @CurrentUser() user: AuthUser,
        @Param('userId', uuidPipe) userId: string,
        @Body() dto: UpdateMemberRoleDto,
    ) {
        return this.members.changeRole(scope, user, userId, dto.role);
    }

    @Delete(':userId')
    @HttpCode(HttpStatus.NO_CONTENT)
    @Can('member.remove')
    @ApiOperation({ summary: 'Remove a member' })
    @ApiResponse({ status: 204, description: 'Removed' })
    @ApiResponse({ status: 403, description: ADMIN_LIMIT })
    async remove(
        @Scope() scope: WorkspaceScope,
        @CurrentUser() user: AuthUser,
        @Param('userId', uuidPipe) userId: string,
    ) {
        await this.members.remove(scope, user, userId);
    }
}
