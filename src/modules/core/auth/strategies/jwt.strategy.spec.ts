import { generateKeyPairSync } from 'node:crypto';
import { UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { UserRole } from 'generated/prisma/enums';
import type { UsersService } from '@core/users/users.service';
import type { TokenRevocationService } from '../token-revocation.service';
import { JwtStrategy } from './jwt.strategy';

const { publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

const user = {
    id: 'usr_1',
    email: 'ada@example.com',
    fullName: 'Ada Lovelace',
    role: UserRole.USER,
    sessionVersion: 2,
};

const payload = {
    sub: user.id,
    email: user.email,
    role: user.role,
    jti: 'jti-1',
    exp: 2_000_000_000,
    ver: 2,
};

const createStrategy = (revoked: boolean) => {
    const config = { get: () => publicKey } as unknown as ConfigService;
    const findById = jest.fn().mockResolvedValue(user);
    const users = { findForSession: findById } as unknown as UsersService;
    const revocations = {
        isRevoked: jest.fn().mockResolvedValue(revoked),
    } as unknown as TokenRevocationService;
    return { strategy: new JwtStrategy(config, users, revocations), findById };
};

describe('JwtStrategy.validate', () => {
    it('returns the session with the token id and expiry', async () => {
        const { strategy } = createStrategy(false);

        await expect(strategy.validate(payload)).resolves.toEqual({
            id: user.id,
            email: user.email,
            name: user.fullName,
            role: user.role,
            tokenId: 'jti-1',
            expiresAt: payload.exp,
        });
    });

    it('refuses a revoked token without looking the user up', async () => {
        const { strategy, findById } = createStrategy(true);

        await expect(strategy.validate(payload)).rejects.toBeInstanceOf(
            UnauthorizedException,
        );
        expect(findById).not.toHaveBeenCalled();
    });

    it('refuses a token from before the last password reset', async () => {
        const { strategy } = createStrategy(false);

        await expect(
            strategy.validate({ ...payload, ver: 1 }),
        ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('refuses a token issued without an id, which could never be revoked', async () => {
        const { strategy } = createStrategy(false);

        await expect(
            strategy.validate({ ...payload, jti: undefined }),
        ).rejects.toBeInstanceOf(UnauthorizedException);
    });
});
