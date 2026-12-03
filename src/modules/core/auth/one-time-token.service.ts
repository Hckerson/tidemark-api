import { createHash, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { CacheService } from '@common/cache/cache.service';
import { ONE_TIME_TOKEN_BYTES } from '@common/enums/auth';

const keyOf = (prefix: string, token: string) =>
    `${prefix}${createHash('sha256').update(token).digest('hex')}`;

@Injectable()
export class OneTimeTokenService {
    constructor(private readonly cache: CacheService) {}

    async issue<T>(prefix: string, value: T, ttlSeconds: number) {
        const token = randomBytes(ONE_TIME_TOKEN_BYTES).toString('base64url');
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
