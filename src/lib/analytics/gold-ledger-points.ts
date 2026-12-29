import type { LedgerPoint } from "./period-ledger";
import { companyOf, type CompanyKey } from "../instruments";
import type { RawRow } from "./series";

// One-off sessions kept out of the gold ledger's averages, day counts and
// weekday figures: every weekend date (Muhurat Sundays, DR-test and Budget
// Saturdays) and the weekday Muhurat sessions on Diwali, when the exchanges
// are otherwise shut.
export const GOLD_LEDGER_SPECIAL_SESSIONS: ReadonlySet<string> = new Set([
  "2010-11-05", // Muhurat (Friday)
  "2011-10-26", // Muhurat (Wednesday)
  "2012-11-13", // Muhurat (Tuesday)
  "2014-10-23", // Muhurat (Thursday)
  "2015-11-11", // Muhurat (Wednesday)
  "2017-10-19", // Muhurat (Thursday)
  "2018-11-07", // Muhurat (Wednesday)
  "2021-11-04", // Muhurat (Thursday)
  "2022-10-24", // Muhurat (Monday)
  "2024-11-01", // Muhurat (Friday)
  "2025-10-21", // Muhurat (Tuesday)
]);

function isWeekend(iso: string): boolean {
  const d = new Date(`${iso}T00:00:00Z`).getUTCDay();
  return d === 0 || d === 6;
}

// Every view starts on the first session with both the Muthoot and Manappuram closes (as the ratio and regression do),
// so stored gold or one company's closes from before then never reach the ledgers.
function kept(d: string, from: string | null): boolean {
  return (from === null || d >= from) && !isWeekend(d) && !GOLD_LEDGER_SPECIAL_SESSIONS.has(d);
}

/** Stored rows → one ledger point per MCX gold day from `from` on, special sessions removed. */
export function goldLedgerPoints(rows: RawRow[], from: string | null = null): LedgerPoint[] {
  return rows.flatMap((r) => (r.g !== undefined && r.g > 0 && kept(r.d, from) ? [{ date: r.d, value: r.g }] : []));
}

/** Stored rows → one ledger point per MCX silver day from `from` on, the same special sessions removed. */
export function silverLedgerPoints(rows: RawRow[], from: string | null = null): LedgerPoint[] {
  return rows.flatMap((r) => (r.s !== undefined && r.s > 0 && kept(r.d, from) ? [{ date: r.d, value: r.s }] : []));
}

/** Stored rows → one ledger point per NSE close for a company from `from` on, the same special sessions removed. */
export function shareLedgerPoints(rows: RawRow[], company: CompanyKey, from: string | null = null): LedgerPoint[] {
  const field = companyOf(company).field;
  return rows.flatMap((r) => {
    const v = r[field];
    return v !== undefined && v > 0 && kept(r.d, from) ? [{ date: r.d, value: v }] : [];
  });
}
