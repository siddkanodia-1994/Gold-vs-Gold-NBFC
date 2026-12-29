import { readFileSync } from "node:fs";
import { asc, sql } from "drizzle-orm";
import seed from "../../data/seed-history.json";
import { db, hasDatabase } from "./db/client";
import { dailyPrice } from "./db/schema";
import type { RawRow } from "./analytics/series";
import type { CompanyKey } from "./instruments";

/**
 * Every stored date, oldest first. Without a database it falls back to the bundled seed history,
 * or to HISTORY_JSON (a local `{ rows }` file) for previews against other data.
 */
export async function loadHistory(): Promise<{ rows: RawRow[]; source: "db" | "seed" }> {
  if (!hasDatabase()) {
    const file = process.env.HISTORY_JSON;
    return { rows: (file ? JSON.parse(readFileSync(file, "utf8")) : seed).rows as RawRow[], source: "seed" };
  }
  const rows = await db.select().from(dailyPrice).orderBy(asc(dailyPrice.date));
  return {
    source: "db",
    rows: rows.map((r) => ({
      d: r.date,
      ...(r.gold !== null ? { g: r.gold } : {}),
      ...(r.silver !== null ? { s: r.silver } : {}),
      ...(r.muthoot !== null ? { mu: r.muthoot } : {}),
      ...(r.manappuram !== null ? { ma: r.manappuram } : {}),
      ...(r.iifl !== null ? { ii: r.iifl } : {}),
    })),
  };
}

const BATCH = 500;

/** Upserts gold prices, leaving the share columns of existing rows alone. */
export async function upsertGold(rows: { date: string; price: number }[], source: string): Promise<number> {
  for (let i = 0; i < rows.length; i += BATCH) {
    const chunk = rows.slice(i, i + BATCH);
    await db
      .insert(dailyPrice)
      .values(chunk.map((r) => ({ date: r.date, gold: r.price, goldSource: source })))
      .onConflictDoUpdate({
        target: dailyPrice.date,
        set: { gold: sql`excluded.gold`, goldSource: sql`excluded.gold_source`, updatedAt: new Date() },
      });
  }
  return rows.length;
}

/** Upserts silver prices, leaving every other column of existing rows alone. */
export async function upsertSilver(rows: { date: string; price: number }[], source: string): Promise<number> {
  for (let i = 0; i < rows.length; i += BATCH) {
    const chunk = rows.slice(i, i + BATCH);
    await db
      .insert(dailyPrice)
      .values(chunk.map((r) => ({ date: r.date, silver: r.price, silverSource: source })))
      .onConflictDoUpdate({
        target: dailyPrice.date,
        set: { silver: sql`excluded.silver`, silverSource: sql`excluded.silver_source`, updatedAt: new Date() },
      });
  }
  return rows.length;
}

/** One day's closes, for the companies that have one. */
export type ShareCloses = { date: string } & Partial<Record<CompanyKey, number>>;

/** Upserts share closes; a missing company keeps its stored value. */
export async function upsertShares(rows: ShareCloses[], source: string): Promise<number> {
  for (let i = 0; i < rows.length; i += BATCH) {
    const chunk = rows.slice(i, i + BATCH);
    await db
      .insert(dailyPrice)
      .values(chunk.map((r) => ({ date: r.date, muthoot: r.muthoot ?? null, manappuram: r.manappuram ?? null, iifl: r.iifl ?? null, shareSource: source })))
      .onConflictDoUpdate({
        target: dailyPrice.date,
        set: {
          muthoot: sql`coalesce(excluded.muthoot, ${dailyPrice.muthoot})`,
          manappuram: sql`coalesce(excluded.manappuram, ${dailyPrice.manappuram})`,
          iifl: sql`coalesce(excluded.iifl, ${dailyPrice.iifl})`,
          shareSource: sql`excluded.share_source`,
          updatedAt: new Date(),
        },
      });
  }
  return rows.length;
}

/**
 * Back-fills older history: writes a value only where that date has none, so nothing already stored
 * (MCX uploads, DHAN closes, the seed) is ever replaced. Returns how many values were new.
 */
export async function fillHistoryGaps(rows: RawRow[], goldSource: string, shareSource: string): Promise<{ gold: number } & Record<CompanyKey, number>> {
  const stored = new Map((await loadHistory()).rows.map((r) => [r.d, r]));
  const filled = { gold: 0, muthoot: 0, manappuram: 0, iifl: 0 };
  for (const r of rows) {
    const s = stored.get(r.d);
    if (r.g !== undefined && s?.g === undefined) filled.gold++;
    if (r.mu !== undefined && s?.mu === undefined) filled.muthoot++;
    if (r.ma !== undefined && s?.ma === undefined) filled.manappuram++;
    if (r.ii !== undefined && s?.ii === undefined) filled.iifl++;
  }
  for (let i = 0; i < rows.length; i += BATCH) {
    const chunk = rows.slice(i, i + BATCH);
    await db
      .insert(dailyPrice)
      .values(
        chunk.map((r) => ({
          date: r.d,
          gold: r.g ?? null,
          goldSource: r.g !== undefined ? goldSource : null,
          muthoot: r.mu ?? null,
          manappuram: r.ma ?? null,
          iifl: r.ii ?? null,
          shareSource: r.mu !== undefined || r.ma !== undefined || r.ii !== undefined ? shareSource : null,
        }))
      )
      .onConflictDoUpdate({
        target: dailyPrice.date,
        set: {
          gold: sql`coalesce(${dailyPrice.gold}, excluded.gold)`,
          goldSource: sql`case when ${dailyPrice.gold} is null then excluded.gold_source else ${dailyPrice.goldSource} end`,
          muthoot: sql`coalesce(${dailyPrice.muthoot}, excluded.muthoot)`,
          manappuram: sql`coalesce(${dailyPrice.manappuram}, excluded.manappuram)`,
          iifl: sql`coalesce(${dailyPrice.iifl}, excluded.iifl)`,
          shareSource: sql`case when ${dailyPrice.muthoot} is null and ${dailyPrice.manappuram} is null and ${dailyPrice.iifl} is null then excluded.share_source else ${dailyPrice.shareSource} end`,
          updatedAt: new Date(),
        },
      });
  }
  return filled;
}
