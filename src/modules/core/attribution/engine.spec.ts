import { AttributionModel, TouchPosition } from 'generated/prisma/enums';
import {
    attribute,
    ATTRIBUTION_MODELS,
    startedAndClosed,
    type CountedTouch,
} from './engine';

const { FIRST_TOUCH, LAST_TOUCH, LINEAR, POSITION_BASED } = AttributionModel;

const touches = (count: number): CountedTouch[] =>
    Array.from({ length: count }, (_, i) => ({
        id: `t${i}`,
        campaignId: `c${i}`,
        adId: null,
        occurredAt: new Date(Date.UTC(2026, 10, 1 + i)),
    }));

const split = (net: bigint, count: number, model: AttributionModel) =>
    attribute(net, touches(count), model).map((c) => c.creditMinor);

describe('attribution models (BR07, BR08)', () => {
    it.each([
        [FIRST_TOUCH, 3, [1000n, 0n, 0n]],
        [LAST_TOUCH, 3, [0n, 0n, 1000n]],
        [LINEAR, 4, [250n, 250n, 250n, 250n]],
        [POSITION_BASED, 3, [400n, 200n, 400n]],
        [POSITION_BASED, 4, [400n, 100n, 100n, 400n]],
        [POSITION_BASED, 2, [500n, 500n]],
        [POSITION_BASED, 1, [1000n]],
        [LINEAR, 1, [1000n]],
    ])('%s over %i touches', (model, count, expected) => {
        expect(split(1000n, count, model)).toEqual(expected);
    });

    it('gives every leftover minor unit to the starting touch', () => {
        expect(split(1001n, 3, LINEAR)).toEqual([335n, 333n, 333n]);
        expect(split(1n, 3, POSITION_BASED)).toEqual([1n, 0n, 0n]);
        expect(split(999n, 5, POSITION_BASED)).toEqual([
            402n,
            66n,
            66n,
            66n,
            399n,
        ]);
    });

    it('labels positions and orders touches by time, then id', () => {
        const shuffled = touches(3).reverse();
        const credits = attribute(300n, shuffled, LINEAR);
        expect(credits.map((c) => [c.touchpointId, c.position])).toEqual([
            ['t0', TouchPosition.FIRST],
            ['t1', TouchPosition.MIDDLE],
            ['t2', TouchPosition.LAST],
        ]);
        expect(startedAndClosed(shuffled)).toEqual({
            startedByCampaignId: 'c0',
            closedByCampaignId: 'c2',
        });
    });

    it('credits nothing without a counted touch (unattributed)', () => {
        expect(attribute(1000n, [], POSITION_BASED)).toEqual([]);
        expect(startedAndClosed([])).toEqual({
            startedByCampaignId: null,
            closedByCampaignId: null,
        });
    });
});

describe('property: credit always sums exactly to the net amount', () => {
    let seed = 20261203;
    const random = (max: number) => {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        return seed % max;
    };

    it('holds for 2,000 random sales, touch counts and currency exponents', () => {
        for (let run = 0; run < 2000; run += 1) {
            const exponent = [0, 2, 3][random(3)];
            const net =
                BigInt(random(1_000_000_000)) * 10n ** BigInt(exponent % 2);
            const count = 1 + random(50);
            for (const model of ATTRIBUTION_MODELS) {
                const credits = attribute(net, touches(count), model);
                const total = credits.reduce(
                    (sum, c) => sum + c.creditMinor,
                    0n,
                );
                expect(total).toBe(net);
                expect(credits.every((c) => c.creditMinor >= 0n)).toBe(true);
                const floors = credits.slice(1).map((c) => c.creditMinor);
                const leftover = credits[0].creditMinor;
                expect(leftover >= 0n && floors.every((f) => f >= 0n)).toBe(
                    true,
                );
            }
        }
    });
});
