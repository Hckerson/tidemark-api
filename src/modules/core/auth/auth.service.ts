import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { UserAccountStatus, UserRole } from 'generated/prisma/client';
import { PasswordUtil } from '@lib/password';
import type { AuthSession, JwtPayload } from '@common/security';
import { TokenRevocationService } from './token-revocation.service';
import { EmailVerificationService } from './email-verification.service';
import { UsersService } from '@core/users/users.service';
import type { AuthResponse } from './types/auth.types';
import { LoginDto, RegisterDto } from './dto';
import { Injectable, UnauthorizedException } from '@nestjs/common';

interface TokenSubject {
    id: string;
    email: string;
    role: UserRole;
    sessionVersion?: number;
}

@Injectable()
export class AuthService {
    constructor(
        private readonly jwtService: JwtService,
        private readonly usersService: UsersService,
        private readonly revocations: TokenRevocationService,
        private readonly verification: EmailVerificationService,
    ) {}

    async register(dto: RegisterDto): Promise<AuthResponse> {
        const { termsVersion, ...account } = dto;
        const user = await this.usersService.create(account, {
            status: UserAccountStatus.PENDING,
            termsVersion,
            termsAcceptedAt: new Date(),
        });
        this.verification.sendLater({ userId: user.id, email: user.email });
        return this.issue(user);
    }

    async login(dto: LoginDto): Promise<AuthResponse> {
        return this.issue(await this.authenticateUser(dto.email, dto.password));
    }

    issue(user: TokenSubject & { fullName: string }): AuthResponse {
        return {
            user: this.toAuthUser(user),
            accessToken: this.generateToken(user),
        };
    }

    async refresh(session: AuthSession): Promise<AuthResponse> {
        const holder = await this.usersService.findForSession(session.id);
        if (!holder) throw new UnauthorizedException();

        const renewed = this.issue(holder);
        await this.logout(session);
        return renewed;
    }

    async logoutEverywhere(session: AuthSession): Promise<void> {
        await this.usersService.revokeSessions(session, session.id);
    }

    async logout({ tokenId, expiresAt }: AuthSession): Promise<void> {
        await this.revocations.revoke(tokenId, expiresAt);
    }

    private toAuthUser(user: {
        id: string;
        fullName: string;
        email: string;
        role: UserRole;
    }) {
        return {
            id: user.id,
            name: user.fullName,
            email: user.email,
            role: user.role,
        };
    }

    private generateToken(user: TokenSubject): string {
        const payload: JwtPayload = {
            sub: user.id,
            email: user.email,
            role: user.role,
            ver: user.sessionVersion ?? 0,
        };
        return this.jwtService.sign(payload, { jwtid: randomUUID() });
    }

    private async authenticateUser(email: string, password: string) {
        const user = await this.usersService.findByEmail(email);
        if (!user) throw new UnauthorizedException('Invalid credentials');

        const passwordValid = await PasswordUtil.compare(
            password,
            user.passwordHash,
        );
        if (!passwordValid)
            throw new UnauthorizedException('Invalid credentials');

        return user;
    }
}
