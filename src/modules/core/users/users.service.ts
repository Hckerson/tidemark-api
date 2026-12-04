import {
    ConflictException,
    ForbiddenException,
    Injectable,
    NotFoundException,
} from '@nestjs/common';
import { UserRepo } from '@common/repos/user.repo';
import { CacheService } from '@common/cache/cache.service';
import { STATS_CACHE_VERSION_KEY } from '@common/enums/cache';
import { RepoError } from '@common/errors/repo.error';
import type { UsersQueryDto } from './dto';
import {
    ADMIN_ONLY_FIELDS,
    OWN_PROFILE_ONLY,
    OWN_PROFILE_READ_ONLY,
    USER_EXISTS,
    USER_NOT_FOUND,
} from '@common/enums/auth';
import { RECORD_NOT_FOUND, UNIQUE_VIOLATION } from '@common/enums/prisma';
import { User } from 'generated/prisma/client';
import { UserAccountStatus, UserRole } from 'generated/prisma/enums';
import type { AuthUser } from '@common/security';
import { PasswordUtil } from '@lib/password';
import { AUDIT_ACTIONS, AUDIT_TARGETS } from '@core/audit/audit-actions';
import { actorOf, AuditService } from '@core/audit/audit.service';
import {
    CreateUserDto,
    sessionUserSelect,
    UpdateUserDto,
    userSelect,
    type SessionUser,
    type UserResponse,
} from './dto';

const translateRepoError = (error: unknown): never => {
    if (error instanceof RepoError && error.hasPrismaCode(UNIQUE_VIOLATION)) {
        throw new ConflictException(USER_EXISTS);
    }
    if (error instanceof RepoError && error.hasPrismaCode(RECORD_NOT_FOUND)) {
        throw new NotFoundException(USER_NOT_FOUND);
    }
    throw error;
};

@Injectable()
export class UsersService {
    constructor(
        private readonly userRepo: UserRepo,
        private readonly cache: CacheService,
        private readonly audit: AuditService,
    ) {}

    async create(
        dto: CreateUserDto,
        extra: Partial<
            Pick<User, 'status' | 'termsVersion' | 'termsAcceptedAt'>
        > = {},
    ): Promise<UserResponse> {
        const { password, ...rest } = dto;
        const passwordHash = await PasswordUtil.hash(password);
        const created = await this.userRepo
            .create({
                data: { ...rest, ...extra, passwordHash },
                select: userSelect,
            })
            .catch(translateRepoError);
        await this.cache.incr(STATS_CACHE_VERSION_KEY);
        return created;
    }

    async findAll(page: UsersQueryDto): Promise<UserResponse[]> {
        return this.userRepo.findMany({
            select: userSelect,
            orderBy: [{ [page.sort]: page.dir }, { id: page.dir }],
            take: page.limit,
            skip: page.offset,
        });
    }

    async findById(id: string): Promise<UserResponse | null> {
        return this.userRepo.findUnique({ where: { id }, select: userSelect });
    }

    async findForSession(id: string): Promise<SessionUser | null> {
        return this.userRepo.findUnique({
            where: { id },
            select: sessionUserSelect,
        });
    }

    async resetPassword(
        { id, sessionVersion }: SessionUser,
        password: string,
    ): Promise<SessionUser> {
        return this.userRepo
            .update({
                where: { id },
                data: {
                    passwordHash: await PasswordUtil.hash(password),
                    sessionVersion: sessionVersion + 1,
                },
                select: sessionUserSelect,
            })
            .catch(translateRepoError);
    }

    async changeUnverifiedEmail(
        id: string,
        email: string,
    ): Promise<SessionUser> {
        return this.userRepo
            .update({
                where: { id },
                data: { email },
                select: sessionUserSelect,
            })
            .catch(translateRepoError);
    }

    async markEmailVerified({ id, status }: SessionUser): Promise<SessionUser> {
        return this.userRepo
            .update({
                where: { id },
                data: {
                    emailVerifiedAt: new Date(),
                    status:
                        status === UserAccountStatus.PENDING
                            ? UserAccountStatus.ACTIVE
                            : undefined,
                },
                select: sessionUserSelect,
            })
            .catch(translateRepoError);
    }

    async findOne(id: string): Promise<UserResponse> {
        const user = await this.findById(id);
        if (!user) throw new NotFoundException(USER_NOT_FOUND);
        return user;
    }

    async findOneFor(caller: AuthUser, id: string): Promise<UserResponse> {
        if (caller.role !== UserRole.ADMIN && caller.id !== id) {
            throw new ForbiddenException(OWN_PROFILE_READ_ONLY);
        }
        return this.findOne(id);
    }

    async findByEmail(email: string): Promise<User | null> {
        return this.userRepo.findUnique({ where: { email } });
    }

    async update(
        caller: AuthUser,
        id: string,
        dto: UpdateUserDto,
    ): Promise<UserResponse> {
        this.assertMayUpdate(caller, id, dto);
        const { password, ...changes } = dto;
        const current = password ? await this.findForSession(id) : null;
        const updated = await this.userRepo
            .update({
                where: { id },
                data: {
                    ...changes,
                    passwordHash: password
                        ? await PasswordUtil.hash(password)
                        : undefined,
                    sessionVersion: current
                        ? current.sessionVersion + 1
                        : undefined,
                },
                select: userSelect,
            })
            .catch(translateRepoError);
        if (password) {
            await this.audit.record({
                action: AUDIT_ACTIONS.passwordChanged,
                actor: actorOf(caller),
                target: { type: AUDIT_TARGETS.user, id },
            });
        }
        return updated;
    }

    async revokeSessions(caller: AuthUser, id: string): Promise<void> {
        const current = await this.findForSession(id);
        if (!current) throw new NotFoundException(USER_NOT_FOUND);
        await this.userRepo
            .update({
                where: { id },
                data: { sessionVersion: current.sessionVersion + 1 },
                select: { id: true },
            })
            .catch(translateRepoError);
        await this.audit.record({
            action: AUDIT_ACTIONS.sessionsRevoked,
            actor: actorOf(caller),
            target: { type: AUDIT_TARGETS.user, id },
        });
    }

    async remove(id: string): Promise<UserResponse> {
        const deleted = await this.userRepo
            .delete({ where: { id }, select: userSelect })
            .catch(translateRepoError);
        await this.cache.incr(STATS_CACHE_VERSION_KEY);
        return deleted;
    }

    private assertMayUpdate(caller: AuthUser, id: string, dto: UpdateUserDto) {
        if (caller.role === UserRole.ADMIN) return;
        if (caller.id !== id) throw new ForbiddenException(OWN_PROFILE_ONLY);
        if (dto.role !== undefined || dto.status !== undefined) {
            throw new ForbiddenException(ADMIN_ONLY_FIELDS);
        }
    }
}
