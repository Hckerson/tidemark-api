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
    ACCOUNT_ALREADY_CONNECTED,
    AUTHORISATION_NOT_FOUND,
    AUTHORISATION_NOT_GRANTED,
    CONNECTION_NOT_FOUND,
    CSV_CONTENT_TYPE,
    IMPORT_INVALID,
    RECONNECT_NOT_PERMITTED,
    RESYNC_TOO_SOON,
    STATUS_CHANGE_REFUSED,
} from '@common/enums/connections';
import { WORKSPACE_NOT_FOUND } from '@common/enums/workspace';
import { CurrentUser, JwtAuthGuard, type AuthUser } from '@common/security';
import { Can } from '@core/workspaces/can.decorator';
import { Scope } from '@core/workspaces/scope.decorator';
import { WorkspaceGuard } from '@core/workspaces/workspace.guard';
import type { WorkspaceScope } from '@core/workspaces/workspace.types';
import { ConnectionsService } from './connections.service';
import { ConsentService } from './consent.service';
import {
    AuthorisationDto,
    AuthorisationStartedDto,
    ConnectAccountsDto,
    ConnectionDto,
    CreateManualConnectionDto,
    ProviderAccountDto,
    ReconnectDto,
    SpendImportDto,
    SpendImportQueryDto,
    SpendImportResultDto,
    StartAuthorisationDto,
    SyncRunDto,
    UpdateConnectionDto,
} from './dto';
import { SpendService } from './spend.service';

const id = new ParseUUIDPipe();

@ApiTags('connections')
@ApiBearerAuth()
@ApiParam({ name: 'slug' })
@ApiResponse({ status: 404, description: WORKSPACE_NOT_FOUND })
@UseGuards(JwtAuthGuard, WorkspaceGuard)
@Controller('workspaces/:slug/connections')
export class ConnectionsController {
    constructor(
        private readonly connections: ConnectionsService,
        private readonly consent: ConsentService,
        private readonly spend: SpendService,
    ) {}

    @Get()
    @ApiOperation({
        summary: 'Every connection with its state and activity (PG32)',
    })
    @ApiEnvelope(ConnectionDto, { isArray: true })
    list(@Scope() scope: WorkspaceScope) {
        return this.connections.list(scope);
    }

    @Post('authorisations')
    @ApiOperation({
        summary:
            'Start consent (IC37); with connectionId, reconnect an Expired or Error connection',
    })
    @ApiEnvelope(AuthorisationStartedDto, { status: 201 })
    @ApiResponse({ status: 403, description: RECONNECT_NOT_PERMITTED })
    start(
        @Scope() scope: WorkspaceScope,
        @CurrentUser() user: AuthUser,
        @Body() dto: StartAuthorisationDto,
    ) {
        return this.consent.start(scope, user, dto);
    }

    @Get('authorisations/:id')
    @ApiOperation({
        summary:
            'The outcome of a consent attempt, for the person who started it',
    })
    @ApiEnvelope(AuthorisationDto)
    @ApiResponse({ status: 404, description: AUTHORISATION_NOT_FOUND })
    authorisation(
        @Scope() scope: WorkspaceScope,
        @CurrentUser() user: AuthUser,
        @Param('id', id) attemptId: string,
    ) {
        return this.consent.read(scope, user, attemptId);
    }

    @Get('authorisations/:id/accounts')
    @ApiOperation({ summary: 'The accounts behind the granted login' })
    @ApiEnvelope(ProviderAccountDto, { isArray: true })
    @ApiResponse({ status: 409, description: AUTHORISATION_NOT_GRANTED })
    accounts(
        @Scope() scope: WorkspaceScope,
        @CurrentUser() user: AuthUser,
        @Param('id', id) attemptId: string,
    ) {
        return this.consent.accounts(scope, user, attemptId);
    }

    @Post()
    @Can('connection.create')
    @ApiOperation({
        summary: 'Connect the chosen accounts; each starts Backfilling',
    })
    @ApiEnvelope(ConnectionDto, { status: 201, isArray: true })
    @ApiResponse({ status: 409, description: ACCOUNT_ALREADY_CONNECTED })
    connect(
        @Scope() scope: WorkspaceScope,
        @CurrentUser() user: AuthUser,
        @Body() dto: ConnectAccountsDto,
    ) {
        return this.connections.connect(scope, user, dto);
    }

    @Post('manual')
    @Can('connection.create')
    @ApiOperation({ summary: 'A manual connection fed by uploaded files' })
    @ApiEnvelope(ConnectionDto, { status: 201 })
    createManual(
        @Scope() scope: WorkspaceScope,
        @CurrentUser() user: AuthUser,
        @Body() dto: CreateManualConnectionDto,
    ) {
        return this.connections.createManual(scope, user, dto);
    }

    @Get(':id')
    @ApiOperation({ summary: 'One connection; poll it for backfill progress' })
    @ApiEnvelope(ConnectionDto)
    @ApiResponse({ status: 404, description: CONNECTION_NOT_FOUND })
    get(@Scope() scope: WorkspaceScope, @Param('id', id) connectionId: string) {
        return this.connections.get(scope, connectionId);
    }

    @Patch(':id')
    @Can('connection.manage')
    @ApiOperation({ summary: 'Pause or resume syncing' })
    @ApiEnvelope(ConnectionDto)
    @ApiResponse({ status: 409, description: STATUS_CHANGE_REFUSED })
    update(
        @Scope() scope: WorkspaceScope,
        @CurrentUser() user: AuthUser,
        @Param('id', id) connectionId: string,
        @Body() dto: UpdateConnectionDto,
    ) {
        return this.connections.setPaused(
            scope,
            user,
            connectionId,
            dto.paused,
        );
    }

    @Delete(':id')
    @Can('connection.manage')
    @HttpCode(HttpStatus.NO_CONTENT)
    @ApiOperation({
        summary: 'Disconnect; data is deleted after the 30-day recovery window',
    })
    @ApiResponse({ status: 204, description: 'Disconnected' })
    async remove(
        @Scope() scope: WorkspaceScope,
        @CurrentUser() user: AuthUser,
        @Param('id', id) connectionId: string,
    ) {
        await this.connections.disconnect(scope, user, connectionId);
    }

    @Post(':id/sync')
    @Can('connection.resync')
    @HttpCode(HttpStatus.ACCEPTED)
    @ApiOperation({
        summary: 'Request a re-sync; returns the open run if one is running',
    })
    @ApiEnvelope(SyncRunDto, { status: 202 })
    @ApiResponse({ status: 429, description: RESYNC_TOO_SOON })
    resync(
        @Scope() scope: WorkspaceScope,
        @CurrentUser() user: AuthUser,
        @Param('id', id) connectionId: string,
    ) {
        return this.connections.resync(scope, user, connectionId);
    }

    @Post(':id/reconnect')
    @HttpCode(HttpStatus.OK)
    @ApiOperation({
        summary:
            'Finish reconnecting with a granted authorisation; history is kept',
    })
    @ApiEnvelope(ConnectionDto)
    @ApiResponse({ status: 403, description: RECONNECT_NOT_PERMITTED })
    reconnect(
        @Scope() scope: WorkspaceScope,
        @CurrentUser() user: AuthUser,
        @Param('id', id) connectionId: string,
        @Body() dto: ReconnectDto,
    ) {
        return this.connections.reconnect(scope, user, connectionId, dto);
    }

    @Post(':id/spend-imports')
    @Can('connection.create')
    @ApiOperation({
        summary:
            'Import a spend CSV to a manual connection; all or nothing, dryRun validates only',
    })
    @ApiConsumes(CSV_CONTENT_TYPE)
    @ApiBody({ schema: { type: 'string' } })
    @ApiEnvelope(SpendImportResultDto, { status: 201 })
    @ApiResponse({ status: 422, description: IMPORT_INVALID })
    importSpend(
        @Scope() scope: WorkspaceScope,
        @CurrentUser() user: AuthUser,
        @Param('id', id) connectionId: string,
        @Query() query: SpendImportQueryDto,
        @Body() csv: unknown,
    ) {
        return this.spend.importFile(scope, user, connectionId, query, csv);
    }

    @Get(':id/spend-imports')
    @ApiOperation({ summary: 'Files imported to this connection' })
    @ApiEnvelope(SpendImportDto, { isArray: true })
    imports(
        @Scope() scope: WorkspaceScope,
        @Param('id', id) connectionId: string,
    ) {
        return this.spend.listImports(scope, connectionId);
    }
}
