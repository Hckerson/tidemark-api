import { IsEmail, IsString, MaxLength, MinLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '@common/enums/auth';

export class PasswordResetRequestDto {
    @ApiProperty({ example: 'john@example.com' })
    @IsEmail()
    email: string;
}

export class PasswordResetConfirmDto {
    @ApiProperty({
        minLength: PASSWORD_MIN_LENGTH,
        maxLength: PASSWORD_MAX_LENGTH,
    })
    @IsString()
    @MinLength(PASSWORD_MIN_LENGTH)
    @MaxLength(PASSWORD_MAX_LENGTH)
    password: string;
}

export class PasswordResetStatusDto {
    @ApiProperty({ format: 'date-time' })
    expiresAt: string;

    @ApiProperty({
        format: 'email',
        description: 'For the hidden username field password managers read',
    })
    email: string;
}
