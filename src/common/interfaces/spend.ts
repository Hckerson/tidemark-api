import type { DeliveryStatus } from 'generated/prisma/enums';

export interface AdNode {
    externalId: string;
    name: string;
    status: DeliveryStatus;
}

export interface AdGroupNode extends AdNode {
    ads: AdNode[];
}

export interface CampaignNode extends AdNode {
    adGroups: AdGroupNode[];
}

export interface SpendRow {
    adExternalId: string;
    date: string;
    spendMinor: bigint;
    impressions: number;
    clicks: number;
    claimedConversions?: number;
    claimedRevenueMinor?: bigint;
}
