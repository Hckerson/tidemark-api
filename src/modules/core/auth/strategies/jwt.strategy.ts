import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { UsersService } from '@core/users/users.service';
import type { AuthSession, VerifiedJwt } from '@common/security';
import { TokenRevocationService } from '../token-revocation.service';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JWT_ALGORITHM, publicKeyFrom } from '@common/config/jwt-keys';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
    constructor(
        configService: ConfigService,
        private readonly usersService: UsersService,
        private readonly revocations: TokenRevocationService,
    ) {
        super({
            jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
            ignoreExpiration: false,
            secretOrKey: publicKeyFrom(configService),
            algorithms: [JWT_ALGORITHM],
        });
    }

    async validate({ sub, jti, exp, ver }: VerifiedJwt): Promise<AuthSession> {
        if (!jti || (await this.revocations.isRevoked(jti))) {
            throw new UnauthorizedException();
        }

        const user = await this.usersService.findForSession(sub);
        if (!user || user.sessionVersion !== (ver ?? 0)) {
            throw new UnauthorizedException();
        }
        return {
            id: user.id,
            role: user.role,
            email: user.email,
            name: user.fullName,
            tokenId: jti,
            expiresAt: exp,
        };
    }
}
