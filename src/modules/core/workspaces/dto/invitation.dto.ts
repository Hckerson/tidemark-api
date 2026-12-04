import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsIn } from 'class-validator';
import { WorkspaceRole } from 'generated/prisma/enums';
import { ASSIGNABLE_ROLES } from './member.dto';

export class CreateInvitationDto {
    @ApiProperty({ format: 'email' })
    @IsEmail()
    email: string;

    @ApiProperty({ enum: ASSIGNABLE_ROLES })
    @IsIn(ASSIGNABLE_ROLES)
    role: (typeof ASSIGNABLE_ROLES)[number];
}

export class InvitationDto {
    @ApiProperty()
    id: string;

    @ApiProperty({ format: 'email' })
    email: string;

    @ApiProperty({ enum: WorkspaceRole })
    role: WorkspaceRole;

    @ApiProperty()
    invitedById: string;

    @ApiProperty({ format: 'date-time' })
    createdAt: string;

    @ApiProperty({ format: 'date-time' })
    expiresAt: string;
}

export class InvitationPreviewDto {
    @ApiProperty()
    workspaceName: string;

    @ApiProperty({ enum: WorkspaceRole })
    role: WorkspaceRole;

    @ApiProperty({ format: 'email' })
    email: string;

    @ApiProperty({ format: 'date-time' })
    expiresAt: string;

    @ApiProperty({ description: 'Who sent it, so the page can say who to ask' })
    inviterName: string;
}

export class MyInvitationDto {
    @ApiProperty({
        description: 'Accept with POST /invitations/mine/{id}/accept',
    })
    id: string;

    @ApiProperty()
    workspaceName: string;

    @ApiProperty()
    workspaceSlug: string;

    @ApiProperty({ enum: WorkspaceRole })
    role: WorkspaceRole;

    @ApiProperty()
    inviterName: string;

    @ApiProperty({ format: 'date-time' })
    expiresAt: Date;
}
