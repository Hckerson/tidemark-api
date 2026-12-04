import { PacingState } from './pacing';

describe('PacingState', () => {
    it('names exactly the eight BR10 states', () => {
        expect(Object.values(PacingState)).toEqual([
            'ON_PACE',
            'AHEAD',
            'BEHIND',
            'OVER_BUDGET',
            'NOT_STARTED',
            'ENDED',
            'DATA_DELAYED',
            'NO_TARGET',
        ]);
    });
});
