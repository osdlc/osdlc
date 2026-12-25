/**
 * What deleting a candidate costs, cheapest first: nothing you would miss (the
 * data is unused, or belongs to something already gone), fetched again, built
 * again, or gone for good. Of the labels, only `lost` holds a candidate; a
 * plugin may hold one for other reasons. The order is the order of cost: a
 * descriptor's build folders take the costliest of theirs.
 */
export const COST_DESCRIPTIONS = ['none', 're-download', 'rebuild', 'lost'] as const

/** What deleting a candidate costs: one of {@link COST_DESCRIPTIONS}. */
export type CostDescription = (typeof COST_DESCRIPTIONS)[number]
