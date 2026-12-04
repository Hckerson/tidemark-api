import {
    Body,
    Controller,
    Delete,
    Get,
    HttpCode,
    HttpStatus,
    Param,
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
import {
    ADMIN_LIMIT,
    ALREADY_MEMBER,
    INVITATION_INVALID,
    INVITATION_NOT_FOUND,
    INVITE_EMAIL_MISMATCH,
    WORKSPACE_NOT_FOUND,
} from '@common/enums/workspace';
import { uuidPipe } from '@common/pipes/uuid.pipe';
import { CurrentUser, JwtAuthGuard, type AuthUser } from '@common/security';
import { Can } from './can.decorator';
import {
    CreateInvitationDto,
    InvitationDto,
    InvitationPreviewDto,
    MyInvitationDto,
    MyWorkspaceDto,
} from './dto';
import { InvitationsService } from './invitations.service';
import { Scope } from './scope.decorator';
import { WorkspaceGuard } from './workspace.guard';
import type { WorkspaceScope } from './workspace.types';

@ApiTags('invitations')
@ApiBearerAuth()
@ApiParam({ name: 'slug' })
@ApiResponse({ status: 404, description: WORKSPACE_NOT_FOUND })
@UseGuards(JwtAuthGuard, WorkspaceGuard)
@Can('member.invite')
@Controller('workspaces/:slug/invitations')
export class InvitationsController {
    constructor(private readonly invitations: InvitationsService) {}

    @Post()
    @ApiOperation({
        summary:
            'Invite by email (re-inviting replaces the link and resets the 7 days)',
    })
    @ApiEnvelope(InvitationDto, { status: 201 })
    @ApiResponse({ status: 403, description: ADMIN_LIMIT })
    @ApiResponse({ status: 409, description: ALREADY_MEMBER })
    invite(
        @Scope() scope: WorkspaceScope,
        @CurrentUser() user: AuthUser,
        @Body() dto: CreateInvitationDto,
    ) {
        return this.invitations.invite(scope, user, dto);
    }

    @Get()
    @ApiOperation({ summary: 'List open invitations' })
    @ApiEnvelope(InvitationDto, { isArray: true })
    list(@Scope() scope: WorkspaceScope) {
        return this.invitations.list(scope);
    }

    @Delete(':id')
    @HttpCode(HttpStatus.NO_CONTENT)
    @ApiOperation({ summary: 'Revoke an open invitation' })
    @ApiResponse({ status: 204, description: 'Revoked' })
    @ApiResponse({ status: 404, description: INVITATION_NOT_FOUND })
    async revoke(
        @Scope() scope: WorkspaceScope,
        @CurrentUser() user: AuthUser,
        @Param('id', uuidPipe) id: string,
    ) {
        await this.invitations.revoke(scope, user, id);
    }
}

@ApiTags('invitations')
@Controller('invitations')
export class InvitationLinksController {
    constructor(private readonly invitations: InvitationsService) {}

    @Get('mine')
    @UseGuards(JwtAuthGuard)
    @ApiBearerAuth()
    @ApiOperation({ summary: 'Open invitations addressed to my email (PG13)' })
    @ApiEnvelope(MyInvitationDto, { isArray: true })
    mine(@CurrentUser() user: AuthUser) {
        return this.invitations.mine(user);
    }

    @Post('mine/:id/accept')
    @HttpCode(HttpStatus.OK)
    @UseGuards(JwtAuthGuard)
    @ApiBearerAuth()
    @ApiOperation({ summary: 'Accept one of my invitations by id' })
    @ApiEnvelope(MyWorkspaceDto)
    @ApiResponse({ status: 403, description: INVITE_EMAIL_MISMATCH })
    @ApiResponse({ status: 409, description: ALREADY_MEMBER })
    @ApiResponse({ status: 410, description: INVITATION_INVALID })
    acceptMine(
        @Param('id', uuidPipe) id: string,
        @CurrentUser() user: AuthUser,
    ) {
        return this.invitations.acceptMine(id, user);
    }

    @Get(':token')
    @ApiOperation({ summary: 'Read an invitation from its link' })
    @ApiEnvelope(InvitationPreviewDto)
    @ApiResponse({ status: 410, description: INVITATION_INVALID })
    preview(@Param('token') token: string) {
        return this.invitations.preview(token);
    }

    @Post(':token/accept')
    @HttpCode(HttpStatus.OK)
    @UseGuards(JwtAuthGuard)
    @ApiBearerAuth()
    @ApiOperation({ summary: 'Accept an invitation as the invited email' })
    @ApiEnvelope(MyWorkspaceDto)
    @ApiResponse({ status: 403, description: INVITE_EMAIL_MISMATCH })
    @ApiResponse({ status: 409, description: ALREADY_MEMBER })
    @ApiResponse({ status: 410, description: INVITATION_INVALID })
    accept(@Param('token') token: string, @CurrentUser() user: AuthUser) {
        return this.invitations.accept(token, user);
    }
}
