import {
    Body,
    Controller,
    Get,
    Param,
    ParseUUIDPipe,
    Patch,
    Query,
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
    CAMPAIGN_NOT_FOUND,
    NOT_A_SALE_SOURCE,
} from '@common/enums/connections';
import { WORKSPACE_NOT_FOUND } from '@common/enums/workspace';
import { CurrentUser, JwtAuthGuard, type AuthUser } from '@common/security';
import { Can } from '@core/workspaces/can.decorator';
import { Scope } from '@core/workspaces/scope.decorator';
import { WorkspaceGuard } from '@core/workspaces/workspace.guard';
import type { WorkspaceScope } from '@core/workspaces/workspace.types';
import { ConnectionsService } from './connections.service';
import {
    CampaignDetailDto,
    CampaignPageDto,
    CampaignsQueryDto,
    ConnectionDto,
    ConversionSourceDto,
    DailySpendDto,
    SpendQueryDto,
    WorkspaceHealthDto,
} from './dto';
import { SpendService } from './spend.service';

@ApiTags('spend')
@ApiBearerAuth()
@ApiParam({ name: 'slug' })
@ApiResponse({ status: 404, description: WORKSPACE_NOT_FOUND })
@UseGuards(JwtAuthGuard, WorkspaceGuard)
@Controller('workspaces/:slug')
export class WorkspaceSpendController {
    constructor(
        private readonly connections: ConnectionsService,
        private readonly spend: SpendService,
    ) {}

    @Patch('conversion-source')
    @Can('connection.manage')
    @ApiOperation({
        summary: 'Choose the sale source used for de-duplication (BR06)',
    })
    @ApiEnvelope(ConnectionDto, { isArray: true })
    @ApiResponse({ status: 422, description: NOT_A_SALE_SOURCE })
    conversionSource(
        @Scope() scope: WorkspaceScope,
        @CurrentUser() user: AuthUser,
        @Body() dto: ConversionSourceDto,
    ) {
        return this.connections.setConversionSource(
            scope,
            user,
            dto.connectionId,
        );
    }

    @Get('campaigns')
    @ApiOperation({ summary: 'Campaigns with spend totals for a period' })
    @ApiEnvelope(CampaignPageDto)
    campaigns(
        @Scope() scope: WorkspaceScope,
        @Query() query: CampaignsQueryDto,
    ) {
        return this.spend.campaigns(scope, query);
    }

    @Get('campaigns/:id')
    @ApiOperation({
        summary: 'A campaign with its ad groups and ads, with spend',
    })
    @ApiEnvelope(CampaignDetailDto)
    @ApiResponse({ status: 404, description: CAMPAIGN_NOT_FOUND })
    campaign(
        @Scope() scope: WorkspaceScope,
        @Param('id', new ParseUUIDPipe()) id: string,
        @Query() query: SpendQueryDto,
    ) {
        return this.spend.campaign(scope, id, query);
    }

    @Get('spend')
    @ApiOperation({
        summary: 'Daily spend for a period, optionally for one campaign',
    })
    @ApiEnvelope(DailySpendDto, { isArray: true })
    daily(@Scope() scope: WorkspaceScope, @Query() query: SpendQueryDto) {
        return this.spend.daily(scope, query);
    }
}

@ApiTags('workspaces')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('workspaces')
export class WorkspacesHealthController {
    constructor(private readonly connections: ConnectionsService) {}

    @Get('health')
    @ApiOperation({
        summary: 'Health of every workspace I belong to, in one call (PG13)',
    })
    @ApiEnvelope(WorkspaceHealthDto, { isArray: true })
    health(@CurrentUser() user: AuthUser) {
        return this.connections.health(user);
    }
}
