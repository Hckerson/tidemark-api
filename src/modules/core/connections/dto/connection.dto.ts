import { ApiProperty } from '@nestjs/swagger';
import {
    ArrayMaxSize,
    ArrayNotEmpty,
    ArrayUnique,
    IsBoolean,
    IsEnum,
    IsIn,
    IsNotEmpty,
    IsOptional,
    IsString,
    IsUUID,
    MaxLength,
    ValidateIf,
} from 'class-validator';
import {
    AdChannel,
    ConnectionKind,
    ConnectionProvider,
    SyncKind,
    SyncStatus,
} from 'generated/prisma/enums';
import {
    BACKFILL_CHOICES_DAYS,
    ConsentOutcome,
    HISTORY_WINDOW_DAYS,
} from '@common/enums/connections';
import { IsCurrency, IsTimeZone } from '@core/workspaces/dto/validators';
import { EFFECTIVE_STATUSES, type EffectiveStatus } from '../connection-status';

const NAME_MAX_LENGTH = 120;
const ACCOUNTS_MAX = 50;

export class StartAuthorisationDto {
    @ApiProperty({ enum: ConnectionProvider })
    @IsEnum(ConnectionProvider)
    provider: ConnectionProvider;

    @ApiProperty({
        required: false,
        enum: BACKFILL_CHOICES_DAYS,
        default: HISTORY_WINDOW_DAYS,
        description: 'Days of history to import, capped by the provider',
    })
    @IsOptional()
    @IsIn(BACKFILL_CHOICES_DAYS)
    backfillDays: number = HISTORY_WINDOW_DAYS;

    @ApiProperty({
        required: false,
        description: 'Reconnect this Expired or Error connection',
    })
    @IsOptional()
    @IsUUID()
    connectionId?: string;
}

export class AuthorisationStartedDto {
    @ApiProperty()
    authorisationId: string;

    @ApiProperty({ description: 'Open this consent URL in a popup or tab' })
    url: string;

    @ApiProperty({ format: 'date-time' })
    expiresAt: string;
}

export class ScopeDto {
    @ApiProperty()
    scope: string;

    @ApiProperty({ description: 'What Tidemark cannot do without it' })
    reason: string;
}

export class AuthorisationDto {
    @ApiProperty()
    id: string;

    @ApiProperty({ enum: ConnectionProvider })
    provider: ConnectionProvider;

    @ApiProperty({ enum: ConsentOutcome })
    outcome: ConsentOutcome;

    @ApiProperty({ type: [ScopeDto] })
    missingScopes: ScopeDto[];

    @ApiProperty({ type: String, nullable: true })
    connectionId: string | null;

    @ApiProperty()
    backfillDays: number;

    @ApiProperty({ format: 'date-time' })
    expiresAt: string;
}

export class ProviderAccountDto {
    @ApiProperty()
    externalId: string;

    @ApiProperty()
    name: string;

    @ApiProperty()
    currency: string;

    @ApiProperty()
    timezone: string;

    @ApiProperty({ description: 'Already connected in this workspace' })
    alreadyConnected: boolean;
}

export class ConnectAccountsDto {
    @ApiProperty()
    @IsUUID()
    authorisationId: string;

    @ApiProperty({ type: [String] })
    @ArrayNotEmpty()
    @ArrayUnique()
    @ArrayMaxSize(ACCOUNTS_MAX)
    @IsString({ each: true })
    accountIds: string[];
}

export class ReconnectDto {
    @ApiProperty()
    @IsUUID()
    authorisationId: string;
}

export class CreateManualConnectionDto {
    @ApiProperty({ enum: ConnectionKind })
    @IsEnum(ConnectionKind)
    kind: ConnectionKind;

    @ApiProperty({
        required: false,
        enum: AdChannel,
        description: 'Ad accounts only; defaults to OTHER',
    })
    @IsOptional()
    @IsEnum(AdChannel)
    channel?: AdChannel;

    @ApiProperty({ example: 'Meta Ads (manual)', maxLength: NAME_MAX_LENGTH })
    @IsString()
    @IsNotEmpty()
    @MaxLength(NAME_MAX_LENGTH)
    name: string;

    @ApiProperty({ example: 'GBP' })
    @IsCurrency()
    currency: string;

    @ApiProperty({ example: 'Europe/London' })
    @IsTimeZone()
    timezone: string;
}

export class UpdateConnectionDto {
    @ApiProperty({ description: 'Pause or resume syncing' })
    @IsBoolean()
    paused: boolean;
}

export class ConversionSourceDto {
    @ApiProperty({
        type: String,
        nullable: true,
        description:
            'A sale source connection, or null to turn de-duplication off',
    })
    @ValidateIf((_, value) => value !== null)
    @IsUUID()
    connectionId: string | null;
}

export class ActivityDto {
    @ApiProperty()
    runId: string;

    @ApiProperty({ enum: SyncKind })
    kind: SyncKind;

    @ApiProperty()
    daysDone: number;

    @ApiProperty()
    daysTotal: number;
}

export class PersonDto {
    @ApiProperty()
    id: string;

    @ApiProperty()
    fullName: string;
}

export class ConnectionDto {
    @ApiProperty()
    id: string;

    @ApiProperty({ enum: ConnectionKind })
    kind: ConnectionKind;

    @ApiProperty({ enum: ConnectionProvider })
    provider: ConnectionProvider;

    @ApiProperty({ enum: AdChannel, nullable: true })
    channel: AdChannel | null;

    @ApiProperty()
    externalAccountId: string;

    @ApiProperty()
    name: string;

    @ApiProperty()
    currency: string;

    @ApiProperty()
    timezone: string;

    @ApiProperty({
        enum: EFFECTIVE_STATUSES,
        description:
            'BR09 states; DELAYED is computed when no sync has succeeded for 6 hours',
    })
    status: EffectiveStatus;

    @ApiProperty({ type: String, nullable: true })
    statusReason: string | null;

    @ApiProperty({
        type: ActivityDto,
        nullable: true,
        description: 'A sync in progress is an activity, not a status',
    })
    activity: ActivityDto | null;

    @ApiProperty()
    isConversionSource: boolean;

    @ApiProperty({ type: PersonDto })
    createdBy: PersonDto;

    @ApiProperty({ format: 'date-time' })
    createdAt: string;

    @ApiProperty({ type: String, format: 'date-time', nullable: true })
    lastSucceededAt: string | null;

    @ApiProperty({ type: String, format: 'date', nullable: true })
    backfillFrom: string | null;

    @ApiProperty({
        type: String,
        format: 'date-time',
        nullable: true,
        description: 'Disconnected only: when its data is deleted (BR19)',
    })
    purgeAfter: string | null;
}

export class SyncRunDto {
    @ApiProperty()
    id: string;

    @ApiProperty({ enum: SyncKind })
    kind: SyncKind;

    @ApiProperty({ enum: SyncStatus })
    status: SyncStatus;

    @ApiProperty({ format: 'date' })
    from: string;

    @ApiProperty({ format: 'date' })
    to: string;

    @ApiProperty()
    daysDone: number;

    @ApiProperty()
    daysTotal: number;

    @ApiProperty({ format: 'date-time' })
    createdAt: string;
}

export class ConnectionProviderDto {
    @ApiProperty({ enum: ConnectionProvider })
    provider: ConnectionProvider;

    @ApiProperty()
    label: string;

    @ApiProperty({ enum: ConnectionKind, isArray: true })
    kinds: ConnectionKind[];

    @ApiProperty({ enum: AdChannel, nullable: true })
    channel: AdChannel | null;

    @ApiProperty({ enum: ['OAUTH', 'NONE'] })
    consent: 'OAUTH' | 'NONE';

    @ApiProperty({ type: [ScopeDto] })
    scopes: ScopeDto[];

    @ApiProperty()
    maxBackfillDays: number;
}

export class WorkspaceHealthDto {
    @ApiProperty()
    slug: string;

    @ApiProperty()
    name: string;

    @ApiProperty({ description: 'Connections in any state other than Healthy' })
    connectionsNotHealthy: number;

    @ApiProperty({ type: String, format: 'date-time', nullable: true })
    lastDataAt: string | null;

    @ApiProperty({
        type: String,
        nullable: true,
        description: 'Overall pacing state; null until S5',
    })
    pacing: string | null;

    @ApiProperty({
        type: Number,
        nullable: true,
        description: 'Active alerts; null until S5',
    })
    activeAlerts: number | null;
}
