import { ApiProperty } from '@nestjs/swagger';

export class AcceptedDto {
    @ApiProperty({ example: true })
    accepted: true;
}

export const ACCEPTED: AcceptedDto = { accepted: true };
