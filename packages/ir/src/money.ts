/**
 * Amounts are stored in US dollars, because most suppliers list them so, and
 * shown in rupees at one fixed planning rate. It is not a live exchange rate.
 */
export const INR_PER_USD = 88;
export const inr = (v: number): string => `₹${v.toLocaleString("en-IN", Math.abs(v) < 100 ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : { maximumFractionDigits: 0 })}`;
/** A stored dollar amount as people see it. */
export const rupees = (usd: number): string => inr(usd * INR_PER_USD);
