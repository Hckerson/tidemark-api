import { ApiProperty } from '@nestjs/swagger';

export class EmailVerificationDto {
    @ApiProperty({ format: 'date-time' })
    emailVerifiedAt: string;

    @ApiProperty()
    alreadyVerified: boolean;
}
