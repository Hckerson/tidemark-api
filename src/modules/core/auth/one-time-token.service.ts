import { Injectable } from '@nestjs/common';
import { CacheService } from '@common/cache/cache.service';
import { hashToken, newToken } from '@lib/token';

const keyOf = (prefix: string, token: string) => `${prefix}${hashToken(token)}`;

@Injectable()
export class OneTimeTokenService {
    constructor(private readonly cache: CacheService) {}

    async issue<T>(prefix: string, value: T, ttlSeconds: number) {
        const token = newToken();
        await this.cache.setJson(keyOf(prefix, token), value, ttlSeconds);
        return token;
    }

    peek<T>(prefix: string, token: string): Promise<T | null> {
        return this.cache.getJson<T>(keyOf(prefix, token));
    }

    consume<T>(prefix: string, token: string): Promise<T | null> {
        return this.cache.take<T>(keyOf(prefix, token));
    }
}
