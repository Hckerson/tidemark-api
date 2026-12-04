import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
    ArrayMaxSize,
    IsArray,
    IsBoolean,
    IsEnum,
    IsIn,
    IsInt,
    IsOptional,
    IsString,
    IsUUID,
    Matches,
    Max,
    Min,
} from 'class-validator';
import { AttributionModel, HomeView } from 'generated/prisma/enums';
import { SortBy, SortDirection } from '@common/dto';
import { SALE_SORTS, SortDir } from '@common/enums/page';
import {
    INGEST_BATCH_MAX,
    LOOKBACK_MAX_DAYS,
    LOOKBACK_MIN_DAYS,
    SALES_PAGE_DEFAULT,
    SALES_PAGE_MAX,
} from '@common/enums/attribution';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MESSAGE = 'Use YYYY-MM-DD';
const OVERVIEW_VARIANTS = [
    HomeView.MARKETER,
    HomeView.GROWTH_LEAD,
    HomeView.FINANCE,
    HomeView.EXECUTIVE,
] as const;

export class RangeQueryDto {
    @ApiProperty({ format: 'date', example: '2026-11-01' })
    @Matches(DAY, { message: DAY_MESSAGE })
    from: string;

    @ApiProperty({ format: 'date', example: '2026-11-30' })
    @Matches(DAY, { message: DAY_MESSAGE })
    to: string;
}

export class ModelRangeQueryDto extends RangeQueryDto {
    @ApiProperty({
        required: false,
        enum: AttributionModel,
        description: 'Defaults to the workspace default',
    })
    @IsOptional()
    @IsEnum(AttributionModel)
    model?: AttributionModel;
}

export class SalesQueryDto extends ModelRangeQueryDto {
    @ApiProperty({ required: false })
    @IsOptional()
    @IsUUID()
    campaignId?: string;

    @ApiProperty({ required: false })
    @IsOptional()
    @IsString()
    cursor?: string;

    @ApiProperty({
        required: false,
        minimum: 1,
        maximum: SALES_PAGE_MAX,
        default: SALES_PAGE_DEFAULT,
    })
    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(1)
    @Max(SALES_PAGE_MAX)
    limit: number = SALES_PAGE_DEFAULT;

    @SortBy(SALE_SORTS, 'occurredAt')
    sort: (typeof SALE_SORTS)[number] = 'occurredAt';

    @SortDirection(SortDir.DESC)
    dir: SortDir = SortDir.DESC;
}

export class ModelsQueryDto extends RangeQueryDto {
    @ApiProperty({ enum: ['channel', 'campaign'], default: 'channel' })
    @IsOptional()
    @IsIn(['channel', 'campaign'])
    by: 'channel' | 'campaign' = 'channel';
}

export class OverviewQueryDto extends ModelRangeQueryDto {
    @ApiProperty({ enum: OVERVIEW_VARIANTS })
    @IsIn(OVERVIEW_VARIANTS)
    variant: (typeof OVERVIEW_VARIANTS)[number];
}

export class ReceiptQueryDto {
    @ApiProperty({ required: false, enum: AttributionModel })
    @IsOptional()
    @IsEnum(AttributionModel)
    model?: AttributionModel;
}

export class ImportQueryDto {
    @ApiProperty({
        required: false,
        default: false,
        description: 'Validate only; nothing is written',
    })
    @IsOptional()
    @Transform(({ value }) => value === true || value === 'true')
    @IsBoolean()
    dryRun: boolean = false;
}

export class AttributionSettingsDto {
    @ApiProperty({
        minimum: LOOKBACK_MIN_DAYS,
        maximum: LOOKBACK_MAX_DAYS,
        description: 'Lookback window in days (A24)',
    })
    @IsInt()
    @Min(LOOKBACK_MIN_DAYS)
    @Max(LOOKBACK_MAX_DAYS)
    lookbackDays: number;
}

export class SaleIngestDto {
    @ApiProperty({
        maxItems: INGEST_BATCH_MAX,
        description:
            'Each item: id, occurredAt, amount, currency, customer { email | id }, reference?, refundedAmount?',
    })
    @IsArray()
    @ArrayMaxSize(INGEST_BATCH_MAX)
    sales: unknown[];
}

export class TouchpointIngestDto {
    @ApiProperty({
        maxItems: INGEST_BATCH_MAX,
        description:
            'Each item: id, occurredAt, customer { email | id }, clickId?, clickIdKind?, utm { source, medium, campaign, content, term, id }?',
    })
    @IsArray()
    @ArrayMaxSize(INGEST_BATCH_MAX)
    touchpoints: unknown[];
}

export class RejectedItemDto {
    @ApiProperty()
    index: number;

    @ApiProperty({
        type: 'object',
        additionalProperties: { type: 'array', items: { type: 'string' } },
    })
    errors: Record<string, string[]>;
}

export class IngestResultDto {
    @ApiProperty()
    accepted: number;

    @ApiProperty()
    duplicates: number;

    @ApiProperty({ type: [RejectedItemDto] })
    rejected: RejectedItemDto[];
}

export class ImportResultDto {
    @ApiProperty()
    dryRun: boolean;

    @ApiProperty()
    rows: number;

    @ApiProperty()
    accepted: number;

    @ApiProperty()
    duplicates: number;
}

export class IngestKeyDto {
    @ApiProperty()
    id: string;

    @ApiProperty({ example: 'tmk_Ab12Cd34' })
    prefix: string;

    @ApiProperty({ format: 'date-time' })
    createdAt: string;

    @ApiProperty({ type: String, format: 'date-time', nullable: true })
    lastUsedAt: string | null;
}

export class CreatedIngestKeyDto extends IngestKeyDto {
    @ApiProperty({ description: 'Shown once; only its hash is stored' })
    key: string;
}

export class FreshnessDto {
    @ApiProperty({ type: String, format: 'date-time', nullable: true })
    lastSucceededAt: string | null;

    @ApiProperty({
        description: 'Every connection behind the figure is Healthy (BR28)',
    })
    allHealthy: boolean;
}

export class ReportContextDto {
    @ApiProperty({
        description:
            'False without a conversion source; credit is then null (BR06)',
    })
    deduplication: boolean;

    @ApiProperty({
        example: 'GBP',
        description: "The workspace's reporting currency (BR22)",
    })
    currency: string;

    @ApiProperty({
        description:
            "True when every figure is in `currency`, converted at each day's stored rate. False when some day had no rate within 7 days; those figures keep their own currency rows",
    })
    converted: boolean;

    @ApiProperty({ type: FreshnessDto })
    freshness: FreshnessDto;
}

export class NamedDto {
    @ApiProperty()
    id: string;

    @ApiProperty()
    name: string;
}

export class CreditedCampaignDto extends NamedDto {
    @ApiProperty()
    creditMinor: number;
}

export class SaleSummaryDto {
    @ApiProperty() id: string;
    @ApiProperty({ format: 'date-time' }) occurredAt: string;
    @ApiProperty() amountMinor: number;
    @ApiProperty() refundedMinor: number;
    @ApiProperty() currency: string;
    @ApiProperty({ type: NamedDto }) source: NamedDto;
    @ApiProperty({
        description: 'From the conversion source, so it earns credit',
    })
    credited: boolean;
    @ApiProperty({ type: NamedDto, nullable: true }) startedBy: NamedDto | null;
    @ApiProperty({ type: NamedDto, nullable: true }) closedBy: NamedDto | null;
    @ApiProperty() touches: number;
    @ApiProperty({ type: [CreditedCampaignDto] })
    campaigns: CreditedCampaignDto[];
}

export class SaleAmountsDto {
    @ApiProperty() currency: string;
    @ApiProperty({ description: 'Integer minor units' }) amountMinor: number;
    @ApiProperty() refundedMinor: number;
    @ApiProperty() netMinor: number;
}

export class SaleTotalsDto extends SaleAmountsDto {
    @ApiProperty({ description: 'Sales in the whole filtered set' })
    sales: number;
    @ApiProperty({
        description:
            "True when every amount converted into `currency` (the workspace's) at its day's stored rate",
    })
    converted: boolean;
    @ApiProperty({
        type: [SaleAmountsDto],
        description: 'Amounts with no stored rate, in their own currency',
    })
    unconverted: SaleAmountsDto[];
}

export class SalesPageDto extends ReportContextDto {
    @ApiProperty({ enum: AttributionModel }) model: AttributionModel;
    @ApiProperty({ type: [SaleSummaryDto] }) items: SaleSummaryDto[];
    @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
    @ApiProperty({ description: 'Sales in the whole filtered set (IC29)' })
    total: number;
    @ApiProperty({
        type: SaleTotalsDto,
        description: 'Over the whole filtered set, never one page (IC28)',
    })
    totals: SaleTotalsDto;
}

export class ReceiptTouchDto {
    @ApiProperty() touchpointId: string;
    @ApiProperty({ format: 'date-time' }) occurredAt: string;
    @ApiProperty({ enum: ['ONLY', 'FIRST', 'MIDDLE', 'LAST'] })
    position: string;
    @ApiProperty({ type: String, nullable: true }) channel: string | null;
    @ApiProperty({ type: NamedDto }) connection: NamedDto;
    @ApiProperty({ type: NamedDto }) campaign: NamedDto;
    @ApiProperty({ type: NamedDto, nullable: true }) ad: NamedDto | null;
    @ApiProperty({
        type: 'object',
        additionalProperties: { type: 'number' },
        description: 'Credit per model',
    })
    credit: Record<string, number>;
}

export class ReceiptDto {
    @ApiProperty() id: string;
    @ApiProperty({ format: 'date-time' }) occurredAt: string;
    @ApiProperty() amountMinor: number;
    @ApiProperty() refundedMinor: number;
    @ApiProperty() netMinor: number;
    @ApiProperty() currency: string;
    @ApiProperty({ type: String, nullable: true }) reference: string | null;
    @ApiProperty({ type: NamedDto }) source: NamedDto;
    @ApiProperty() credited: boolean;
    @ApiProperty({ description: 'No counted touch in the lookback window' })
    unattributed: boolean;
    @ApiProperty({ enum: AttributionModel }) model: AttributionModel;
    @ApiProperty({ enum: AttributionModel }) defaultModel: AttributionModel;
    @ApiProperty({ type: NamedDto, nullable: true }) startedBy: NamedDto | null;
    @ApiProperty({ type: NamedDto, nullable: true }) closedBy: NamedDto | null;
    @ApiProperty({ type: [ReceiptTouchDto] }) touches: ReceiptTouchDto[];
}

export class ModelRowDto {
    @ApiProperty({ description: 'Channel or campaign id' }) key: string;
    @ApiProperty() name: string;
    @ApiProperty() currency: string;
    @ApiProperty({
        type: 'object',
        additionalProperties: { type: 'number' },
        description: 'Credited minor units per model',
    })
    credit: Record<string, number>;
}

export class ModelsDto extends ReportContextDto {
    @ApiProperty({ enum: ['channel', 'campaign'], required: false })
    by?: string;
    @ApiProperty({ type: [ModelRowDto] }) rows: ModelRowDto[];
}

export class PlatformReconciliationDto {
    @ApiProperty() channel: string;
    @ApiProperty() currency: string;
    @ApiProperty() claimedConversions: number;
    @ApiProperty() claimedRevenueMinor: number;
    @ApiProperty({ type: Number, nullable: true }) creditedMinor: number | null;
}

export class ReconciliationTotalDto {
    @ApiProperty() currency: string;
    @ApiProperty() claimedRevenueMinor: number;
    @ApiProperty({ type: Number, nullable: true }) deduplicatedSalesMinor:
        number | null;
    @ApiProperty({
        type: Number,
        nullable: true,
        description: 'Claims minus de-duplicated sales',
    })
    overClaimedMinor: number | null;
}

export class ReconciliationDto extends ReportContextDto {
    @ApiProperty({ enum: AttributionModel }) model: AttributionModel;
    @ApiProperty({ type: [PlatformReconciliationDto] })
    platforms: PlatformReconciliationDto[];
    @ApiProperty({ type: [ReconciliationTotalDto] })
    totals: ReconciliationTotalDto[];
}

export class FiguresDto {
    @ApiProperty() currency: string;
    @ApiProperty() spendMinor: number;
    @ApiProperty({ type: Number, nullable: true }) creditedMinor: number | null;
    @ApiProperty({ required: false }) claimedRevenueMinor?: number;
    @ApiProperty({
        type: Number,
        nullable: true,
        description: 'Credited ÷ spend',
    })
    returnRatio: number | null;
    @ApiProperty({ required: false }) channel?: string;
    @ApiProperty({ required: false }) connectionId?: string;
    @ApiProperty({ required: false }) id?: string;
    @ApiProperty({ required: false }) name?: string;
}

export class RangeDto {
    @ApiProperty({ format: 'date' }) from: string;
    @ApiProperty({ format: 'date' }) to: string;
}

export class OverviewDto extends ReportContextDto {
    @ApiProperty({ enum: OVERVIEW_VARIANTS }) variant: HomeView;
    @ApiProperty({ enum: AttributionModel }) model: AttributionModel;
    @ApiProperty({ type: RangeDto }) range: RangeDto;
    @ApiProperty({ type: RangeDto }) prior: RangeDto;
    @ApiProperty({ type: [FiguresDto] }) totals: FiguresDto[];
    @ApiProperty({ type: [FiguresDto] }) priorTotals: FiguresDto[];
    @ApiProperty({ type: String, nullable: true, description: 'Null until S6' })
    pacing: string | null;
    @ApiProperty({ type: Number, nullable: true, description: 'Null until S6' })
    activeAlerts: number | null;
    @ApiProperty({
        type: [FiguresDto],
        required: false,
        description: 'Growth lead and Finance',
    })
    channels?: FiguresDto[];
    @ApiProperty({ required: false, description: 'Growth lead' })
    connectionsNotHealthy?: number;
    @ApiProperty({
        type: [FiguresDto],
        required: false,
        description: 'Marketer',
    })
    campaigns?: FiguresDto[];
    @ApiProperty({
        type: [FiguresDto],
        required: false,
        description: 'Finance',
    })
    connections?: FiguresDto[];
}
