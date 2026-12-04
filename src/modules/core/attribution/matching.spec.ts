import { MatchedBy } from 'generated/prisma/enums';
import { matchTouch, type CampaignIndex } from './matching';

const campaigns: CampaignIndex[] = [
    {
        id: 'c1',
        externalId: 'CMP-1',
        name: 'Spring  Sale',
        ads: [{ id: 'a1', externalId: 'AD-1', name: 'Hero video' }],
    },
    { id: 'c2', externalId: 'CMP-2', name: 'Retargeting', ads: [] },
];

describe('matchTouch', () => {
    it('matches utm_id to a campaign id first, with utm_content as the ad', () => {
        expect(
            matchTouch(
                {
                    utmId: 'cmp-1',
                    utmCampaign: 'Retargeting',
                    utmContent: 'ad-1',
                },
                campaigns,
            ),
        ).toEqual({
            campaignId: 'c1',
            adId: 'a1',
            matchedBy: MatchedBy.UTM_ID,
        });
    });

    it('falls back to the campaign name, ignoring case and spacing', () => {
        expect(
            matchTouch(
                {
                    utmId: 'unknown',
                    utmCampaign: ' spring sale ',
                    utmContent: 'hero VIDEO',
                },
                campaigns,
            ),
        ).toEqual({
            campaignId: 'c1',
            adId: 'a1',
            matchedBy: MatchedBy.UTM_NAME,
        });
    });

    it('leaves the ad empty when utm_content names no ad', () => {
        expect(
            matchTouch(
                { utmCampaign: 'retargeting', utmContent: 'x' },
                campaigns,
            ).adId,
        ).toBeNull();
    });

    it('returns NONE when nothing matches', () => {
        expect(matchTouch({ utmCampaign: 'other' }, campaigns)).toEqual({
            campaignId: null,
            adId: null,
            matchedBy: MatchedBy.NONE,
        });
        expect(matchTouch({}, campaigns).matchedBy).toBe(MatchedBy.NONE);
    });
});
