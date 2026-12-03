import {
    Controller,
    HttpCode,
    HttpStatus,
    Param,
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
import {
    EMAIL_ALREADY_VERIFIED,
    VERIFY_LINK_INVALID,
} from '@common/enums/auth';
import {
    AUTH_THROTTLE_LIMIT,
    RECOVERY_THROTTLE_LIMIT,
    THROTTLE_TTL_MS,
} from '@common/enums/cache';
import { CurrentUser, JwtAuthGuard, type AuthUser } from '@common/security';
import { EmailVerificationDto } from './dto';
import { EmailVerificationService } from './email-verification.service';

@ApiTags('auth')
@Throttle({ default: { ttl: THROTTLE_TTL_MS, limit: AUTH_THROTTLE_LIMIT } })
@Controller('auth/verify-email')
export class EmailVerificationController {
    constructor(private readonly verification: EmailVerificationService) {}

    @Post('resend')
    @HttpCode(HttpStatus.ACCEPTED)
    @UseGuards(JwtAuthGuard)
    @ApiBearerAuth()
    @Throttle({
        default: { ttl: THROTTLE_TTL_MS, limit: RECOVERY_THROTTLE_LIMIT },
    })
    @ApiOperation({ summary: 'Send a new verification email' })
    @ApiResponse({ status: 202, description: 'Accepted' })
    @ApiResponse({ status: 409, description: EMAIL_ALREADY_VERIFIED })
    @ApiResponse({ status: 429, description: 'Too many requests' })
    async resend(@CurrentUser() user: AuthUser): Promise<void> {
        await this.verification.resend(user.id);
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
