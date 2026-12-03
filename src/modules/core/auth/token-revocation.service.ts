import { Injectable } from '@nestjs/common';
import { CacheService } from '@common/cache/cache.service';
import { REVOKED_TOKEN_KEY_PREFIX } from '@common/enums/cache';

const MIN_TTL_SECONDS = 1;

const keyOf = (tokenId: string) => `${REVOKED_TOKEN_KEY_PREFIX}${tokenId}`;

@Injectable()
export class TokenRevocationService {
    constructor(private readonly cache: CacheService) {}

    async revoke(tokenId: string, expiresAt: number): Promise<void> {
        const remaining = expiresAt - Math.floor(Date.now() / 1000);
        await this.cache.setJson(
            keyOf(tokenId),
            true,
            Math.max(remaining, MIN_TTL_SECONDS),
        );
    }

    async isRevoked(tokenId: string): Promise<boolean> {
        return (await this.cache.getJson<boolean>(keyOf(tokenId))) === true;
    }
}
