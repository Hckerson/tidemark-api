import type { Connection } from 'generated/prisma/client';
import { ConnectionProvider, ConnectionStatus } from 'generated/prisma/enums';
import {
    ConnectorErrorCode,
    DELAYED_AFTER_MS,
} from '@common/enums/connections';

const {
    CONNECTING,
    BACKFILLING,
    HEALTHY,
    PAUSED,
    EXPIRED,
    ERROR,
    DISCONNECTED,
} = ConnectionStatus;

export const DELAYED = 'DELAYED';

export const EFFECTIVE_STATUSES = [
    CONNECTING,
    BACKFILLING,
    HEALTHY,
    DELAYED,
    PAUSED,
    EXPIRED,
    ERROR,
    DISCONNECTED,
] as const;

export type EffectiveStatus = (typeof EFFECTIVE_STATUSES)[number];

export const TRANSITIONS: Record<
    ConnectionStatus,
    readonly ConnectionStatus[]
> = {
    CONNECTING: [BACKFILLING, HEALTHY, ERROR, DISCONNECTED],
    BACKFILLING: [HEALTHY, EXPIRED, ERROR, PAUSED, DISCONNECTED],
    HEALTHY: [EXPIRED, ERROR, PAUSED, DISCONNECTED],
    PAUSED: [HEALTHY, DISCONNECTED],
    EXPIRED: [BACKFILLING, DISCONNECTED],
    ERROR: [HEALTHY, BACKFILLING, DISCONNECTED],
    DISCONNECTED: [BACKFILLING],
};

export const canMove = (from: ConnectionStatus, to: ConnectionStatus) =>
    TRANSITIONS[from].includes(to);

export const sourcesOf = (to: ConnectionStatus): ConnectionStatus[] =>
    (Object.keys(TRANSITIONS) as ConnectionStatus[]).filter((from) =>
        canMove(from, to),
    );

export const STATUS_ON_FAILURE: Record<
    ConnectorErrorCode,
    ConnectionStatus | null
> = {
    [ConnectorErrorCode.AUTH_EXPIRED]: EXPIRED,
    [ConnectorErrorCode.PERMISSION]: ERROR,
    [ConnectorErrorCode.ACCOUNT_CLOSED]: ERROR,
    [ConnectorErrorCode.RATE_LIMITED]: null,
    [ConnectorErrorCode.TRANSIENT]: null,
};

export const effectiveStatus = (
    {
        status,
        provider,
        lastSucceededAt,
    }: Pick<Connection, 'status' | 'provider' | 'lastSucceededAt'>,
    now = new Date(),
): EffectiveStatus =>
    status === HEALTHY &&
    provider !== ConnectionProvider.CSV &&
    (!lastSucceededAt ||
        now.getTime() - lastSucceededAt.getTime() > DELAYED_AFTER_MS)
        ? DELAYED
        : status;
