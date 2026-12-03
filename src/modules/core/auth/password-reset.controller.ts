import {
    Body,
    Controller,
    Get,
    HttpCode,
    HttpStatus,
    Param,
    Post,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ApiEnvelope } from '@common/decorators/api-envelope.decorator';
import { ACCEPTED, AcceptedDto } from '@common/dto';
import { RESET_LINK_INVALID } from '@common/enums/auth';
import {
    AUTH_THROTTLE_LIMIT,
    RECOVERY_THROTTLE_LIMIT,
    THROTTLE_TTL_MS,
} from '@common/enums/cache';
import {
    AuthResponseDto,
    PasswordResetConfirmDto,
    PasswordResetRequestDto,
    PasswordResetStatusDto,
} from './dto';
import { PasswordResetService } from './password-reset.service';

@ApiTags('auth')
@Throttle({ default: { ttl: THROTTLE_TTL_MS, limit: AUTH_THROTTLE_LIMIT } })
@Controller('auth/password-reset')
export class PasswordResetController {
    constructor(private readonly resets: PasswordResetService) {}

    @Post()
    @HttpCode(HttpStatus.ACCEPTED)
    @Throttle({
        default: { ttl: THROTTLE_TTL_MS, limit: RECOVERY_THROTTLE_LIMIT },
    })
    @ApiOperation({
        summary: 'Email a reset link if an account exists; always answers 202',
    })
    @ApiEnvelope(AcceptedDto, { status: 202 })
    @ApiResponse({ status: 429, description: 'Too many requests' })
    request(@Body() dto: PasswordResetRequestDto): AcceptedDto {
        this.resets.request(dto.email);
        return ACCEPTED;
    }

    @Get(':token')
    @ApiOperation({
        summary: 'Check a reset link before asking for a password',
    })
    @ApiEnvelope(PasswordResetStatusDto)
    @ApiResponse({ status: 410, description: RESET_LINK_INVALID })
    status(@Param('token') token: string) {
        return this.resets.status(token);
    }

    @Post(':token')
    @HttpCode(HttpStatus.OK)
    @ApiOperation({
        summary: 'Set a new password, end every other session, sign in',
    })
    @ApiEnvelope(AuthResponseDto)
    @ApiResponse({ status: 410, description: RESET_LINK_INVALID })
    confirm(
        @Param('token') token: string,
        @Body() dto: PasswordResetConfirmDto,
    ) {
        return this.resets.confirm(token, dto.password);
    }
}
