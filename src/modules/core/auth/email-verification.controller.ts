import {
    Body,
    Controller,
    HttpCode,
    HttpStatus,
    Param,
    Patch,
    Post,
    UseGuards,
} from '@nestjs/common';
import {
    ApiBearerAuth,
    ApiOperation,
    ApiResponse,
    ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ApiEnvelope } from '@common/decorators/api-envelope.decorator';
import { ACCEPTED, AcceptedDto } from '@common/dto';
import {
    EMAIL_ALREADY_VERIFIED,
    EMAIL_CHANGE_UNVERIFIED_ONLY,
    VERIFY_LINK_INVALID,
} from '@common/enums/auth';
import {
    AUTH_THROTTLE_LIMIT,
    RECOVERY_THROTTLE_LIMIT,
    THROTTLE_TTL_MS,
} from '@common/enums/cache';
import { CurrentUser, JwtAuthGuard, type AuthUser } from '@common/security';
import { AuthResponseDto, ChangeEmailDto, EmailVerificationDto } from './dto';
import { AuthService } from './auth.service';
import { EmailVerificationService } from './email-verification.service';

@ApiTags('auth')
@Throttle({ default: { ttl: THROTTLE_TTL_MS, limit: AUTH_THROTTLE_LIMIT } })
@Controller('auth/verify-email')
export class EmailVerificationController {
    constructor(
        private readonly verification: EmailVerificationService,
        private readonly auth: AuthService,
    ) {}

    @Patch('address')
    @UseGuards(JwtAuthGuard)
    @ApiBearerAuth()
    @Throttle({
        default: { ttl: THROTTLE_TTL_MS, limit: RECOVERY_THROTTLE_LIMIT },
    })
    @ApiOperation({
        summary:
            'Correct a mistyped email before it is verified; sends a new link and returns a fresh session',
    })
    @ApiEnvelope(AuthResponseDto)
    @ApiResponse({ status: 409, description: EMAIL_CHANGE_UNVERIFIED_ONLY })
    @ApiResponse({ status: 429, description: 'Too many requests' })
    async changeAddress(
        @CurrentUser() user: AuthUser,
        @Body() dto: ChangeEmailDto,
    ) {
        return this.auth.issue(
            await this.verification.changeAddress(user, dto.email),
        );
    }

    @Post('resend')
    @HttpCode(HttpStatus.ACCEPTED)
    @UseGuards(JwtAuthGuard)
    @ApiBearerAuth()
    @Throttle({
        default: { ttl: THROTTLE_TTL_MS, limit: RECOVERY_THROTTLE_LIMIT },
    })
    @ApiOperation({ summary: 'Send a new verification email' })
    @ApiEnvelope(AcceptedDto, { status: 202 })
    @ApiResponse({ status: 409, description: EMAIL_ALREADY_VERIFIED })
    @ApiResponse({ status: 429, description: 'Too many requests' })
    async resend(@CurrentUser() user: AuthUser): Promise<AcceptedDto> {
        await this.verification.resend(user.id);
        return ACCEPTED;
    }

    @Post(':token')
    @HttpCode(HttpStatus.OK)
    @ApiOperation({ summary: 'Confirm an email address from its link' })
    @ApiEnvelope(EmailVerificationDto)
    @ApiResponse({ status: 410, description: VERIFY_LINK_INVALID })
    confirm(@Param('token') token: string) {
        return this.verification.confirm(token);
    }
}
