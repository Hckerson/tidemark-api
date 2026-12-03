import type { ConfigService } from '@nestjs/config';
import { CacheService } from '@common/cache/cache.service';
import type { ReadinessService } from '@common/observability/readiness.service';
import { OneTimeTokenService } from './one-time-token.service';

const createService = () => {
    const config = { get: () => undefined } as unknown as ConfigService;
    const readiness = { register: jest.fn() } as unknown as ReadinessService;
    const cache = new CacheService(config, readiness);
    return { tokens: new OneTimeTokenService(cache), cache };
};

describe('OneTimeTokenService', () => {
    it('hands out an unguessable token and stores only its hash', async () => {
        const { tokens, cache } = createService();
        const setJson = jest.spyOn(cache, 'setJson');

        const token = await tokens.issue('p:', { userId: 'u1' }, 60);

        expect(token).toMatch(/^[\w-]{43}$/);
        const [key] = setJson.mock.calls[0];
        expect(key).toMatch(/^p:[0-9a-f]{64}$/);
        expect(key).not.toContain(token);
    });

    it('lets a token be read before use but consumed only once', async () => {
        const { tokens } = createService();
        const token = await tokens.issue('p:', { userId: 'u1' }, 60);

        expect(await tokens.peek('p:', token)).toEqual({ userId: 'u1' });
        expect(await tokens.consume('p:', token)).toEqual({ userId: 'u1' });
        expect(await tokens.consume('p:', token)).toBeNull();
        expect(await tokens.peek('p:', token)).toBeNull();
    });

    it('keeps tokens of different purposes apart', async () => {
        const { tokens } = createService();
        const token = await tokens.issue('reset:', { userId: 'u1' }, 60);

        expect(await tokens.consume('verify:', token)).toBeNull();
    });
});
