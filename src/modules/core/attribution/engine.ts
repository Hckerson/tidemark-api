import { AttributionModel, TouchPosition } from 'generated/prisma/enums';

export interface CountedTouch {
    id: string;
    campaignId: string;
    adId: string | null;
    occurredAt: Date;
}

export interface Credit {
    touchpointId: string;
    campaignId: string;
    adId: string | null;
    position: TouchPosition;
    creditMinor: bigint;
}

const WHOLE = 10_000n;
const END_SHARE = 4_000n;
const PAIR_SHARE = 5_000n;

export const ATTRIBUTION_MODELS = Object.values(AttributionModel);

export const orderTouches = <T extends Pick<CountedTouch, 'id' | 'occurredAt'>>(
    touches: readonly T[],
): T[] =>
    [...touches].sort(
        (a, b) =>
            a.occurredAt.getTime() - b.occurredAt.getTime() ||
            a.id.localeCompare(b.id),
    );

const positionOf = (index: number, count: number): TouchPosition => {
    if (count === 1) return TouchPosition.ONLY;
    if (index === 0) return TouchPosition.FIRST;
    return index === count - 1 ? TouchPosition.LAST : TouchPosition.MIDDLE;
};

/** Weights in basis points; each list sums to 10,000. */
export const weightsFor = (
    model: AttributionModel,
    count: number,
): bigint[] => {
    const n = BigInt(count);
    const only = (index: number) =>
        Array.from({ length: count }, (_, i) => (i === index ? WHOLE : 0n));
    if (count === 1) return [WHOLE];
    switch (model) {
        case AttributionModel.FIRST_TOUCH:
            return only(0);
        case AttributionModel.LAST_TOUCH:
            return only(count - 1);
        case AttributionModel.LINEAR:
            return Array.from({ length: count }, () => WHOLE / n);
        case AttributionModel.POSITION_BASED: {
            if (count === 2) return [PAIR_SHARE, PAIR_SHARE];
            const middle = (WHOLE - 2n * END_SHARE) / (n - 2n);
            return Array.from({ length: count }, (_, i) =>
                i === 0 || i === count - 1 ? END_SHARE : middle,
            );
        }
    }
};

/**
 * Splits `netMinor` over ordered touches. Each share is floored; every leftover
 * minor unit goes to the starting touch (BR07), so credit sums exactly.
 */
export const attribute = (
    netMinor: bigint,
    touches: readonly CountedTouch[],
    model: AttributionModel,
): Credit[] => {
    if (!touches.length) return [];
    const ordered = orderTouches(touches);
    const weights = weightsFor(model, ordered.length);
    const credits = ordered.map((touch, i) => ({
        touchpointId: touch.id,
        campaignId: touch.campaignId,
        adId: touch.adId,
        position: positionOf(i, ordered.length),
        creditMinor: (netMinor * weights[i]) / WHOLE,
    }));
    const given = credits.reduce((sum, c) => sum + c.creditMinor, 0n);
    credits[0].creditMinor += netMinor - given;
    return credits;
};

export const startedAndClosed = (touches: readonly CountedTouch[]) => {
    const ordered = orderTouches(touches);
    return {
        startedByCampaignId: ordered[0]?.campaignId ?? null,
        closedByCampaignId: ordered.at(-1)?.campaignId ?? null,
    };
};
