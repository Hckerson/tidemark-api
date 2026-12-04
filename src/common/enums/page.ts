export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

export enum SortDir {
    ASC = 'asc',
    DESC = 'desc',
}

/** IC28 sort keys per list; every list breaks ties on id in the same direction. */
export const USER_SORTS = [
    'createdAt',
    'fullName',
    'email',
    'lastActive',
] as const;
export const AUDIT_SORTS = ['at', 'action', 'actorKind'] as const;
export const CAMPAIGN_SORTS = [
    'name',
    'spendMinor',
    'impressions',
    'clicks',
    'creditedRevenueMinor',
    'returnRatio',
] as const;
export const SALE_SORTS = ['occurredAt', 'amountMinor'] as const;
