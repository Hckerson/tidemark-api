import { PageQueryDto, SortBy, SortDirection } from '@common/dto';
import { AUDIT_SORTS, SortDir } from '@common/enums/page';

export class AuditQueryDto extends PageQueryDto {
    @SortBy(AUDIT_SORTS, 'at')
    sort: (typeof AUDIT_SORTS)[number] = 'at';

    @SortDirection(SortDir.DESC)
    dir: SortDir = SortDir.DESC;
}
