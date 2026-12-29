import { computeRatio } from "../analytics/ratio";
import { computeRegression, modelRatioLevel } from "../analytics/regression";
import { rollingAverage, windowOf, type AlignedRow, type Period, type WindowSpan } from "../analytics/series";
import { COMPANIES, type CompanyKey } from "../instruments";
import type { Metric } from "../multiples/types";
import { DEFAULT_TARGET_FY, isTargetFy } from "./target-year";

// The Valuation Model tab: Bear / Base / Bull share prices from three
// methods and their weighted average, as the AMC dashboard's Valuation
// Model does it, with gold in place of AUM:
//  - Bear / Base / Bull sit at one SD setting for every method (Base at
//    `base` SD, Bear and Bull `spread` SD either side; Mean ±1 SD by
//    default), with an optional setting of its own per company (2026-12-03,
//    as the AMC dashboard's "Apply to").
//  - Ratio and Best fit share one Period (or a From date), one history gold
//    average and one "today's gold" (spot, an N-day average or a typed price).
//  - Ratio: price ÷ N-day-avg gold over the period (mean, population SD, as
//    the Ratio tab and the workbook), at each SD level × today's gold.
//  - Best fit, one of two ways (as the AMC dashboard since 2026-12-03):
//    "bestFitModel" (default): the price-on-gold line read at today's gold --
//    the regression target -- × (1 + SD level × SD %), SD % being the SD of
//    close ÷ line over the period (the Regression tab's Share price ÷ Model)
//    or a typed % per company; a level at or below ₹0 is blank. "modelSd":
//    today's model value × (mean + SD level × SD) of close ÷ line.
//  - Multiple (P/B by default, or PE / Mcap-Sales): target-year (FY28E by
//    default, see target-year.ts) net worth / PAT / revenue × target
//    multiple ÷ shares, discounted to today ÷ ((1 + step-1 rate)(1 + step-2
//    rate)). A blank multiple uses the Multiples chart's band (the multiples
//    period) at the SD levels.
//  - Weighted average over the methods with a value and a weight > 0,
//    rescaled to 100%.

export const SCENARIOS = ["bear", "base", "bull"] as const;
export type ScenarioKey = (typeof SCENARIOS)[number];
export type Scenario = Record<ScenarioKey, number | null>;

/** `income` and `perShare` name the figure; the page adds the target year ("Net worth FY29E (₹ Cr)"). */
export const MULTIPLE_METHODS: Record<Metric, { name: string; income: string; perShare: string; multiple: string; incomeField: IncomeField; fields: [InputField, InputField, InputField] }> = {
  pbv: { name: "Price to book", income: "Net worth", perShare: "BV / share", multiple: "P/B (x)", incomeField: "netWorthFy28eCr", fields: ["pbBear", "pbBase", "pbBull"] },
  pe: { name: "PE", income: "PAT", perShare: "EPS", multiple: "PE (x)", incomeField: "patFy28eCr", fields: ["peBear", "peBase", "peBull"] },
  mcapSales: {
    name: "Mcap / Sales",
    income: "Revenue",
    perShare: "Revenue / share",
    multiple: "Mcap / Sales (x)",
    incomeField: "revenueFy28eCr",
    fields: ["msBear", "msBase", "msBull"],
  },
};

/** Per-company inputs typed into the FY28E table (rates as fractions; discountFy27 / discountFy26 are steps 1 and 2 back from the target year). */
export const INPUT_FIELDS = [
  "netWorthFy28eCr",
  "patFy28eCr",
  "revenueFy28eCr",
  "sharesCr",
  "discountFy27",
  "discountFy26",
  "pbBear",
  "pbBase",
  "pbBull",
  "peBear",
  "peBase",
  "peBull",
  "msBear",
  "msBase",
  "msBull",
] as const;
export type InputField = (typeof INPUT_FIELDS)[number];
export type IncomeField = "netWorthFy28eCr" | "patFy28eCr" | "revenueFy28eCr";
/** Other target years' figures, by fiscal year ("2029"). */
export type YearEstimates = Record<string, Partial<Record<"netWorthCr" | "patCr" | "revenueCr", number | null>>>;
export type CompanyInputs = Partial<Record<InputField, number | null>> & { estimates?: YearEstimates };

/** "Today's gold" for Ratio and Best fit: 1 = latest spot, N = last N sessions' average, CUSTOM_GOLD = a typed gold price. */
export const CUSTOM_GOLD = -1;
export const TODAY_GOLD_OPTIONS = [
  { value: 1, label: "Latest spot" },
  { value: 5, label: "5D avg" },
  { value: 10, label: "10D avg" },
  { value: 20, label: "20D avg" },
  { value: 45, label: "45D avg" },
  { value: CUSTOM_GOLD, label: "Custom" },
] as const;

export const PERIOD_OPTIONS = [
  { key: "6M", months: 6 },
  { key: "1Y", months: 12 },
  { key: "2Y", months: 24 },
  { key: "3Y", months: 36 },
  { key: "4Y", months: 48 },
  { key: "5Y", months: 60 },
  { key: "All", months: null },
] as const;
export type PeriodKey = (typeof PERIOD_OPTIONS)[number]["key"];

/** Where Bear / Base / Bull sit, in SD: Base at `base`, Bear and Bull `spread` either side. */
export interface SdLevels {
  base: number;
  spread: number;
}
export const DEFAULT_SD_LEVELS: SdLevels = { base: 0, spread: 1 };
export const SD_BASE_OPTIONS = [1, 0.5, 0, -0.5, -1, -1.5] as const;
export const SD_SPREAD_OPTIONS = [0.5, 1, 1.5, 2] as const;

export function sdOffsets(l: SdLevels): Record<ScenarioKey, number> {
  return { bear: l.base - l.spread, base: l.base, bull: l.base + l.spread };
}

/** "Mean", "−0.5 SD", "+1 SD". */
export function sdText(k: number): string {
  return k === 0 ? "Mean" : `${k > 0 ? "+" : "−"}${Math.abs(k)} SD`;
}

/** "−1 SD / Mean / +1 SD". */
export function sdLevelsText(l: SdLevels): string {
  const o = sdOffsets(l);
  return [o.bear, o.base, o.bull].map(sdText).join(" / ");
}

/** Best fit's Bear / Base / Bull: the regression target × (1 + k × SD %), or Share price ÷ Model bands. */
export type BestFitBasis = "bestFitModel" | "modelSd";

export interface ValuationSettings {
  multiple: Metric;
  /** The year the multiple's target is built on (FY28E = 2028), discounted two steps back to today. */
  targetFy: number;
  /** Window for the multiples' mean and SD: the Multiples tab, the reference table and blank-multiple fallbacks. */
  multiplesPeriod: PeriodKey;
  /** Ratio and Best fit: one window (a From date, when set, replaces the period), one history gold average, one today's gold. */
  period: PeriodKey;
  periodFrom: string | null;
  historyGoldDays: number;
  todayGold: number;
  /** The typed gold price (₹/10 g) when todayGold is CUSTOM_GOLD; gold is the same for every company. */
  customGold: number | null;
  /** The default SD levels, and a company's own where it has one. */
  sdLevels: SdLevels;
  sdLevelsBy: Partial<Record<CompanyKey, SdLevels>>;
  bestFitBasis: BestFitBasis;
  /** A company's typed Best fit SD % (the 1 SD move, in %); without one the auto SD is used. */
  bestFitSdPctBy: Partial<Record<CompanyKey, number>>;
  weights: { ratio: number; bestFit: number; multiple: number };
}

export const DEFAULT_SETTINGS: ValuationSettings = {
  multiple: "pbv",
  targetFy: DEFAULT_TARGET_FY,
  multiplesPeriod: "3Y",
  period: "3Y",
  periodFrom: null,
  historyGoldDays: 1,
  todayGold: 1,
  customGold: null,
  sdLevels: DEFAULT_SD_LEVELS,
  sdLevelsBy: {},
  bestFitBasis: "bestFitModel",
  bestFitSdPctBy: {},
  weights: { ratio: 35, bestFit: 15, multiple: 50 },
};

export const DEFAULT_INPUTS: CompanyInputs = { discountFy27: 0.2, discountFy26: 0.1 };

export function periodOf(key: PeriodKey): Period {
  const p = PERIOD_OPTIONS.find((o) => o.key === key)!;
  return p.months === null ? { kind: "all" } : { kind: "months", months: p.months };
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const isInt = (v: unknown, lo: number, hi: number) => typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi;
const isPeriodKey = (v: unknown): v is PeriodKey => PERIOD_OPTIONS.some((p) => p.key === v);
const isTodayGold = (v: unknown): v is number => TODAY_GOLD_OPTIONS.some((o) => o.value === v);
const isGold = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0 && v < 1e7;
export const isSdPct = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0 && v < 100;
export function isSdLevels(v: unknown): v is SdLevels {
  const l = v as SdLevels;
  return !!l && typeof l === "object" && (SD_BASE_OPTIONS as readonly number[]).includes(l.base) && (SD_SPREAD_OPTIONS as readonly number[]).includes(l.spread);
}

/** Company → value maps keep only known companies with a valid value. */
function byCompany<T>(v: unknown, ok: (x: unknown) => x is T): Partial<Record<CompanyKey, T>> {
  const out: Partial<Record<CompanyKey, T>> = {};
  if (!v || typeof v !== "object" || Array.isArray(v)) return out;
  for (const c of COMPANIES) {
    const x = (v as Record<string, unknown>)[c.key];
    if (ok(x)) out[c.key] = x;
  }
  return out;
}

/**
 * A saved settings row as today's shape. Rows saved before 2026-12-03 had a
 * period / gold average / today's gold per method and a Best fit gold −/+ %:
 * the Ratio's become the shared ones and the % is dropped. Anything invalid
 * falls back to the default.
 */
export function normalizeSettings(raw: unknown): ValuationSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_SETTINGS;
  const pick = <T,>(ok: (x: unknown) => boolean, ...vals: unknown[]): T => (vals.find((x) => ok(x)) as T | undefined) ?? (vals[vals.length - 1] as T);
  const w = (r.weights ?? {}) as Record<string, unknown>;
  return {
    multiple: pick<Metric>((x) => ["pbv", "pe", "mcapSales"].includes(x as string), r.multiple, d.multiple),
    targetFy: pick<number>(isTargetFy, r.targetFy, d.targetFy),
    multiplesPeriod: pick<PeriodKey>(isPeriodKey, r.multiplesPeriod, d.multiplesPeriod),
    period: pick<PeriodKey>(isPeriodKey, r.period, r.ratioPeriod, d.period),
    periodFrom: typeof r.periodFrom === "string" && ISO.test(r.periodFrom) ? r.periodFrom : null,
    historyGoldDays: pick<number>((x) => isInt(x, 1, 250), r.historyGoldDays, r.ratioGoldDays, d.historyGoldDays),
    todayGold: pick<number>(isTodayGold, r.todayGold, r.ratioGoldAt, d.todayGold),
    customGold: isGold(r.customGold) ? r.customGold : null,
    sdLevels: isSdLevels(r.sdLevels) ? { base: r.sdLevels.base, spread: r.sdLevels.spread } : d.sdLevels,
    sdLevelsBy: byCompany(r.sdLevelsBy, isSdLevels),
    bestFitBasis: r.bestFitBasis === "modelSd" ? "modelSd" : "bestFitModel",
    bestFitSdPctBy: byCompany(r.bestFitSdPctBy, isSdPct),
    weights: {
      ratio: pick<number>((x) => isInt(x, 0, 100), w.ratio, d.weights.ratio),
      bestFit: pick<number>((x) => isInt(x, 0, 100), w.bestFit, d.weights.bestFit),
      multiple: pick<number>((x) => isInt(x, 0, 100), w.multiple, d.weights.multiple),
    },
  };
}

/** Server-side check of a settings object posted by the page (today's shape only). */
export function validSettings(v: unknown): v is ValuationSettings {
  const s = v as ValuationSettings;
  const mapOk = (m: unknown, ok: (x: unknown) => boolean) =>
    !!m && typeof m === "object" && !Array.isArray(m) && Object.entries(m).every(([k, x]) => COMPANIES.some((c) => c.key === k) && ok(x));
  return (
    !!s &&
    ["pbv", "pe", "mcapSales"].includes(s.multiple) &&
    isTargetFy(s.targetFy) &&
    isPeriodKey(s.period) &&
    isPeriodKey(s.multiplesPeriod) &&
    (s.periodFrom === null || (typeof s.periodFrom === "string" && ISO.test(s.periodFrom))) &&
    isInt(s.historyGoldDays, 1, 250) &&
    isTodayGold(s.todayGold) &&
    (s.customGold === null || isGold(s.customGold)) &&
    isSdLevels(s.sdLevels) &&
    mapOk(s.sdLevelsBy, isSdLevels) &&
    (s.bestFitBasis === "bestFitModel" || s.bestFitBasis === "modelSd") &&
    mapOk(s.bestFitSdPctBy, isSdPct) &&
    !!s.weights &&
    (["ratio", "bestFit", "multiple"] as const).every((k) => isInt(s.weights[k], 0, 100))
  );
}

/** A company's SD levels: its own if set, else the default. */
export function sdLevelsFor(settings: ValuationSettings, company: CompanyKey): SdLevels {
  return settings.sdLevelsBy[company] ?? settings.sdLevels;
}

/** The Ratio / Best fit window: from the From date when set, else the period. */
export function valuationSpan(rows: AlignedRow[], settings: ValuationSettings): WindowSpan | null {
  const last = rows.at(-1)?.date;
  if (settings.periodFrom && last && settings.periodFrom < last) return windowOf(rows, { kind: "custom", from: settings.periodFrom, to: last });
  return windowOf(rows, periodOf(settings.period));
}

/** Bear / Base / Bull at the target year → one year back → today, for one multiple (fields named for FY28). */
export interface MultipleBlock {
  perShare: number | null;
  multiples: Scenario;
  fromBand: Record<ScenarioKey, boolean>;
  fy28: Scenario;
  fy27: Scenario;
  current: Scenario;
}

const map = (s: Scenario, f: (v: number) => number | null): Scenario => ({
  bear: s.bear === null ? null : f(s.bear),
  base: s.base === null ? null : f(s.base),
  bull: s.bull === null ? null : f(s.bull),
});

export function computeMultipleBlock(
  metric: Metric,
  inputs: CompanyInputs,
  band: { mean: number; sd: number } | null,
  k: Record<ScenarioKey, number> = sdOffsets(DEFAULT_SD_LEVELS)
): MultipleBlock {
  const def = MULTIPLE_METHODS[metric];
  const income = inputs[def.incomeField] ?? null;
  const shares = inputs.sharesCr ?? null;
  const perShare = income !== null && shares ? income / shares : null;
  const typed = def.fields.map((f) => inputs[f] ?? null);
  const bandAt = (k: number) => (band ? band.mean + k * band.sd : null);
  const multiples: Scenario = { bear: typed[0] ?? bandAt(k.bear), base: typed[1] ?? bandAt(k.base), bull: typed[2] ?? bandAt(k.bull) };
  const fromBand = { bear: typed[0] === null, base: typed[1] === null, bull: typed[2] === null };
  const fy28 = map(multiples, (m) => (perShare === null || m <= 0 ? null : perShare * m));
  const r27 = inputs.discountFy27 ?? null;
  const r26 = inputs.discountFy26 ?? null;
  const fy27 = map(fy28, (p) => (r27 === null ? null : p / (1 + r27)));
  const current = map(fy28, (p) => (r27 === null || r26 === null ? null : p / ((1 + r27) * (1 + r26))));
  return { perShare, multiples, fromBand, fy28, fy27, current };
}

export type MethodKey = "ratio" | "bestFit" | "multiple";

export interface TargetPriceTable {
  methods: Record<MethodKey, Scenario>;
  average: Scenario;
  /** Each method's share of the Base average after rescaling (null when it didn't count). */
  shares: Record<MethodKey, number | null>;
  /** The SD levels used for this company, whether they are its own, and each scenario's offset. */
  levels: SdLevels;
  ownLevels: boolean;
  k: Record<ScenarioKey, number>;
  /** Today's gold used by Ratio and Best fit model (null: no gold, or Custom with nothing typed). */
  gold: number | null;
  ratio: { n: number; mean: number; sd: number; from: string } | null;
  bestFit: {
    n: number;
    r2: number;
    slope: number;
    intercept: number;
    from: string;
    /** The line read at today's gold (the regression target) and the SD % used (a fraction), auto or typed. */
    target: number | null;
    sd: number;
    autoSd: number;
    typed: boolean;
    /** Model SD: the line at the latest history gold average, and close ÷ line's mean and SD. */
    modelValue: number;
    ratioMean: number;
    ratioSd: number;
  } | null;
  block: MultipleBlock;
}

/** Average of the last n golds (n = 1: the latest). */
export function goldAt(rows: AlignedRow[], n: number): number | null {
  if (!rows.length) return null;
  const tail = rows.slice(-n).map((r) => r.gold);
  return tail.reduce((a, b) => a + b, 0) / tail.length;
}

/** One value per scenario from its SD offset. */
function atLevels(k: Record<ScenarioKey, number>, f: (kk: number) => number | null): Scenario {
  const v = (kk: number) => {
    const x = f(kk);
    return x === null || !Number.isFinite(x) ? null : x;
  };
  return { bear: v(k.bear), base: v(k.base), bull: v(k.bull) };
}

/** Today's gold per the setting: a typed price, else spot or an N-day average. */
export function todayGoldOf(rows: AlignedRow[], settings: ValuationSettings): number | null {
  if (settings.todayGold === CUSTOM_GOLD) return settings.customGold;
  return goldAt(rows, settings.todayGold);
}

export function computeTargetPrices(
  rows: AlignedRow[],
  company: CompanyKey,
  settings: ValuationSettings,
  inputs: CompanyInputs,
  band: { mean: number; sd: number } | null
): TargetPriceTable {
  const empty: Scenario = { bear: null, base: null, bull: null };
  const levels = sdLevelsFor(settings, company);
  const k = sdOffsets(levels);
  const span = valuationSpan(rows, settings);
  const avg = rollingAverage(
    rows.map((r) => r.gold),
    settings.historyGoldDays
  );
  const gold = todayGoldOf(rows, settings);

  let ratio: TargetPriceTable["ratio"] = null;
  let ratioScenario = empty;
  const r = span ? computeRatio(rows, avg, span, company) : null;
  if (r && span) {
    ratio = { n: r.points.length, mean: r.mean, sd: r.sd, from: r.points[0].date };
    if (gold !== null) ratioScenario = atLevels(k, (kk) => (r.mean + kk * r.sd) * gold);
  }

  let bestFit: TargetPriceTable["bestFit"] = null;
  let fitScenario = empty;
  const g = span ? computeRegression(rows, avg, span, company) : null;
  if (g && span) {
    const typedPct = settings.bestFitSdPctBy[company];
    const typed = isSdPct(typedPct);
    const sd = typed ? typedPct / 100 : g.ratioSd;
    const target = gold === null ? null : g.fit.intercept + g.fit.slope * gold;
    bestFit = {
      n: g.fit.n,
      r2: g.fit.r2,
      slope: g.fit.slope,
      intercept: g.fit.intercept,
      from: g.points[0].date,
      target,
      sd,
      autoSd: g.ratioSd,
      typed,
      modelValue: g.current.fitted,
      ratioMean: g.ratioMean,
      ratioSd: g.ratioSd,
    };
    if (settings.bestFitBasis === "modelSd") {
      fitScenario = atLevels(k, (kk) => {
        const p = modelRatioLevel(g, kk).price;
        return p > 0 ? p : null;
      });
    } else if (target !== null) {
      // A level that would take the price to ₹0 or below (a large SD % at a wide level, or a line below 0 at a low Custom gold) is blank.
      fitScenario = atLevels(k, (kk) => {
        const factor = 1 + kk * sd;
        return factor > 0 && target * factor > 0 ? target * factor : null;
      });
    }
  }

  const block = computeMultipleBlock(settings.multiple, inputs, band, k);
  const methods: Record<MethodKey, Scenario> = { ratio: ratioScenario, bestFit: fitScenario, multiple: block.current };

  const keys: MethodKey[] = ["ratio", "bestFit", "multiple"];
  const w = settings.weights;
  const used = (s: ScenarioKey) => keys.filter((m) => methods[m][s] !== null && w[m] > 0);
  const average = { ...empty };
  for (const s of SCENARIOS) {
    const u = used(s);
    const total = u.reduce((a, m) => a + w[m], 0);
    average[s] = total > 0 ? u.reduce((a, m) => a + methods[m][s]! * w[m], 0) / total : null;
  }
  const baseUsed = used("base");
  const baseTotal = baseUsed.reduce((a, m) => a + w[m], 0);
  const shares = Object.fromEntries(keys.map((m) => [m, baseUsed.includes(m) && baseTotal > 0 ? w[m] / baseTotal : null])) as Record<MethodKey, number | null>;
  return { methods, average, shares, levels, ownLevels: Boolean(settings.sdLevelsBy[company]), k, gold, ratio, bestFit, block };
}
