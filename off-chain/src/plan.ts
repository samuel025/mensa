// The plans a desk can be created on. Kept free of imports, so a screen can
// name the prices without loading the transaction libraries.

/** What the app offers as the Business plan. Token units with 6 decimals. */
export const BUSINESS_PLAN = { feeBps: 10, monthly: { fee: 149_000_000, periodMs: 30 * 24 * 3_600_000 } } as const;
