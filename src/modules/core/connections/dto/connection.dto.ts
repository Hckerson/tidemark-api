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
import { PacingState } from '@common/enums/pacing';

const NAME_MAX_LENGTH = 120;
const MANUAL_PROVIDERS = [
    ConnectionProvider.CSV,
    ConnectionProvider.INGEST_API,
] as const;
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
        enum: MANUAL_PROVIDERS,
        default: ConnectionProvider.CSV,
        description:
            'CSV files, or INGEST_API (sale sources only) fed by ingest keys',
    })
    @IsOptional()
    @IsIn(MANUAL_PROVIDERS)
    provider: (typeof MANUAL_PROVIDERS)[number] = ConnectionProvider.CSV;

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

    @ApiProperty({
        type: String,
        format: 'date-time',
        nullable: true,
        description: 'Null while queued',
    })
    startedAt: string | null;

    @ApiProperty({
        type: Number,
        nullable: true,
        minimum: 0,
        maximum: 1,
        description: 'daysDone ÷ daysTotal; null when the run has no days',
    })
    progress: number | null;

    @ApiProperty({
        type: String,
        format: 'date',
        nullable: true,
        description:
            'Runs fetch newest days first, so data is complete from this day to the run end; null before the first window lands',
    })
    coveredFrom: string | null;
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

    @ApiProperty({
        type: String,
        format: 'date',
        nullable: true,
        description:
            'IC08: the earliest day with spend or sales; null before any data',
    })
    dataFrom: string | null;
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
        description:
            'True when any live connection is Expired or in Error and needs someone to act',
    })
    hasFailure: boolean;

    @ApiProperty({
        enum: PacingState,
        enumName: 'PacingState',
        nullable: true,
        description:
            'Overall pace (BR10): ON_PACE within tolerance, AHEAD or BEHIND outside it, OVER_BUDGET past the whole budget, NOT_STARTED, ENDED, DATA_DELAYED when a feeding connection is not Healthy, NO_TARGET for spend without a budget. Null until budgets exist (S5)',
    })
    pacing: PacingState | null;

    @ApiProperty({
        type: Number,
        nullable: true,
        description: 'Active alerts; null until S5',
    })
    activeAlerts: number | null;
}
