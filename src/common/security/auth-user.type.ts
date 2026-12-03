import { UserRole } from 'generated/prisma/enums';

export interface JwtPayload {
    email: string;
    sub: string;
    role: UserRole;
    ver: number;
}

export interface AuthUser {
    id: string;
    name: string;
    email: string;
    role: UserRole;
}

export interface VerifiedJwt extends Omit<JwtPayload, 'ver'> {
    ver?: number;
    jti?: string;
    exp: number;
}

export interface AuthSession extends AuthUser {
    tokenId: string;
    expiresAt: number;
}
