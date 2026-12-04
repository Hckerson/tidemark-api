import { ApiProperty } from '@nestjs/swagger';
import { AuditActorKind } from 'generated/prisma/enums';

export class AuditEventDto {
    @ApiProperty()
    id: string;

    @ApiProperty({ type: String, nullable: true })
    actorId: string | null;

    @ApiProperty({ enum: AuditActorKind })
    actorKind: AuditActorKind;

    @ApiProperty({
        example: 'Tidemark (scheduled job)',
        description: "The member's name, or who acted when it was not a member",
    })
    actorLabel: string;

    @ApiProperty({ example: 'member.role_changed' })
    action: string;

    @ApiProperty({ example: 'membership' })
    targetType: string;

    @ApiProperty()
    targetId: string;

    @ApiProperty({ type: 'object', nullable: true, additionalProperties: true })
    before: Record<string, unknown> | null;

    @ApiProperty({ type: 'object', nullable: true, additionalProperties: true })
    after: Record<string, unknown> | null;

    @ApiProperty({ type: String, nullable: true })
    reason: string | null;

    @ApiProperty({ format: 'date-time' })
    at: string;
}
