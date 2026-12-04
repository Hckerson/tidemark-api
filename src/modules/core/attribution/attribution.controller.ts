import {
    Body,
    Controller,
    Delete,
    Get,
    HttpCode,
    HttpStatus,
    Param,
    ParseUUIDPipe,
    Patch,
    Post,
    Query,
    UseGuards,
} from '@nestjs/common';
import {
    ApiBearerAuth,
    ApiBody,
    ApiConsumes,
    ApiOperation,
    ApiParam,
    ApiResponse,
    ApiTags,
} from '@nestjs/swagger';
import { ApiEnvelope } from '@common/decorators/api-envelope.decorator';
import {
    IMPORT_HAS_ERRORS,
    INGEST_KEY_NOT_FOUND,
    INGEST_ONLY,
    SALE_NOT_FOUND,
    SALES_SOURCE_ONLY,
} from '@common/enums/attribution';
import { CSV_CONTENT_TYPE } from '@common/enums/connections';
import { WORKSPACE_NOT_FOUND } from '@common/enums/workspace';
import { CurrentUser, JwtAuthGuard, type AuthUser } from '@common/security';
import { Can } from '@core/workspaces/can.decorator';
import { Scope } from '@core/workspaces/scope.decorator';
import { WorkspaceGuard } from '@core/workspaces/workspace.guard';
import type { WorkspaceScope } from '@core/workspaces/workspace.types';
import {
    AttributionSettingsDto,
    CreatedIngestKeyDto,
    ImportQueryDto,
    ImportResultDto,
    IngestKeyDto,
    ModelsDto,
    ModelsQueryDto,
    OverviewDto,
    OverviewQueryDto,
    RangeQueryDto,
    ReceiptDto,
    ReceiptQueryDto,
    ReconciliationDto,
    SalesPageDto,
    SalesQueryDto,
} from './dto';
import { IngestService } from './ingest.service';
import { ReportsService } from './reports.service';
import { AttributionSettingsService } from './settings.service';

const uuid = new ParseUUIDPipe();

@ApiTags('attribution')
@ApiBearerAuth()
@ApiParam({ name: 'slug' })
@ApiResponse({ status: 404, description: WORKSPACE_NOT_FOUND })
@UseGuards(JwtAuthGuard, WorkspaceGuard)
@Controller('workspaces/:slug')
export class AttributionController {
    constructor(
        private readonly reports: ReportsService,
        private readonly ingest: IngestService,
        private readonly settings: AttributionSettingsService,
    ) {}

    @Get('conversions')
    @ApiOperation({ summary: 'Sales for a period, newest first (PG21)' })
    @ApiEnvelope(SalesPageDto)
    conversions(@Scope() scope: WorkspaceScope, @Query() query: SalesQueryDto) {
        return this.reports.conversions(scope, query);
    }

    @Get('conversions/:id')
    @ApiOperation({
        summary:
            'The receipt: a sale, its touches and credit per model (PG22, F04)',
    })
    @ApiEnvelope(ReceiptDto)
    @ApiResponse({ status: 404, description: SALE_NOT_FOUND })
    receipt(
        @Scope() scope: WorkspaceScope,
        @Param('id', uuid) id: string,
        @Query() query: ReceiptQueryDto,
    ) {
        return this.reports.receipt(scope, id, query.model);
    }

    @Get('attribution/models')
    @ApiOperation({
        summary:
            'Credited revenue under every model, by channel or campaign (PG23, F07)',
    })
    @ApiEnvelope(ModelsDto)
    models(@Scope() scope: WorkspaceScope, @Query() query: ModelsQueryDto) {
        return this.reports.models(scope, query, query.by);
    }

    @Get('attribution/reconciliation')
    @ApiOperation({
        summary: 'Platform claims against de-duplicated sales (PG23, BR29)',
    })
    @ApiEnvelope(ReconciliationDto)
    reconciliation(
        @Scope() scope: WorkspaceScope,
        @Query() query: RangeQueryDto,
    ) {
        return this.reports.reconciliation(scope, query);
    }

    @Get('overview')
    @ApiOperation({ summary: 'Role-home figures for one home view (PG14)' })
    @ApiEnvelope(OverviewDto)
    overview(
        @Scope() scope: WorkspaceScope,
        @CurrentUser() user: AuthUser,
        @Query() query: OverviewQueryDto,
    ) {
        return this.reports.overview(scope, user, query);
    }

    @Patch('attribution/settings')
    @Can('workspace.settings')
    @ApiOperation({
        summary:
            'Set the lookback window (A24); credit is recomputed in the background',
    })
    @ApiEnvelope(AttributionSettingsDto)
    setSettings(
        @Scope() scope: WorkspaceScope,
        @CurrentUser() user: AuthUser,
        @Body() dto: AttributionSettingsDto,
    ) {
        return this.settings.setLookback(scope, user, dto.lookbackDays);
    }

    @Post('connections/:id/ingest-keys')
    @Can('connection.manage')
    @ApiOperation({ summary: 'Create an ingest key; the key is shown once' })
    @ApiEnvelope(CreatedIngestKeyDto, { status: 201 })
    @ApiResponse({ status: 409, description: INGEST_ONLY })
    createKey(
        @Scope() scope: WorkspaceScope,
        @CurrentUser() user: AuthUser,
        @Param('id', uuid) id: string,
    ) {
        return this.ingest.createKey(scope, user, id);
    }

    @Get('connections/:id/ingest-keys')
    @Can('connection.manage')
    @ApiOperation({ summary: 'Live ingest keys, by prefix' })
    @ApiEnvelope(IngestKeyDto, { isArray: true })
    listKeys(@Scope() scope: WorkspaceScope, @Param('id', uuid) id: string) {
        return this.ingest.listKeys(scope, id);
    }

    @Delete('connections/:id/ingest-keys/:keyId')
    @Can('connection.manage')
    @HttpCode(HttpStatus.NO_CONTENT)
    @ApiOperation({ summary: 'Revoke an ingest key' })
    @ApiResponse({ status: 404, description: INGEST_KEY_NOT_FOUND })
    async revokeKey(
        @Scope() scope: WorkspaceScope,
        @CurrentUser() user: AuthUser,
        @Param('id', uuid) id: string,
        @Param('keyId', uuid) keyId: string,
    ) {
        await this.ingest.revokeKey(scope, user, id, keyId);
    }

    @Post('connections/:id/sales-imports')
    @Can('connection.create')
    @ApiOperation({
        summary:
            'Import sales from CSV to a manual sale source; all or nothing',
    })
    @ApiConsumes(CSV_CONTENT_TYPE)
    @ApiBody({ schema: { type: 'string' } })
    @ApiEnvelope(ImportResultDto, { status: 201 })
    @ApiResponse({ status: 409, description: SALES_SOURCE_ONLY })
    @ApiResponse({ status: 422, description: IMPORT_HAS_ERRORS })
    importSales(
        @Scope() scope: WorkspaceScope,
        @CurrentUser() user: AuthUser,
        @Param('id', uuid) id: string,
        @Query() query: ImportQueryDto,
        @Body() csv: unknown,
    ) {
        return this.ingest.importSales(scope, user, id, query.dryRun, csv);
    }

    @Post('connections/:id/touchpoint-imports')
    @Can('connection.create')
    @ApiOperation({ summary: 'Import ad touchpoints from CSV; all or nothing' })
    @ApiConsumes(CSV_CONTENT_TYPE)
    @ApiBody({ schema: { type: 'string' } })
    @ApiEnvelope(ImportResultDto, { status: 201 })
    @ApiResponse({ status: 422, description: IMPORT_HAS_ERRORS })
    importTouchpoints(
        @Scope() scope: WorkspaceScope,
        @CurrentUser() user: AuthUser,
        @Param('id', uuid) id: string,
        @Query() query: ImportQueryDto,
        @Body() csv: unknown,
    ) {
        return this.ingest.importTouchpoints(
            scope,
            user,
            id,
            query.dryRun,
            csv,
        );
    }
}
