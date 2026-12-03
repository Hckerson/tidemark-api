import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
    IsBoolean,
    IsNotEmpty,
    IsOptional,
    IsString,
    IsUUID,
    Matches,
    MaxLength,
} from 'class-validator';
import { DeliveryStatus } from 'generated/prisma/enums';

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
