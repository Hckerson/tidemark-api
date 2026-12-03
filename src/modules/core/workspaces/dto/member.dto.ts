import { ApiProperty } from '@nestjs/swagger';
import { IsEnum, IsIn, ValidateIf } from 'class-validator';
import { HomeView, WorkspaceRole } from 'generated/prisma/enums';

const ASSIGNABLE_ROLES = [
    WorkspaceRole.ADMIN,
    WorkspaceRole.EDITOR,
    WorkspaceRole.VIEWER,
] as const;

export class MemberDto {
    @ApiProperty()
    userId: string;

    @ApiProperty()
    fullName: string;

    @ApiProperty({ format: 'email' })
    email: string;

    @ApiProperty({ enum: WorkspaceRole })
    role: WorkspaceRole;

    @ApiProperty({ enum: HomeView })
    homeView: HomeView;

    @ApiProperty({ format: 'date-time' })
    joinedAt: string;
}

export class UpdateMemberRoleDto {
    @ApiProperty({ enum: ASSIGNABLE_ROLES })
    @IsIn(ASSIGNABLE_ROLES)
    role: (typeof ASSIGNABLE_ROLES)[number];
}

export class UpdateHomeViewDto {
    @ApiProperty({
        enum: HomeView,
        nullable: true,
        description: 'null returns to the role default',
    })
    @ValidateIf((_dto, value) => value !== null)
    @IsEnum(HomeView)
    homeView: HomeView | null;
}

export { ASSIGNABLE_ROLES };
