import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';

export class CreateOwnershipTransferDto {
    @ApiProperty({ format: 'uuid' })
    @IsUUID()
    toUserId: string;
}

export class OwnershipTransferDto {
    @ApiProperty()
    id: string;

    @ApiProperty()
    fromUserId: string;

    @ApiProperty()
    toUserId: string;

    @ApiProperty({ format: 'date-time' })
    createdAt: string;
}
