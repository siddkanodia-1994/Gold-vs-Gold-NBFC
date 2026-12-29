import { fetchDailyCloses } from "./dhan/client";
import { getDhanCredentials } from "./dhan/token";
import { companyOf, COMPANIES, type CompanyKey } from "./instruments";
import { refreshDerived } from "./multiples/store";
import { fillHistoryGaps, upsertShares, type ShareCloses } from "./prices";

export interface SyncResult {
  from: string;
  to: string;
  days: number;
  latest: string | null;
  /** Price-updated multiples stored after the sync, or why that step failed. */
  multiples: string;
}

async function refreshMultiples(): Promise<string> {
  try {
    const r = await refreshDerived();
    return Object.entries(r)
      .map(([k, v]) => (v.anchor ? `${k}: ${v.derived} day(s) after ${v.anchor}` : `${k}: no Ace data yet`))
      .join("; ");
  } catch (err) {
    return `not refreshed (${err instanceof Error ? err.message : "error"})`;
  }
}

/** Pulls every stock's daily closes from DHAN for [from, to] and stores them. */
export async function syncShareCloses(from: string, to: string): Promise<SyncResult> {
  const credentials = await getDhanCredentials();
  const byDate = new Map<string, ShareCloses>();
  for (const c of COMPANIES) {
    if (!c.securityId) continue;
    for (const { date, close } of await fetchDailyCloses(c.securityId, from, to, credentials)) {
      const row = byDate.get(date) ?? { date };
      row[c.key] = close;
      byDate.set(date, row);
    }
  }
  const rows = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  await upsertShares(rows, "dhan");
  return { from, to, days: rows.length, latest: rows.at(-1)?.date ?? null, multiples: await refreshMultiples() };
}

/**
 * Loads one company's older closes from DHAN, only into days that have none for it, so nothing stored for
 * any company is replaced (syncShareCloses re-writes every company's closes over its range).
 */
export async function loadShareHistory(company: CompanyKey, from: string, to: string): Promise<SyncResult & { filled: number }> {
  const c = companyOf(company);
  if (!c.securityId) throw new Error(`${c.name} has no DHAN security ID yet`);
  const closes = await fetchDailyCloses(c.securityId, from, to, await getDhanCredentials());
  const filled = await fillHistoryGaps(
    closes.map(({ date, close }) => ({ d: date, [c.field]: close })),
    "dhan",
    "dhan"
  );
  return { from, to, days: closes.length, latest: closes.at(-1)?.date ?? null, filled: filled[company], multiples: await refreshMultiples() };
}
