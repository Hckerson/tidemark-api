import { PageQueryDto, SortBy, SortDirection } from '@common/dto';
import { SortDir, USER_SORTS } from '@common/enums/page';

export class UsersQueryDto extends PageQueryDto {
    @SortBy(USER_SORTS, 'createdAt')
    sort: (typeof USER_SORTS)[number] = 'createdAt';

    @SortDirection(SortDir.ASC)
    dir: SortDir = SortDir.ASC;
}
