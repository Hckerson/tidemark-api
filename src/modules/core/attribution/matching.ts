import { MatchedBy } from 'generated/prisma/enums';

export interface CampaignIndex {
    id: string;
    externalId: string;
    name: string;
    ads: { id: string; externalId: string; name: string }[];
}

export interface UtmFields {
    utmId?: string | null;
    utmCampaign?: string | null;
    utmContent?: string | null;
}

export interface Match {
    campaignId: string | null;
    adId: string | null;
    matchedBy: MatchedBy;
}

const normalise = (value?: string | null) =>
    value?.trim().toLowerCase().replace(/\s+/g, ' ') ?? '';

const UNMATCHED: Match = {
    campaignId: null,
    adId: null,
    matchedBy: MatchedBy.NONE,
};

const adIn = (campaign: CampaignIndex, content?: string | null) => {
    const wanted = normalise(content);
    if (!wanted) return null;
    return (
        campaign.ads.find(
            (ad) =>
                normalise(ad.externalId) === wanted ||
                normalise(ad.name) === wanted,
        )?.id ?? null
    );
};

/** Decision 4: utm_id is a campaign id first, then campaign and ad names. Click ids wait for connectors. */
export const matchTouch = (
    utm: UtmFields,
    campaigns: readonly CampaignIndex[],
): Match => {
    const id = normalise(utm.utmId);
    const byId = id && campaigns.find((c) => normalise(c.externalId) === id);
    if (byId) {
        return {
            campaignId: byId.id,
            adId: adIn(byId, utm.utmContent),
            matchedBy: MatchedBy.UTM_ID,
        };
    }
    const name = normalise(utm.utmCampaign);
    const byName = name && campaigns.find((c) => normalise(c.name) === name);
    if (byName) {
        return {
            campaignId: byName.id,
            adId: adIn(byName, utm.utmContent),
            matchedBy: MatchedBy.UTM_NAME,
        };
    }
    return UNMATCHED;
};
