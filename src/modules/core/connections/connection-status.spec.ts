import { ConnectionProvider, ConnectionStatus } from 'generated/prisma/enums';
import {
    ConnectorErrorCode,
    DELAYED_AFTER_MS,
} from '@common/enums/connections';
import {
    canMove,
    DELAYED,
    effectiveStatus,
    STATUS_ON_FAILURE,
    TRANSITIONS,
} from './connection-status';
import { windowsOf } from './sync.executor';

const {
    CONNECTING,
    BACKFILLING,
    HEALTHY,
    PAUSED,
    EXPIRED,
    ERROR,
    DISCONNECTED,
} = ConnectionStatus;
const now = new Date('2026-12-03T12:00:00Z');
const ago = (ms: number) => new Date(now.getTime() - ms);

describe('connection states (BR09)', () => {
    it.each([
        [CONNECTING, BACKFILLING, true],
        [BACKFILLING, HEALTHY, true],
        [HEALTHY, PAUSED, true],
        [PAUSED, HEALTHY, true],
        [EXPIRED, BACKFILLING, true],
        [ERROR, HEALTHY, true],
        [DISCONNECTED, BACKFILLING, true],
        [EXPIRED, HEALTHY, false],
        [PAUSED, EXPIRED, false],
        [DISCONNECTED, HEALTHY, false],
        [HEALTHY, CONNECTING, false],
    ])('%s → %s is %s', (from, to, allowed) => {
        expect(canMove(from, to)).toBe(allowed);
    });

    it('lets every live state be disconnected', () => {
        for (const from of Object.keys(TRANSITIONS) as ConnectionStatus[]) {
            if (from !== DISCONNECTED)
                expect(canMove(from, DISCONNECTED)).toBe(true);
        }
    });

    it('maps provider failures to states, and retries the rest', () => {
        expect(STATUS_ON_FAILURE[ConnectorErrorCode.AUTH_EXPIRED]).toBe(
            EXPIRED,
        );
        expect(STATUS_ON_FAILURE[ConnectorErrorCode.PERMISSION]).toBe(ERROR);
        expect(STATUS_ON_FAILURE[ConnectorErrorCode.ACCOUNT_CLOSED]).toBe(
            ERROR,
        );
        expect(STATUS_ON_FAILURE[ConnectorErrorCode.RATE_LIMITED]).toBeNull();
        expect(STATUS_ON_FAILURE[ConnectorErrorCode.TRANSIENT]).toBeNull();
    });
});

describe('Delayed is computed on read (A16)', () => {
    const healthy = (
        lastSucceededAt: Date | null,
        provider: ConnectionProvider = ConnectionProvider.SANDBOX,
    ) => ({
        status: HEALTHY,
        provider,
        lastSucceededAt,
    });

    it('stays Healthy at exactly six hours', () => {
        expect(effectiveStatus(healthy(ago(DELAYED_AFTER_MS)), now)).toBe(
            HEALTHY,
        );
    });

    it('turns Delayed just past six hours', () => {
        expect(effectiveStatus(healthy(ago(DELAYED_AFTER_MS + 1)), now)).toBe(
            DELAYED,
        );
    });

    it('never delays a manual connection (decision 8)', () => {
        expect(
            effectiveStatus(
                healthy(ago(30 * DELAYED_AFTER_MS), ConnectionProvider.CSV),
                now,
            ),
        ).toBe(HEALTHY);
    });

    it('leaves other states as stored', () => {
        expect(effectiveStatus({ ...healthy(null), status: PAUSED }, now)).toBe(
            PAUSED,
        );
    });
});

describe('backfill windows', () => {
    it('walks back from the newest day in 30-day windows and covers every day once', () => {
        const windows = windowsOf({ from: '2026-01-01', to: '2026-03-15' });
        expect(windows[0]).toEqual({ from: '2026-02-14', to: '2026-03-15' });
        expect(windows.at(-1)?.from).toBe('2026-01-01');
        expect(windows).toHaveLength(3);
    });
});
