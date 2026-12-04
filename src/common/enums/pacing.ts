/**
 * BR10 pacing states (generated/design-os/phase-1-product-vision.md). Spend to date against the
 * budget prorated by elapsed days in the workspace zone, within the workspace tolerance (±10 %).
 * Computed once budgets land (S5); until then health returns null.
 */
export enum PacingState {
    ON_PACE = 'ON_PACE',
    AHEAD = 'AHEAD',
    BEHIND = 'BEHIND',
    OVER_BUDGET = 'OVER_BUDGET',
    NOT_STARTED = 'NOT_STARTED',
    ENDED = 'ENDED',
    DATA_DELAYED = 'DATA_DELAYED',
    NO_TARGET = 'NO_TARGET',
}
