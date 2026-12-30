import { describe, expect, it } from "vitest";
import seed from "../../../data/seed-history.json";
import { COMPANIES } from "../instruments";
import { computeTargetPrices, DEFAULT_SETTINGS } from "../valuation/model";
import { shareLedgerPoints } from "./gold-ledger-points";
import { computeOptimiser } from "./optimiser";
import { computeRatio } from "./ratio";
import { computeRegression } from "./regression";
import { alignRows, rollingAverage, windowOf, withLivePoint, type AlignedRow, type RawRow } from "./series";

// IIFL prices here are made up: 0.004 × gold plus a wobble, missing every 7th session and before 2023.
const raw = (seed as { rows: RawRow[] }).rows;
const withIifl: RawRow[] = raw.map((r, i) => (r.mu !== undefined && r.d >= "2023-01-01" && i % 7 !== 0 ? { ...r, ii: r.g! * 0.004 + (i % 5) } : r));

function run(rows: AlignedRow[]) {
  const avg = rollingAverage(
    rows.map((r) => r.gold),
    20
  );
  const span = windowOf(rows, { kind: "months", months: 60 })!;
  return {
    span,
    ratio: (c: "muthoot" | "manappuram" | "iifl") => computeRatio(rows, avg, span, c),
    reg: (c: "muthoot" | "manappuram" | "iifl") => computeRegression(rows, avg, span, c),
    opt: computeOptimiser(rows, span, 20),
  };
}

describe("IIFL beside Muthoot and Manappuram", () => {
  const before = run(alignRows(raw));
  const rows = alignRows(withIifl);
  const after = run(rows);

  it("leaves the other two unchanged, whatever IIFL days are missing", () => {
    expect(after.span).toEqual(before.span);
    for (const c of ["muthoot", "manappuram"] as const) {
      expect(after.ratio(c)).toEqual(before.ratio(c));
      expect(after.reg(c)).toEqual(before.reg(c));
      expect(after.opt.grid[c]).toEqual(before.opt.grid[c]);
    }
  });

  it("uses only the days IIFL has a price, each with its own date and price", () => {
    const stored = new Map(withIifl.filter((r) => r.ii !== undefined).map((r) => [r.d, r.ii]));
    const ratio = after.ratio("iifl")!;
    const reg = after.reg("iifl")!;
    expect(ratio.points).toHaveLength(stored.size);
    expect(ratio.points.every((p) => stored.get(p.date) === p.price)).toBe(true);
    expect(reg.points.map((p) => [p.date, p.y])).toEqual(ratio.points.map((p) => [p.date, p.price]));
    expect(shareLedgerPoints(withIifl, "iifl").every((p) => stored.get(p.date) === p.value)).toBe(true);
    expect(computeTargetPrices(rows, "iifl", { ...DEFAULT_SETTINGS, period: "All" }, {}, null).ratio?.from).toBe(ratio.points[0].date);
  });

  it("gives no result, not another company's, when no IIFL price is stored", () => {
    expect(before.ratio("iifl")).toBeNull();
    expect(before.reg("iifl")).toBeNull();
    expect(before.opt.bestCombo.iifl).toBeNull();
    expect(computeTargetPrices(alignRows(raw), "iifl", DEFAULT_SETTINGS, {}, null).average).toEqual({ bear: null, base: null, bull: null });
  });

  it("keeps the live point when IIFL has no live quote", () => {
    const live = withLivePoint(rows, withIifl, { date: "2026-11-09", muthoot: 1, manappuram: 2, iifl: null }).at(-1)!;
    expect(live).toMatchObject({ muthoot: 1, manappuram: 2, iifl: null, live: true });
  });

  it("has one stored field per company", () => {
    expect(new Set(COMPANIES.map((c) => c.field)).size).toBe(COMPANIES.length);
  });
});
