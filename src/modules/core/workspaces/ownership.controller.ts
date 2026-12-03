import {
    Body,
    Controller,
    Delete,
    Get,
    HttpCode,
    HttpStatus,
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
    NO_OPEN_TRANSFER,
    TRANSFER_ALREADY_OPEN,
    TRANSFER_TARGET_NOT_MEMBER,
    WORKSPACE_NOT_FOUND,
} from '@common/enums/workspace';
import { CurrentUser, JwtAuthGuard, type AuthUser } from '@common/security';
import { Can } from './can.decorator';
import { CreateOwnershipTransferDto, OwnershipTransferDto } from './dto';
import { OwnershipService } from './ownership.service';
import { Scope } from './scope.decorator';
import { WorkspaceGuard } from './workspace.guard';
import type { WorkspaceScope } from './workspace.types';

@ApiTags('ownership')
@ApiBearerAuth()
@ApiParam({ name: 'slug' })
@ApiResponse({ status: 404, description: WORKSPACE_NOT_FOUND })
@UseGuards(JwtAuthGuard, WorkspaceGuard)
@Controller('workspaces/:slug/ownership-transfer')
export class OwnershipController {
    constructor(private readonly ownership: OwnershipService) {}

    @Get()
    @ApiOperation({ summary: 'The ownership transfer waiting, if any' })
    @ApiEnvelope(OwnershipTransferDto)
    @ApiResponse({ status: 404, description: NO_OPEN_TRANSFER })
    current(@Scope() scope: WorkspaceScope) {
        return this.ownership.current(scope);
    }

    @Post()
    @Can('ownership.transfer')
    @ApiOperation({ summary: 'Offer ownership to another member' })
    @ApiEnvelope(OwnershipTransferDto, { status: 201 })
    @ApiResponse({ status: 400, description: TRANSFER_TARGET_NOT_MEMBER })
    @ApiResponse({ status: 409, description: TRANSFER_ALREADY_OPEN })
    open(
        @Scope() scope: WorkspaceScope,
        @CurrentUser() user: AuthUser,
        @Body() dto: CreateOwnershipTransferDto,
    ) {
        return this.ownership.open(scope, user, dto.toUserId);
    }

    @Post('accept')
    @HttpCode(HttpStatus.NO_CONTENT)
    @ApiOperation({
        summary: 'Accept ownership; the previous Owner becomes Admin',
    })
    @ApiResponse({ status: 204, description: 'Ownership moved' })
    @ApiResponse({ status: 404, description: NO_OPEN_TRANSFER })
    async accept(
        @Scope() scope: WorkspaceScope,
        @CurrentUser() user: AuthUser,
    ) {
        await this.ownership.accept(scope, user);
    }

    @Delete()
    @HttpCode(HttpStatus.NO_CONTENT)
    @Can('ownership.transfer')
    @ApiOperation({ summary: 'Cancel the waiting transfer' })
    @ApiResponse({ status: 204, description: 'Cancelled' })
    @ApiResponse({ status: 404, description: NO_OPEN_TRANSFER })
    async cancel(
        @Scope() scope: WorkspaceScope,
        @CurrentUser() user: AuthUser,
    ) {
        await this.ownership.cancel(scope, user);
    }
}
