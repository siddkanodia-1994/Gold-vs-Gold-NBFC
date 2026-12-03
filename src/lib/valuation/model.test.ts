import { describe, expect, it } from "vitest";
import seed from "../../../data/seed-history.json";
import { alignRows, type RawRow } from "../analytics/series";
import { CUSTOM_GOLD, computeMultipleBlock, computeTargetPrices, DEFAULT_SETTINGS, normalizeSettings, validSettings } from "./model";

describe("multiple block", () => {
  it("FY28 target, then discounted to FY27 and today (as the AMC block)", () => {
    // Net worth ₹10,000 Cr on 40 Cr shares → BV ₹250; P/B 2 → ₹500; ÷1.2 → 416.67; ÷1.1 → 378.79.
    const b = computeMultipleBlock("pbv", { netWorthFy28eCr: 10000, sharesCr: 40, pbBase: 2, discountFy27: 0.2, discountFy26: 0.1 }, null);
    expect(b.perShare).toBe(250);
    expect(b.fy28.base).toBe(500);
    expect(b.fy27.base).toBeCloseTo(500 / 1.2, 9);
    expect(b.current.base).toBeCloseTo(500 / 1.32, 9);
    expect(b.current.bear).toBeNull(); // no multiple typed and no band
  });
  it("a blank multiple falls back to the band's −1 SD / Mean / +1 SD", () => {
    const b = computeMultipleBlock("pe", { patFy28eCr: 4000, sharesCr: 40, discountFy27: 0, discountFy26: 0, peBull: 20 }, { mean: 12, sd: 3 });
    expect(b.multiples).toEqual({ bear: 9, base: 12, bull: 20 });
    expect(b.fromBand).toEqual({ bear: true, base: true, bull: false });
    expect(b.current).toEqual({ bear: 900, base: 1200, bull: 2000 });
  });
});

describe("target price table", () => {
  const rows = alignRows((seed as { rows: RawRow[] }).rows);
  const two = { ...DEFAULT_SETTINGS, period: "2Y" as const };
  it("Ratio = (mean + k × SD) × gold at Mean ±1 SD; Best fit model = target × (1 + k × SD %); average rescales", () => {
    const t = computeTargetPrices(rows, "muthoot", two, {}, null);
    // 2Y ratio stats from the workbook (Summary sheet), at the latest gold.
    expect(t.ratio!.mean).toBeCloseTo(0.02424663290813921, 12);
    expect(t.gold).toBe(141032);
    expect(t.methods.ratio.base).toBeCloseTo(0.02424663290813921 * 141032, 6);
    expect(t.methods.ratio.bear).toBeCloseTo((0.02424663290813921 - 0.0033307421031557242) * 141032, 6);
    const f = t.bestFit!;
    expect(f.target).toBeCloseTo(f.intercept + f.slope * 141032, 6);
    expect(f.typed).toBe(false);
    expect(f.sd).toBe(f.autoSd);
    expect(t.methods.bestFit.base).toBeCloseTo(f.target!, 6);
    expect(t.methods.bestFit.bull).toBeCloseTo(f.target! * (1 + f.sd), 6);
    expect(t.methods.bestFit.bear).toBeCloseTo(f.target! * (1 - f.sd), 6);
    // No FY28E inputs → no multiple target, so the average is Ratio 35 : Best fit 15 rescaled to 100.
    expect(t.methods.multiple.base).toBeNull();
    expect(t.average.base).toBeCloseTo((t.methods.ratio.base! * 35 + t.methods.bestFit.base! * 15) / 50, 6);
    expect(t.shares).toEqual({ ratio: 0.7, bestFit: 0.3, multiple: null });
  });
  it("one SD setting moves every method; a company's own levels win over the default", () => {
    const levels = { base: -0.5, spread: 1 };
    const band = { mean: 2, sd: 0.4 };
    const inputs = { netWorthFy28eCr: 10000, sharesCr: 40, discountFy27: 0, discountFy26: 0 };
    const own = computeTargetPrices(rows, "muthoot", { ...two, sdLevelsBy: { muthoot: levels } }, inputs, band);
    const other = computeTargetPrices(rows, "manappuram", { ...two, sdLevelsBy: { muthoot: levels } }, inputs, band);
    expect(own.k).toEqual({ bear: -1.5, base: -0.5, bull: 0.5 });
    expect(own.ownLevels).toBe(true);
    expect(other.k).toEqual({ bear: -1, base: 0, bull: 1 });
    expect(own.methods.ratio.base).toBeCloseTo((own.ratio!.mean - 0.5 * own.ratio!.sd) * own.gold!, 6);
    expect(own.methods.bestFit.base).toBeCloseTo(own.bestFit!.target! * (1 - 0.5 * own.bestFit!.sd), 6);
    // Blank P/B → band at −1.5 / −0.5 / +0.5 SD: 1.4 / 1.8 / 2.2 × BV 250.
    expect(own.block.multiples.bear).toBeCloseTo(1.4, 9);
    expect(own.methods.multiple.base).toBeCloseTo(1.8 * 250, 6);
  });
  it("a typed SD % replaces the auto one; Model SD uses the model value × close ÷ line's mean and SD; Custom gold is used", () => {
    const typed = computeTargetPrices(rows, "muthoot", { ...two, bestFitSdPctBy: { muthoot: 10 } }, {}, null);
    expect(typed.bestFit!.typed).toBe(true);
    expect(typed.methods.bestFit.bull).toBeCloseTo(typed.bestFit!.target! * 1.1, 6);
    const msd = computeTargetPrices(rows, "muthoot", { ...two, bestFitBasis: "modelSd" }, {}, null);
    const b = msd.bestFit!;
    expect(msd.methods.bestFit.bull).toBeCloseTo(b.modelValue * (b.ratioMean + b.ratioSd), 6);
    const custom = computeTargetPrices(rows, "muthoot", { ...two, todayGold: CUSTOM_GOLD, customGold: 100000 }, {}, null);
    expect(custom.gold).toBe(100000);
    expect(custom.methods.ratio.base).toBeCloseTo(custom.ratio!.mean * 100000, 6);
    expect(computeTargetPrices(rows, "muthoot", { ...two, todayGold: CUSTOM_GOLD, customGold: null }, {}, null).methods.ratio.base).toBeNull();
  });
  it("a From date replaces the period", () => {
    const t = computeTargetPrices(rows, "muthoot", { ...two, periodFrom: "2025-01-01" }, {}, null);
    expect(t.ratio!.from >= "2025-01-01").toBe(true);
    expect(t.ratio!.from < "2025-01-08").toBe(true);
  });
  it("reads a pre-2026-12-03 row into the shared settings", () => {
    const old = { multiple: "pbv", targetFy: 2029, multiplesPeriod: "5Y", ratioPeriod: "5Y", ratioGoldDays: 10, ratioGoldAt: 1, bestFitPeriod: "2Y", bestFitGoldDays: 3, bestFitGoldAt: 5, bestFitPct: 10, weights: { ratio: 25, bestFit: 25, multiple: 50 } };
    const s = normalizeSettings(old);
    expect(s).toMatchObject({ period: "5Y", historyGoldDays: 10, todayGold: 1, periodFrom: null, sdLevels: { base: 0, spread: 1 }, bestFitBasis: "bestFitModel", weights: { ratio: 25, bestFit: 25, multiple: 50 }, targetFy: 2029 });
    expect("bestFitPct" in s).toBe(false);
    expect(validSettings(s)).toBe(true);
  });
  it("accepts the defaults as valid settings", () => {
    expect(validSettings(DEFAULT_SETTINGS)).toBe(true);
    expect(validSettings({ ...DEFAULT_SETTINGS, todayGold: 3 })).toBe(false);
    expect(validSettings({ ...DEFAULT_SETTINGS, sdLevels: { base: 0.25, spread: 1 } })).toBe(false);
    expect(validSettings({ ...DEFAULT_SETTINGS, bestFitSdPctBy: { nobody: 5 } })).toBe(false);
  });
});
