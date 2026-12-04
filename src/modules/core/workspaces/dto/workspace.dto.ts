import { ApiProperty } from '@nestjs/swagger';
import {
    IsEnum,
    IsInt,
    IsNotEmpty,
    IsOptional,
    IsString,
    Max,
    MaxLength,
    Min,
} from 'class-validator';
import {
    AttributionModel,
    HomeView,
    WorkspaceRole,
} from 'generated/prisma/enums';
import {
    PACE_TOLERANCE_MAX_PCT,
    SLUG_MAX_LENGTH,
    SLUG_MIN_LENGTH,
} from '@common/enums/workspace';
import { IsCurrency, IsTimeZone, IsWorkspaceSlug } from './validators';

const NAME_MAX_LENGTH = 80;

const SLUG_QUERY_MAX_LENGTH = 200;

export class CreateWorkspaceDto {
    @ApiProperty({ example: 'Acme Ltd', maxLength: NAME_MAX_LENGTH })
    @IsString()
    @IsNotEmpty()
    @MaxLength(NAME_MAX_LENGTH)
    name: string;

    @ApiProperty({
        required: false,
        example: 'acme',
        minLength: SLUG_MIN_LENGTH,
        maxLength: SLUG_MAX_LENGTH,
    })
    @IsOptional()
    @IsWorkspaceSlug()
    slug?: string;

    @ApiProperty({ required: false, example: 'GBP' })
    @IsOptional()
    @IsCurrency()
    currency?: string;

    @ApiProperty({ required: false, example: 'Europe/London' })
    @IsOptional()
    @IsTimeZone()
    timezone?: string;
}

export class UpdateWorkspaceDto {
    @ApiProperty({ required: false, maxLength: NAME_MAX_LENGTH })
    @IsOptional()
    @IsString()
    @IsNotEmpty()
    @MaxLength(NAME_MAX_LENGTH)
    name?: string;

    @ApiProperty({ required: false })
    @IsOptional()
    @IsWorkspaceSlug()
    slug?: string;

    @ApiProperty({ required: false })
    @IsOptional()
    @IsCurrency()
    currency?: string;

    @ApiProperty({ required: false })
    @IsOptional()
    @IsTimeZone()
    timezone?: string;

    @ApiProperty({
        required: false,
        minimum: 0,
        maximum: PACE_TOLERANCE_MAX_PCT,
    })
    @IsOptional()
    @IsInt()
    @Min(0)
    @Max(PACE_TOLERANCE_MAX_PCT)
    paceTolerancePct?: number;

    @ApiProperty({ required: false, enum: AttributionModel })
    @IsOptional()
    @IsEnum(AttributionModel)
    defaultModel?: AttributionModel;
}

export class WorkspaceDto {
    @ApiProperty()
    id: string;

    @ApiProperty()
    name: string;

    @ApiProperty()
    slug: string;

    @ApiProperty()
    currency: string;

    @ApiProperty()
    timezone: string;

    @ApiProperty()
    paceTolerancePct: number;

    @ApiProperty({ enum: AttributionModel })
    defaultModel: AttributionModel;

    @ApiProperty()
    ownerId: string;

    @ApiProperty({ format: 'date-time' })
    createdAt: string;

    @ApiProperty({ type: String, nullable: true })
    conversionSourceId: string | null;

    @ApiProperty({
        description:
            'True when a conversion source is set; otherwise only platform-claimed conversions are reported (BR06)',
    })
    deduplication: boolean;
}

export class MyWorkspaceDto {
    @ApiProperty({ type: WorkspaceDto })
    workspace: WorkspaceDto;

    @ApiProperty({ enum: WorkspaceRole })
    role: WorkspaceRole;

    @ApiProperty({ enum: HomeView })
    homeView: HomeView;
}

export class StaffAccessQueryDto {
    @ApiProperty({ minLength: 3, maxLength: 500 })
    @IsString()
    @MaxLength(500)
    @IsNotEmpty()
    reason: string;
}

export class SlugAvailabilityQueryDto {
    @ApiProperty({ example: 'acme', maxLength: SLUG_QUERY_MAX_LENGTH })
    @IsString()
    @MaxLength(SLUG_QUERY_MAX_LENGTH)
    slug: string;
}

export class SlugAvailabilityDto {
    @ApiProperty()
    available: boolean;

    @ApiProperty({
        type: String,
        nullable: true,
        example: 'acme-k3x9q2',
        description:
            'A free slug near the one asked for; null when it is available',
    })
    suggestion: string | null;
}

export class WorkspaceDetailDto extends MyWorkspaceDto {
    @ApiProperty({
        type: String,
        format: 'date',
        nullable: true,
        description:
            'IC08: the earliest day with spend or sales across live connections; null before any data',
    })
    dataFrom: string | null;
}

export class RestorableWorkspaceDto extends WorkspaceDto {
    @ApiProperty({ format: 'date-time' })
    deletedAt: string;

    @ApiProperty({
        format: 'date-time',
        description: 'BR19: after this the workspace is purged',
    })
    restorableUntil: string;
}
