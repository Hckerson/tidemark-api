import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
    IsBoolean,
    IsEnum,
    IsInt,
    IsNotEmpty,
    IsOptional,
    IsString,
    IsUUID,
    Matches,
    Max,
    MaxLength,
    Min,
} from 'class-validator';
import { AttributionModel, DeliveryStatus } from 'generated/prisma/enums';
import { SortBy, SortDirection } from '@common/dto';
import {
    CAMPAIGN_SORTS,
    DEFAULT_PAGE_SIZE,
    MAX_PAGE_SIZE,
    SortDir,
} from '@common/enums/page';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MESSAGE = 'Use YYYY-MM-DD';
const FILENAME_MAX_LENGTH = 200;

export class SpendImportQueryDto {
    @ApiProperty({
        example: 'meta-november.csv',
        maxLength: FILENAME_MAX_LENGTH,
    })
    @IsString()
    @IsNotEmpty()
    @MaxLength(FILENAME_MAX_LENGTH)
    filename: string;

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

export class SpendImportDto {
    @ApiProperty()
    id: string;

    @ApiProperty()
    filename: string;

    @ApiProperty()
    rows: number;

    @ApiProperty()
    rowsUpserted: number;

    @ApiProperty()
    uploadedById: string;

    @ApiProperty({ format: 'date-time' })
    createdAt: string;
}

export class SpendImportResultDto {
    @ApiProperty()
    dryRun: boolean;

    @ApiProperty({
        description: 'This exact file was imported before; nothing changed',
    })
    duplicate: boolean;

    @ApiProperty()
    rows: number;

    @ApiProperty()
    campaigns: number;

    @ApiProperty({ type: String, format: 'date', nullable: true })
    from: string | null;

    @ApiProperty({ type: String, format: 'date', nullable: true })
    to: string | null;

    @ApiProperty({ type: SpendImportDto, nullable: true })
    import: SpendImportDto | null;
}

export class SpendQueryDto {
    @ApiProperty({ format: 'date', example: '2026-11-01' })
    @Matches(DAY, { message: DAY_MESSAGE })
    from: string;

    @ApiProperty({ format: 'date', example: '2026-11-30' })
    @Matches(DAY, { message: DAY_MESSAGE })
    to: string;

    @ApiProperty({ required: false })
    @IsOptional()
    @IsUUID()
    campaignId?: string;

    @ApiProperty({
        required: false,
        enum: AttributionModel,
        description:
            'Model for credited revenue; defaults to the workspace default',
    })
    @IsOptional()
    @IsEnum(AttributionModel)
    model?: AttributionModel;
}

export class CampaignsQueryDto extends SpendQueryDto {
    @SortBy(CAMPAIGN_SORTS, 'spendMinor')
    sort: (typeof CAMPAIGN_SORTS)[number] = 'spendMinor';

    @SortDirection(SortDir.DESC)
    dir: SortDir = SortDir.DESC;

    @ApiProperty({
        required: false,
        minimum: 1,
        maximum: MAX_PAGE_SIZE,
        default: DEFAULT_PAGE_SIZE,
    })
    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(1)
    @Max(MAX_PAGE_SIZE)
    limit: number = DEFAULT_PAGE_SIZE;

    @ApiProperty({
        required: false,
        description: 'nextCursor from the previous page',
    })
    @IsOptional()
    @IsString()
    cursor?: string;
}

export class CurrencyAmountsDto {
    @ApiProperty() currency: string;
    @ApiProperty({ description: 'Integer minor units' }) spendMinor: number;
    @ApiProperty({ type: Number, nullable: true }) creditedRevenueMinor:
        number | null;
}

export class CampaignTotalsDto extends CurrencyAmountsDto {
    @ApiProperty({
        description:
            "True when every amount converted into `currency` (the workspace's) at its day's stored rate",
    })
    converted: boolean;

    @ApiProperty() impressions: number;
    @ApiProperty() clicks: number;

    @ApiProperty({
        type: [CurrencyAmountsDto],
        description:
            'Amounts with no stored rate, left in their own currency; empty when converted',
    })
    unconverted: CurrencyAmountsDto[];
}

export class SpendTotalsDto {
    @ApiProperty({ description: 'Integer minor units of currency' })
    spendMinor: number;

    @ApiProperty()
    currency: string;

    @ApiProperty()
    impressions: number;

    @ApiProperty()
    clicks: number;
}

export class CampaignSpendDto extends SpendTotalsDto {
    @ApiProperty()
    id: string;

    @ApiProperty()
    connectionId: string;

    @ApiProperty()
    name: string;

    @ApiProperty({ enum: DeliveryStatus })
    status: DeliveryStatus;

    @ApiProperty({
        type: Number,
        nullable: true,
        description: 'Null without a conversion source (BR06)',
    })
    creditedRevenueMinor: number | null;

    @ApiProperty({
        type: Number,
        nullable: true,
        description: 'Credited ÷ spend',
    })
    returnRatio: number | null;
}

export class CampaignPageDto {
    @ApiProperty({ type: [CampaignSpendDto] }) items: CampaignSpendDto[];
    @ApiProperty({ description: 'Campaigns in the whole filtered set (IC29)' })
    total: number;
    @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
    @ApiProperty({
        type: CampaignTotalsDto,
        description: 'Over the whole filtered set, never one page (IC28)',
    })
    totals: CampaignTotalsDto;
}

export class AdSpendDto extends SpendTotalsDto {
    @ApiProperty()
    id: string;

    @ApiProperty()
    name: string;

    @ApiProperty({ enum: DeliveryStatus })
    status: DeliveryStatus;

    @ApiProperty()
    adGroupId: string;

    @ApiProperty()
    adGroupName: string;
}

export class CampaignDetailDto {
    @ApiProperty({ type: CampaignSpendDto })
    campaign: CampaignSpendDto;

    @ApiProperty({ type: [AdSpendDto] })
    ads: AdSpendDto[];
}

export class DailySpendDto extends SpendTotalsDto {
    @ApiProperty({ format: 'date' })
    date: string;
}
