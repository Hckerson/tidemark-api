import {
    Body,
    Controller,
    HttpCode,
    HttpStatus,
    Post,
    UseGuards,
} from '@nestjs/common';
import {
    ApiBearerAuth,
    ApiOperation,
    ApiResponse,
    ApiTags,
} from '@nestjs/swagger';
import { ApiEnvelope } from '@common/decorators/api-envelope.decorator';
import { INGEST_KEY_INVALID } from '@common/enums/attribution';
import { IngestResultDto, SaleIngestDto, TouchpointIngestDto } from './dto';
import { Ingest, IngestKeyGuard, type IngestScope } from './ingest-key.guard';
import { IngestService } from './ingest.service';

@ApiTags('ingest')
@ApiBearerAuth()
@ApiResponse({ status: 401, description: INGEST_KEY_INVALID })
@UseGuards(IngestKeyGuard)
@Controller('ingest')
export class IngestController {
    constructor(private readonly ingest: IngestService) {}

    @Post('sales')
    @HttpCode(HttpStatus.ACCEPTED)
    @ApiOperation({
        summary:
            'Send up to 1,000 sales; idempotent on id, invalid items reported by index',
    })
    @ApiEnvelope(IngestResultDto, { status: 202 })
    sales(@Ingest() scope: IngestScope, @Body() dto: SaleIngestDto) {
        return this.ingest.ingestSales(
            scope.workspace,
            scope.connection,
            dto.sales,
        );
    }

    @Post('touchpoints')
    @HttpCode(HttpStatus.ACCEPTED)
    @ApiOperation({
        summary: 'Send up to 1,000 ad touchpoints; idempotent on id',
    })
    @ApiEnvelope(IngestResultDto, { status: 202 })
    touchpoints(
        @Ingest() scope: IngestScope,
        @Body() dto: TouchpointIngestDto,
    ) {
        return this.ingest.ingestTouchpoints(scope.workspace, dto.touchpoints);
    }
}
