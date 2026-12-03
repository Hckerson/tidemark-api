import type { ConfigService } from '@nestjs/config';
import { CacheService } from '@common/cache/cache.service';
import type { ReadinessService } from '@common/observability/readiness.service';
import { TokenRevocationService } from './token-revocation.service';

const NOW = new Date('2026-12-02T12:00:00.000Z');
const nowSeconds = Math.floor(NOW.getTime() / 1000);

const createService = () => {
    const config = { get: () => undefined } as unknown as ConfigService;
    const readiness = { register: jest.fn() } as unknown as ReadinessService;
    return new TokenRevocationService(new CacheService(config, readiness));
};

describe('TokenRevocationService', () => {
    beforeEach(() => jest.useFakeTimers({ now: NOW }));
    afterEach(() => jest.useRealTimers());

    it('treats a token as live until it is revoked', async () => {
        const revocations = createService();

        expect(await revocations.isRevoked('jti-1')).toBe(false);
        await revocations.revoke('jti-1', nowSeconds + 60);
        expect(await revocations.isRevoked('jti-1')).toBe(true);
    });

    it('revokes only the named token, so other sessions stay signed in', async () => {
        const revocations = createService();

        await revocations.revoke('jti-1', nowSeconds + 60);
        expect(await revocations.isRevoked('jti-2')).toBe(false);
    });

    it('forgets the entry once the token would have expired anyway', async () => {
        const revocations = createService();

        await revocations.revoke('jti-1', nowSeconds + 60);
        jest.advanceTimersByTime(60_001);
        expect(await revocations.isRevoked('jti-1')).toBe(false);
    });

    it('still records a token revoked at its last second', async () => {
        const revocations = createService();

        await revocations.revoke('jti-1', nowSeconds - 5);
        expect(await revocations.isRevoked('jti-1')).toBe(true);
    });
});
