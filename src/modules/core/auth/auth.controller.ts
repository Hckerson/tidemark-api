import { AuthService } from './auth.service';
import { LoginDto, RegisterDto, AuthResponseDto } from './dto';
import {
    ApiTags,
    ApiResponse,
    ApiOperation,
    ApiBearerAuth,
} from '@nestjs/swagger';
import {
    Post,
    Body,
    HttpCode,
    Controller,
    HttpStatus,
    UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiEnvelope } from '@common/decorators/api-envelope.decorator';
import { AUTH_THROTTLE_LIMIT, THROTTLE_TTL_MS } from '@common/enums/cache';
import { CurrentUser, JwtAuthGuard, type AuthSession } from '@common/security';

@ApiTags('auth')
@Throttle({ default: { ttl: THROTTLE_TTL_MS, limit: AUTH_THROTTLE_LIMIT } })
@Controller('auth')
export class AuthController {
    constructor(private readonly authService: AuthService) {}

    @Post('register')
    @ApiOperation({ summary: 'Register a new user' })
    @ApiEnvelope(AuthResponseDto, { status: 201 })
    @ApiResponse({ status: 409, description: 'User already exists' })
    async register(@Body() dto: RegisterDto) {
        return this.authService.register(dto);
    }

    @Post('login')
    @HttpCode(HttpStatus.OK)
    @ApiOperation({ summary: 'Login and get JWT token' })
    @ApiEnvelope(AuthResponseDto)
    @ApiResponse({ status: 401, description: 'Invalid credentials' })
    async login(@Body() dto: LoginDto) {
        return this.authService.login(dto);
    }

    @Post('refresh')
    @HttpCode(HttpStatus.OK)
    @UseGuards(JwtAuthGuard)
    @ApiBearerAuth()
    @ApiOperation({
        summary:
            'Swap the calling token for a fresh one and revoke the old one',
    })
    @ApiEnvelope(AuthResponseDto)
    @ApiResponse({
        status: 401,
        description: 'Missing, invalid or revoked token',
    })
    async refresh(@CurrentUser() session: AuthSession) {
        return this.authService.refresh(session);
    }

    @Post('logout-all')
    @HttpCode(HttpStatus.NO_CONTENT)
    @UseGuards(JwtAuthGuard)
    @ApiBearerAuth()
    @ApiOperation({ summary: 'Sign out every session of the caller' })
    @ApiResponse({ status: 204, description: 'Every session ended' })
    @ApiResponse({
        status: 401,
        description: 'Missing, invalid or revoked token',
    })
    async logoutEverywhere(@CurrentUser() session: AuthSession): Promise<void> {
        await this.authService.logoutEverywhere(session);
    }

    @Post('logout')
    @HttpCode(HttpStatus.NO_CONTENT)
    @UseGuards(JwtAuthGuard)
    @ApiBearerAuth()
    @ApiOperation({ summary: 'Revoke the access token that made the call' })
    @ApiResponse({ status: 204, description: 'Token revoked' })
    @ApiResponse({
        status: 401,
        description: 'Missing, invalid or revoked token',
    })
    async logout(@CurrentUser() session: AuthSession): Promise<void> {
        await this.authService.logout(session);
    }
}
