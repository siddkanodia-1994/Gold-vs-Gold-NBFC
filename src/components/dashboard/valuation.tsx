"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import useSWR from "swr";
import type { AlignedRow } from "@/lib/analytics/series";
import { COMPANIES, type CompanyKey } from "@/lib/instruments";
import { METRIC_LABELS, type Metric } from "@/lib/multiples/types";
import {
  computeTargetPrices,
  CUSTOM_GOLD,
  MULTIPLE_METHODS,
  PERIOD_OPTIONS,
  periodOf,
  SCENARIOS,
  SD_BASE_OPTIONS,
  SD_SPREAD_OPTIONS,
  sdLevelsFor,
  sdLevelsText,
  sdText,
  TODAY_GOLD_OPTIONS,
  valuationSpan,
  type BestFitBasis,
  type CompanyInputs,
  type InputField,
  type MethodKey,
  type PeriodKey,
  type Scenario,
  type SdLevels,
  type ValuationSettings,
} from "@/lib/valuation/model";
import type { ValuationModelData } from "@/lib/valuation/store";
import { fiscalYearOf, fyLabel, inputsForTargetYear, targetYearOptions } from "@/lib/valuation/target-year";
import { Pct } from "./common";
import { dayLabel, inr, num } from "./format";
import { InfoLines, InfoTip } from "./info-tip";
import { companySeries, metricView, type MultiplesData } from "./multiples";

// The Valuation Model tab, laid out as the AMC dashboard's: the target-year
// table on top (FY28E by default; P/B, PE or Mcap/Sales), then the Target Price table --
// Ratio, Best fit and that multiple, Bear / Base / Bull at the SD levels,
// weighted -- with its settings beside it (as AMC's since 2026-12-03: method
// notes behind ⓘ, one SD setting with per-company levels, one shared Period /
// gold average / today's gold, Best fit model or Model SD). Anyone can view
// and try settings; saving them, and editing inputs, needs the admin password.

const SECRET_KEY = "gold-nbfc-admin-secret";
const SCENARIO_LABEL = { bear: "Bear", base: "Base", bull: "Bull" } as const;
const WEIGHT_OPTIONS = Array.from({ length: 21 }, (_, i) => i * 5);

function readSecret(): string {
  try {
    return localStorage.getItem(SECRET_KEY) ?? "";
  } catch {
    return "";
  }
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body as T;
}

/** The admin password, checked against the server before it unlocks editing. */
function useAdminSecret() {
  const [secret, setSecret] = useState("");
  useEffect(() => setSecret(readSecret()), []); // eslint-disable-line react-hooks/set-state-in-effect
  const unlock = useCallback(async (candidate: string) => {
    const res = await fetch("/api/admin/status", { headers: { "x-admin-secret": candidate } });
    if (!res.ok) throw new Error(res.status === 401 ? "Wrong password" : `Check failed (${res.status})`);
    try {
      localStorage.setItem(SECRET_KEY, candidate);
    } catch {}
    setSecret(candidate);
  }, []);
  const lock = useCallback(() => {
    try {
      localStorage.removeItem(SECRET_KEY);
    } catch {}
    setSecret("");
  }, []);
  return { secret, unlock, lock };
}

function inr0(v: number | null | undefined): string {
  return v === null || v === undefined || !Number.isFinite(v) ? "—" : num(v, 0);
}

/** A number box that saves on blur / Enter; blank saves null. `scale` maps shown → stored (rates: % → fraction). */
function SavedNumberInput({
  value,
  onSave,
  ariaLabel,
  decimals = 2,
  scale = 1,
  placeholder,
  muted,
}: {
  value: number | null;
  onSave: (v: number | null) => Promise<void>;
  ariaLabel: string;
  decimals?: number;
  scale?: number;
  placeholder?: string;
  muted?: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = value === null ? "" : String(Number((value * scale).toFixed(decimals)));
  const commit = async () => {
    if (draft === null) return;
    const text = draft.replace(/,/g, "").trim();
    setDraft(null);
    const next = text === "" ? null : Number(text);
    if (next !== null && !Number.isFinite(next)) return;
    const stored = next === null ? null : next / scale;
    if (stored === value || (stored !== null && value !== null && Math.abs(stored - value) < 1e-9)) return;
    await onSave(stored);
  };
  return (
    <input
      className={`vm-in${muted && draft === null ? " is-band" : ""}`}
      inputMode="decimal"
      aria-label={ariaLabel}
      placeholder={placeholder ?? "—"}
      value={draft ?? shown}
      onFocus={() => setDraft(shown)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        if (e.key === "Escape") {
          setDraft(null);
          (e.target as HTMLInputElement).blur();
        }
      }}
    />
  );
}

function ScenarioRow({ label, values, className, fmt = inr0 }: { label: string; values: Scenario; className?: string; fmt?: (v: number | null) => string }) {
  return (
    <tr className={className}>
      <th scope="row">{label}</th>
      {SCENARIOS.map((k) => (
        <td key={k}>{fmt(values[k])}</td>
      ))}
    </tr>
  );
}

function UpsideRow({ values, cmp }: { values: Scenario; cmp: number | null }) {
  return (
    <tr className="vs-up">
      <th scope="row">Upside</th>
      {SCENARIOS.map((k) => (
        <td key={k}>
          <Pct change={values[k] === null || !cmp ? null : values[k]! / cmp - 1} />
        </td>
      ))}
    </tr>
  );
}

function GapRow() {
  return (
    <tr className="vs-gap" aria-hidden="true">
      <td colSpan={4} />
    </tr>
  );
}

/** One value across all three columns, editable in Base (the AMC layout). */
function SharedInputRow({
  label,
  value,
  editable,
  onSave,
  decimals,
  scale = 1,
  fmt,
}: {
  label: string;
  value: number | null;
  editable: boolean;
  onSave: (v: number | null) => Promise<void>;
  decimals: number;
  scale?: number;
  fmt: (v: number | null) => string;
}) {
  return (
    <tr>
      <th scope="row">{label}</th>
      <td>{fmt(value)}</td>
      <td className={editable ? "vs-in" : undefined}>
        {editable ? <SavedNumberInput value={value} onSave={onSave} ariaLabel={label} decimals={decimals} scale={scale} /> : fmt(value)}
      </td>
      <td>{fmt(value)}</td>
    </tr>
  );
}

function Seg<T extends string>({ value, options, onChange, label }: { value: T; options: { key: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="gn-seg" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.key} type="button" aria-pressed={o.key === value} onClick={() => onChange(o.key)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

// P/B first: it's the default method for gold-loan NBFCs here.
const MULTIPLE_ORDER: Metric[] = ["pbv", "pe", "mcapSales"];
const MULTIPLE_OPTIONS = MULTIPLE_ORDER.map((m) => ({ key: m, label: METRIC_LABELS[m].short }));
const PERIOD_SEG = PERIOD_OPTIONS.map((p) => ({ key: p.key, label: p.key }));

function todayGoldText(n: number): string {
  return TODAY_GOLD_OPTIONS.find((o) => o.value === n)?.label.toLowerCase() ?? `${n}D avg`;
}

function goldDaysText(n: number): string {
  return n > 1 ? `${n}D-avg gold` : "spot gold";
}

function yearsBetween(from: string, to: string): string {
  return `${((Date.parse(to) - Date.parse(from)) / (365.25 * 86_400_000)).toFixed(1)}Y`;
}

export function ValuationSection({
  company,
  rows,
  multiples,
  multiplesPeriod,
  onMultiplesPeriod,
}: {
  company: CompanyKey;
  /** Aligned sessions with today's live point (if any) on the end. */
  rows: AlignedRow[];
  multiples: MultiplesData | null | undefined;
  /** The multiples window, shared with the Multiples tab (the dashboard holds it). */
  multiplesPeriod: PeriodKey;
  /** Picks a window for this view; null goes back to the saved default. */
  onMultiplesPeriod: (key: PeriodKey | null) => void;
}) {
  const co = COMPANIES.find((c) => c.key === company)!;
  const { data, error, mutate } = useSWR<ValuationModelData>("/api/valuation-model", fetchJson, { revalidateOnFocus: false });
  const { secret, unlock, lock } = useAdminSecret();
  const [pw, setPw] = useState("");
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [local, setLocal] = useState<Partial<ValuationSettings>>({});
  const [saving, setSaving] = useState(false);
  // "Apply to": whether an SD level change sets this company's own levels or the default.
  const [sdScope, setSdScope] = useState<"company" | "all">("all");
  const editable = Boolean(secret) && Boolean(data);

  const saved = data?.settings;
  const settings: ValuationSettings | null = useMemo(
    () => (saved ? { ...saved, ...local, multiplesPeriod, weights: { ...saved.weights, ...local.weights } } : null),
    [saved, local, multiplesPeriod]
  );
  const inputs: CompanyInputs = useMemo(() => data?.inputs[company] ?? {}, [data, company]);
  const last = rows.at(-1);
  const cmp = last ? last[company] : null;
  const cmpIsLive = Boolean(last?.live);

  // The selected multiple's 3Y band (sample SD, live point included), for blank Bear / Base / Bull cells.
  const series = useMemo(() => (multiples ? companySeries(multiples[company], last?.live && cmp ? { date: last.date, price: cmp } : null) : []), [multiples, company, last, cmp]);
  const bandFor = useCallback(
    (m: Metric) => {
      const v = metricView(series, m, periodOf(multiplesPeriod), () => cmp);
      return v ? { mean: v.bands.mean, sd: v.bands.sd, current: v.bands.current } : null;
    },
    [series, cmp, multiplesPeriod]
  );
  const band = settings ? bandFor(settings.multiple) : null;

  // The target year's net worth / PAT / revenue in the FY28E slots the model reads.
  const yearInputs = useMemo(() => (settings ? inputsForTargetYear(inputs, settings.targetFy) : inputs), [inputs, settings]);
  const table = useMemo(() => (settings ? computeTargetPrices(rows, company, settings, yearInputs, band) : null), [rows, company, settings, yearInputs, band]);

  async function post(body: unknown) {
    const res = await fetch("/api/admin/valuation-model", {
      method: "POST",
      headers: { "x-admin-secret": secret, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    if (res.status === 401) lock();
    if (!res.ok) throw new Error(json.error ?? `Save failed (${res.status})`);
    return json;
  }

  const saveField = (field: InputField) => async (value: number | null) => {
    try {
      await post({ company, field, value });
      await mutate();
      setMsg(null);
    } catch (err) {
      setMsg({ tone: "bad", text: err instanceof Error ? err.message : "Save failed" });
    }
  };

  const saveYearField = (field: InputField, fiscalYear: number) => async (value: number | null) => {
    try {
      await post({ company, field, value, fiscalYear });
      await mutate();
      setMsg(null);
    } catch (err) {
      setMsg({ tone: "bad", text: err instanceof Error ? err.message : "Save failed" });
    }
  };

  async function saveDefaults() {
    if (!settings) return;
    setSaving(true);
    try {
      await post({ settings });
      await mutate();
      setLocal({});
      onMultiplesPeriod(null);
      setMsg({ tone: "ok", text: "Saved as the default for everyone." });
    } catch (err) {
      setMsg({ tone: "bad", text: err instanceof Error ? err.message : "Save failed" });
    } finally {
      setSaving(false);
    }
  }

  if (error) return <p className="aa-note">Could not load the valuation model: {String(error.message ?? error)}</p>;
  if (!settings || !table) return <p className="aa-note">Loading the valuation model…</p>;

  const def = MULTIPLE_METHODS[settings.multiple];
  const block = table.block;
  const set = (patch: Partial<ValuationSettings>) => setLocal((s) => ({ ...s, ...patch }));
  const dirty = Object.keys(local).length > 0 || multiplesPeriod !== saved?.multiplesPeriod;
  const anchor = multiples?.[company].anchor ?? null;
  const ty = fyLabel(settings.targetFy);
  const ty1 = fyLabel(settings.targetFy - 1);
  const ty2 = fyLabel(settings.targetFy - 2);
  const incomeLabel = `${def.income} ${ty}E (₹ Cr)`;
  const yearOptions = targetYearOptions(fiscalYearOf(), settings.targetFy).map((fy) => ({ key: String(fy), label: `${fyLabel(fy)}E` }));
  const yearSeg = <Seg value={String(settings.targetFy)} options={yearOptions} onChange={(v) => set({ targetFy: Number(v) })} label="Target year" />;
  const incomeMissing = block.perShare === null && (inputs.sharesCr ?? null) !== null && (yearInputs[def.incomeField] ?? null) === null;

  const levels = table.levels;
  const coShort = co.name.split(" ")[0];
  const methodRows: { key: MethodKey; name: string; tag: string; lines: [string, string][] }[] = [
    {
      key: "ratio",
      name: "Ratio",
      tag: table.ratio ? `From ${dayLabel(table.ratio.from)} · ${table.ratio.n} sessions` : "Not enough sessions",
      lines: table.ratio
        ? [
            ["Built on", `Price ÷ ${goldDaysText(settings.historyGoldDays)}, ${table.ratio.n} sessions from ${dayLabel(table.ratio.from)}`],
            ["Mean · SD", `${table.ratio.mean.toFixed(5)} · ${table.ratio.sd.toFixed(5)} (population SD, as the Ratio tab)`],
            ["Today's gold", table.gold === null ? "Type a Custom gold price" : `${todayGoldText(settings.todayGold)} ${inr(table.gold)}`],
            ["Price", `(mean + SD level × SD) × today's gold, at ${sdLevelsText(levels)}`],
          ]
        : [["Period", "Not enough sessions in this period."]],
    },
    {
      key: "bestFit",
      name: "Best fit line",
      tag: table.bestFit
        ? settings.bestFitBasis === "modelSd"
          ? `R² ${table.bestFit.r2.toFixed(2)} · Model SD ${(table.bestFit.ratioSd * 100).toFixed(2)}%`
          : `R² ${table.bestFit.r2.toFixed(2)} · SD ${(table.bestFit.sd * 100).toFixed(2)}%${table.bestFit.typed ? " (typed)" : ""}`
        : "Not enough sessions",
      lines: table.bestFit
        ? [
            ["Line", `Price = ${table.bestFit.slope.toFixed(6)} × ${goldDaysText(settings.historyGoldDays)} ${table.bestFit.intercept < 0 ? "−" : "+"} ${num(Math.abs(table.bestFit.intercept), 2)}`],
            ["Fitted on", `${table.bestFit.n} sessions from ${dayLabel(table.bestFit.from)} · R² ${table.bestFit.r2.toFixed(2)}`],
            ...((settings.bestFitBasis === "modelSd"
              ? [
                  ["Model SD", `Today's model value ₹${num(table.bestFit.modelValue, 0)} × (mean ${table.bestFit.ratioMean.toFixed(3)} + SD level × SD ${table.bestFit.ratioSd.toFixed(3)}) of Share price ÷ Model`],
                ]
              : [
                  ["Target", table.bestFit.target === null ? "Type a Custom gold price" : `The line at today's gold (${inr(table.gold)}): ₹${num(table.bestFit.target, 0)}`],
                  ["SD %", `${(table.bestFit.sd * 100).toFixed(2)}% ${table.bestFit.typed ? `typed (auto ${(table.bestFit.autoSd * 100).toFixed(2)}%)` : "auto: the SD of Share price ÷ Model over the period"}`],
                  ["Price", "Target × (1 + SD level × SD %); a level at ₹0 or below is blank"],
                ]) as [string, string][]),
            ["Levels", sdLevelsText(levels)],
          ]
        : [["Period", "Not enough sessions in this period."]],
    },
    {
      key: "multiple",
      name: def.name,
      tag: SCENARIOS.map((k) => (block.multiples[k] === null ? "—" : block.multiples[k]!.toFixed(1))).join(" / ") + "x",
      lines: [
        ["Price", `${ty}E ${def.income.toLowerCase()} × target ${METRIC_LABELS[settings.multiple].short} ÷ shares, discounted 2 periods (${ty1}, ${ty2} rates)`],
        [
          "Multiples",
          SCENARIOS.some((k) => block.fromBand[k])
            ? `Blank ones use the ${multiplesPeriod} band at ${sdLevelsText(levels)}; typed ones as entered`
            : "As typed in the table above",
        ],
        ...(block.perShare === null ? ([["Missing", `Enter the ${ty}E inputs above`]] as [string, string][]) : []),
      ],
    },
  ];
  const weightTotal = settings.weights.ratio + settings.weights.bestFit + settings.weights.multiple;
  const mix = (["ratio", "bestFit", "multiple"] as MethodKey[])
    .filter((m) => table.shares[m] !== null)
    .map((m) => `${methodRows.find((r) => r.key === m)!.name} ${Math.round(table.shares[m]! * 100)}%`)
    .join(" · ");
  const rescaled = weightTotal !== 100 || (["ratio", "bestFit", "multiple"] as MethodKey[]).some((m) => settings.weights[m] > 0 && table.shares[m] === null);

  // SD levels: on "company" a change sets this company's own levels, on "all" the default.
  const ownLevels = settings.sdLevelsBy[company] ?? null;
  const shownLevels: SdLevels = sdScope === "company" ? sdLevelsFor(settings, company) : settings.sdLevels;
  const setLevels = (patch: Partial<SdLevels>) => {
    if (sdScope === "company") set({ sdLevelsBy: { ...settings.sdLevelsBy, [company]: { ...shownLevels, ...patch } } });
    else set({ sdLevels: { ...settings.sdLevels, ...patch } });
  };
  const clearOwnLevels = () => {
    const next = { ...settings.sdLevelsBy };
    delete next[company];
    set({ sdLevelsBy: next });
  };
  const ownList = COMPANIES.filter((c) => settings.sdLevelsBy[c.key]).map((c) => `${c.name.split(" ")[0]} ${sdLevelsText(settings.sdLevelsBy[c.key]!)}`);

  // Period: the window's years for the All / From labels.
  const lastDate = rows.at(-1)?.date ?? null;
  const span = valuationSpan(rows, settings);
  const allLabel = rows.length && lastDate ? `All · ${yearsBetween(rows[0].date, lastDate)}` : "All";
  const pickTodayGold = (v: number) => {
    // Custom starts its box at the gold the previous choice gave.
    if (v === CUSTOM_GOLD && settings.customGold === null) set({ todayGold: v, customGold: table.gold === null ? null : Math.round(table.gold) });
    else set({ todayGold: v });
  };

  return (
    <div className="gn-stack">
      {msg && <p className={`gn-tile gn-tile--${msg.tone === "ok" ? "ok" : "bad"}`} style={{ margin: 0 }}>{msg.text}</p>}

      <section className="pl-panel vm" aria-label={`Valuation ${ty}E`}>
        <div className="pl-band">
          Valuation · {ty}E <span className="pl-band-unit">Bear / Base / Bull · income ₹ Cr · targets ₹ per share · {co.name}</span>
        </div>
        <div className="flex flex-wrap items-center gap-3" style={{ padding: "12px 12px 0" }}>
          <span className="gn-lbl">Method</span>
          <Seg value={settings.multiple} options={MULTIPLE_OPTIONS} onChange={(m) => set({ multiple: m })} label="Valuation multiple" />
          <span className="gn-lbl">Target year</span>
          {yearSeg}
          <span style={{ marginLeft: "auto" }} className="flex flex-wrap items-center gap-2">
            {secret ? (
              <>
                <span className="aa-live" style={{ color: "#08711e" }}>
                  EDITING
                </span>
                <button type="button" className="aa-btn aa-btn--ghost" onClick={lock}>
                  Lock
                </button>
              </>
            ) : (
              <form
                className="flex items-center gap-2"
                onSubmit={async (e) => {
                  e.preventDefault();
                  try {
                    await unlock(pw);
                    setPw("");
                    setMsg(null);
                  } catch (err) {
                    setMsg({ tone: "bad", text: err instanceof Error ? err.message : "Unlock failed" });
                  }
                }}
              >
                <input
                  className="gn-date"
                  type="password"
                  placeholder="Admin password to edit"
                  autoComplete="current-password"
                  value={pw}
                  onChange={(e) => setPw(e.target.value)}
                  style={{ width: 190 }}
                />
                <button className="aa-btn" type="submit" disabled={!pw}>
                  Unlock
                </button>
              </form>
            )}
          </span>
        </div>
        <div className="vs-grid">
          <div className="vs-block">
            <p className="vs-cap">
              <b>{def.name} method</b> {ty}E {def.income.toLowerCase()} × {METRIC_LABELS[settings.multiple].short} ÷ shares, discounted to today
            </p>
            <table className="vs-t">
              <thead>
                <tr>
                  <th scope="col">CMP {cmp === null ? "—" : `₹${num(cmp, 0)}`}</th>
                  {SCENARIOS.map((k) => (
                    <th key={k} scope="col" className={`vs-${k}`}>
                      {SCENARIO_LABEL[k]}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <SharedInputRow
                  label={incomeLabel}
                  value={yearInputs[def.incomeField] ?? null}
                  editable={editable}
                  onSave={saveYearField(def.incomeField, settings.targetFy)}
                  decimals={0}
                  fmt={inr0}
                />
                <SharedInputRow label="Shares (Cr)" value={inputs.sharesCr ?? null} editable={editable} onSave={saveField("sharesCr")} decimals={2} fmt={(x) => (x === null ? "—" : num(x, 2))} />
                <ScenarioRow label={`${def.perShare} ${ty}E (₹)`} values={{ bear: block.perShare, base: block.perShare, bull: block.perShare }} fmt={(x) => (x === null ? "—" : num(x, 1))} />
                <tr className="vs-mult">
                  <th scope="row">{def.multiple}</th>
                  {def.fields.map((f, i) => {
                    const k = SCENARIOS[i];
                    const bandValue = band ? band.mean + table.k[k] * band.sd : null;
                    const value = inputs[f] ?? null;
                    return (
                      <td key={f} className={editable ? "vs-in" : undefined}>
                        {editable ? (
                          <SavedNumberInput
                            value={value}
                            onSave={saveField(f)}
                            ariaLabel={`${def.multiple} ${k}`}
                            decimals={2}
                            placeholder={bandValue === null ? "—" : bandValue.toFixed(2)}
                            muted={value === null}
                          />
                        ) : (
                          <span style={value === null ? { color: "#686b72", fontStyle: "italic" } : undefined}>{block.multiples[k]?.toFixed(2) ?? "—"}</span>
                        )}
                      </td>
                    );
                  })}
                </tr>
                <ScenarioRow label={`Price Target ${ty}`} values={block.fy28} className="vs-strong" />
                <UpsideRow values={block.fy28} cmp={cmp} />
                <GapRow />
                <SharedInputRow
                  label={`Discount % (${ty1})`}
                  value={inputs.discountFy27 ?? null}
                  editable={editable}
                  onSave={saveField("discountFy27")}
                  decimals={2}
                  scale={100}
                  fmt={(x) => (x === null ? "—" : `${(x * 100).toFixed(1)}%`)}
                />
                <ScenarioRow label={`Target Price ${ty1}`} values={block.fy27} className="vs-strong" />
                <GapRow />
                <SharedInputRow
                  label={`Discount % (${ty2})`}
                  value={inputs.discountFy26 ?? null}
                  editable={editable}
                  onSave={saveField("discountFy26")}
                  decimals={2}
                  scale={100}
                  fmt={(x) => (x === null ? "—" : `${(x * 100).toFixed(1)}%`)}
                />
                <ScenarioRow label={`Target Price Current (${ty2})`} values={block.current} className="vs-strong" />
                <UpsideRow values={block.current} cmp={cmp} />
              </tbody>
            </table>
          </div>
          <div className="vs-block">
            <div className="flex flex-wrap items-center gap-2" style={{ marginBottom: 6 }}>
              <span className="gn-lbl">Multiples period</span>
              <Seg value={multiplesPeriod} options={PERIOD_SEG} onChange={(v: PeriodKey) => onMultiplesPeriod(v)} label="Multiples period" />
            </div>
            <p className="vs-cap">
              <b>Today, for reference</b> TTM consolidated (Ace Equity, price-updated) and each multiple&apos;s {multiplesPeriod} band · same window as the Multiples tab
            </p>
            <table className="vs-t">
              <thead>
                <tr>
                  <th scope="col">Multiple</th>
                  <th scope="col">Current</th>
                  <th scope="col">
                    {multiplesPeriod} {sdLevelsText(table.levels)}
                  </th>
                  <th scope="col">Per share (TTM)</th>
                </tr>
              </thead>
              <tbody>
                {MULTIPLE_ORDER.map((m) => {
                  const b = bandFor(m);
                  const perShare = anchor?.[m] ?? null;
                  return (
                    <tr key={m} className={m === settings.multiple ? "vs-strong" : undefined}>
                      <th scope="row">{METRIC_LABELS[m].short}</th>
                      <td>{b ? `${b.current.toFixed(2)}x` : "—"}</td>
                      <td>{b ? SCENARIOS.map((k) => (b.mean + table.k[k] * b.sd).toFixed(2)).join(" / ") : "—"}</td>
                      <td>
                        {perShare === null ? "—" : `₹${num(perShare, 1)}`}
                        <br />
                        <small style={{ color: "#686b72" }}>{METRIC_LABELS[m].perShare}</small>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
        {incomeMissing && (
          <p className="aa-warn" style={{ paddingTop: 12, paddingBottom: 0 }}>
            {incomeLabel.replace(" (₹ Cr)", "")} not entered yet for {co.name}, so the {def.name} row shows — and drops out of the weighted average.
          </p>
        )}
        <p className="aa-note" style={{ padding: "0 12px 12px" }}>
          {editable
            ? `Blue cells save straight away. Grey multiples are the chosen multiple's ${multiplesPeriod} band at the Target Price SD levels (${sdLevelsText(table.levels)}); type to override, clear to go back to the band.`
            : `Unlock with the admin password to edit. Grey italic multiples are the chosen multiple's ${multiplesPeriod} band at the Target Price SD levels (${sdLevelsText(table.levels)}), used until one is typed.`}{" "}
          Shares and discount rates are shared by all three multiples and every target year (the first rate is always the step back from the target year, the second the step after); each multiple keeps its own {ty}E figure and targets. Upsides use{" "}
          {cmpIsLive ? "today's live price" : "the last close"}.
        </p>
      </section>

      <section className="pl-panel vm" aria-label="Target price">
        <div className="pl-band">
          Target Price{" "}
          <span className="pl-band-unit">
            ₹ per share · vs {cmpIsLive ? "live price" : "last close"} {inr(cmp, 2)}
          </span>
        </div>
        <div className="tp-grid">
          <table className="tp-t">
            <colgroup>
              <col className="tp-col-method" />
              <col className="tp-col-weight" />
              <col />
              <col />
              <col />
            </colgroup>
            <thead>
              <tr>
                <th scope="col">Method</th>
                <th scope="col" className="tp-wcol">
                  Weight
                </th>
                {SCENARIOS.map((k) => (
                  <th key={k} scope="col">
                    {SCENARIO_LABEL[k]}
                    <small>{sdText(table.k[k])}</small>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {methodRows.map((r) => (
                <tr key={r.key}>
                  <th scope="row">
                    <span className="tp-m">
                      <b>{r.name}</b>
                      <InfoTip label={r.name}>
                        <InfoLines lines={r.lines} />
                      </InfoTip>
                      <span className="tp-tag" title={r.tag}>
                        {r.tag}
                      </span>
                    </span>
                  </th>
                  <td className="tp-wcol">
                    <select
                      className="vm-sel vm-w"
                      aria-label={`${r.name} weight`}
                      value={settings.weights[r.key]}
                      onChange={(e) => set({ weights: { ...settings.weights, [r.key]: Number(e.target.value) } })}
                    >
                      {WEIGHT_OPTIONS.map((w) => (
                        <option key={w} value={w}>
                          {w}%
                        </option>
                      ))}
                    </select>
                  </td>
                  {SCENARIOS.map((k) => {
                    const p = table.methods[r.key][k];
                    return (
                      <td key={k} className="vm-c">
                        <span className="vm-p">{inr0(p)}</span>
                        {p !== null && <Pct change={cmp ? p / cmp - 1 : null} />}
                      </td>
                    );
                  })}
                </tr>
              ))}
              <tr className="tp-avg">
                <th scope="row">
                  <span className="tp-m">
                    <b>Weighted average</b>
                    <InfoTip label="Weighted average">
                      <InfoLines
                        lines={[
                          ["Weights used", mix || "No method has a value yet"],
                          ["Rule", "A method with no value is left out; the others are scaled up to 100%"],
                        ]}
                      />
                    </InfoTip>
                    {rescaled && <span className="tp-tag">rescaled to 100%</span>}
                  </span>
                </th>
                <td className="tp-wcol">
                  <span className={`vm-total vm-total--${weightTotal === 100 ? "ok" : "off"}`} title={weightTotal === 100 ? undefined : "Scaled to 100%"}>
                    {weightTotal}%
                  </span>
                </td>
                {SCENARIOS.map((k) => {
                  const p = table.average[k];
                  return (
                    <td key={k} className="vm-c">
                      <span className="vm-p">{inr0(p)}</span>
                      {p !== null && <Pct change={cmp ? p / cmp - 1 : null} />}
                    </td>
                  );
                })}
              </tr>
            </tbody>
          </table>

          <div className="tp-set" role="group" aria-label="Target Price settings">
            <div className="tp-set-head">Settings</div>
            <p className="tp-grp">SD levels · all methods</p>
            <SetRow label="Apply to" note="Whether a change here sets this company's own SD levels, or the default that a company without its own levels follows.">
              <Seg
                value={sdScope}
                options={[
                  { key: "company", label: coShort },
                  { key: "all", label: "Both (default)" },
                ]}
                onChange={setSdScope}
                label="SD levels apply to"
              />
            </SetRow>
            <SetRow label="Base" note="How many SD from the mean the Base case sits.">
              <SdSelect value={shownLevels.base} options={SD_BASE_OPTIONS} text={sdText} onChange={(v) => setLevels({ base: v })} label="Base SD level" />
            </SetRow>
            <SetRow label="Bear / Bull" note={`How far Bear and Bull sit either side of Base, in SD. Now: ${sdLevelsText(shownLevels)}.`}>
              <SdSelect value={shownLevels.spread} options={SD_SPREAD_OPTIONS} text={(v) => `± ${v} SD`} onChange={(v) => setLevels({ spread: v })} label="Bear / Bull spread (SD)" />
            </SetRow>
            <div className="tp-note">
              <span>
                {sdScope === "company"
                  ? ownLevels
                    ? `${coShort}: own levels · default ${sdLevelsText(settings.sdLevels)}`
                    : `${coShort} follows the default, ${sdLevelsText(settings.sdLevels)}`
                  : "The default for a company without its own levels"}
              </span>
              <InfoTip label="SD levels">
                <p>
                  {sdScope === "company"
                    ? ownLevels
                      ? `${coShort} has its own levels (${sdLevelsText(ownLevels)}); the default is ${sdLevelsText(settings.sdLevels)}. `
                      : `${coShort} follows the default (${sdLevelsText(settings.sdLevels)}); changing the levels here gives it its own. `
                    : `The default for a company without its own levels${ownList.length ? `; own levels: ${ownList.join(", ")}` : ""}. `}
                  Saved for everyone with Save as default.
                </p>
              </InfoTip>
              {sdScope === "company" && ownLevels && (
                <button type="button" className="aa-btn aa-btn--ghost tp-mini" onClick={clearOwnLevels}>
                  Back to default
                </button>
              )}
            </div>

            <p className="tp-grp">Ratio and Best fit</p>
            <SetRow
              label="Period"
              note="One window for both methods: the Ratio's mean and SD are taken over it, and the Best fit line is fitted on it. From picks a start date; the window runs to the latest session."
            >
              <div className="tp-period">
                <Seg
                  value={settings.periodFrom ? ("From" as const) : settings.period}
                  options={[...PERIOD_SEG.map((o) => (o.key === "All" ? { ...o, label: allLabel } : o)), { key: "From" as const, label: "From" }]}
                  onChange={(v) => {
                    if (v === "From") set({ periodFrom: span?.start ?? rows[0]?.date ?? null });
                    else set({ period: v, periodFrom: null });
                  }}
                  label="Ratio and Best fit period"
                />
                {settings.periodFrom && (
                  <span className="vm-inline">
                    <input
                      className="gn-date"
                      type="date"
                      aria-label="Period start date"
                      value={settings.periodFrom}
                      min={rows[0]?.date}
                      max={lastDate ?? undefined}
                      onChange={(e) => e.target.value && set({ periodFrom: e.target.value })}
                    />
                    {lastDate && <small>{yearsBetween(settings.periodFrom, lastDate)}</small>}
                  </span>
                )}
              </div>
            </SetRow>
            <SetRow label="History gold avg" note="In days. One setting for both methods: the Ratio is built on this gold average, and the Best fit line is fitted on it.">
              <DaysInput value={settings.historyGoldDays} onChange={(v) => set({ historyGoldDays: v })} label="History gold average (days)" />
            </SetRow>
            <SetRow
              label="Today's gold"
              note="The Ratio multiplies its mean ratio by this gold; Best fit model reads its line at it, the regression target (Model SD uses the line's own latest value). Custom takes a gold price you type (₹/10 g), the same for both companies."
            >
              <div className="vm-inline">
                <select className="vm-sel" aria-label="Today's gold" value={settings.todayGold} onChange={(e) => pickTodayGold(Number(e.target.value))}>
                  {TODAY_GOLD_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
                {settings.todayGold === CUSTOM_GOLD ? (
                  <NumberBox value={settings.customGold} onChange={(v) => set({ customGold: v })} label="Custom gold (₹/10 g)" decimals={0} />
                ) : (
                  <small>{inr(table.gold)}</small>
                )}
              </div>
            </SetRow>

            <p className="tp-grp">Best fit</p>
            <SetRow
              label="Bear / Base / Bull from"
              note={`Both use the line fitted on the Period and History gold avg above, at ${sdLevelsText(levels)}. Best fit model: the line read at Today's gold (the regression target) × (1 + SD level × the SD % below). Model SD: Share price ÷ Model at those levels × today's model value, centred on the ratio's own mean.`}
            >
              <Seg<BestFitBasis>
                value={settings.bestFitBasis}
                options={[
                  { key: "bestFitModel", label: "Best fit model" },
                  { key: "modelSd", label: "Model SD" },
                ]}
                onChange={(v) => set({ bestFitBasis: v })}
                label="Best fit Bear / Base / Bull from"
              />
            </SetRow>
            <SetRow
              label="SD % (1 SD)"
              note={`Best fit model's 1 SD move: the SD of Share price ÷ Model over the Period and History gold avg above${
                table.bestFit ? ` (${(table.bestFit.autoSd * 100).toFixed(2)}% for ${coShort})` : ""
              }. Type a % to use your own for ${coShort}; clear it to go back to the auto value. Save as default keeps it for everyone. Not used on Model SD.`}
              dim={settings.bestFitBasis === "modelSd"}
            >
              <SdPctInput
                key={company}
                typed={settings.bestFitSdPctBy[company] ?? null}
                autoSd={table.bestFit?.autoSd ?? null}
                onChange={(v) => {
                  const next = { ...settings.bestFitSdPctBy };
                  if (v === null) delete next[company];
                  else next[company] = v;
                  set({ bestFitSdPctBy: next });
                }}
                label={`Best fit SD % for ${coShort}`}
              />
            </SetRow>

            <p className="tp-grp">Multiple</p>
            <SetRow label="Method" note="The third row of the table, and the target-year table above.">
              <Seg value={settings.multiple} options={MULTIPLE_OPTIONS} onChange={(m) => set({ multiple: m })} label="Multiple method" />
            </SetRow>
            <SetRow label="Target year" note="The year the multiple's target is built on, then discounted two years back to today.">
              {yearSeg}
            </SetRow>
            <div className="tp-save">
              {editable ? (
                <>
                  <button type="button" className="aa-btn" disabled={saving || !dirty} onClick={saveDefaults}>
                    {saving ? "Saving…" : "Save as default"}
                  </button>
                  <small>{dirty ? "Every setting here is shared, for both companies and everyone" : "On the saved settings"}</small>
                </>
              ) : (
                <small>Changes here are for this view only; unlock to save them as the default.</small>
              )}
              {dirty && (
                <button
                  type="button"
                  className="aa-btn aa-btn--ghost"
                  onClick={() => {
                    setLocal({});
                    onMultiplesPeriod(null);
                  }}
                >
                  Back to saved
                </button>
              )}
            </div>
          </div>
        </div>
        {table.bestFit && table.bestFit.slope < 0 && (
          <p className="aa-warn" style={{ paddingTop: 10 }}>
            The best fit line slopes down over this period (R² {table.bestFit.r2.toFixed(2)}): a weak fit, so read its Best fit targets with care.
          </p>
        )}
        <p className="aa-note" style={{ padding: "0 12px 12px" }}>
          Gold is MCX Gold M spot (₹/10 g). The {def.name} row is the Target Price Current of the {ty}E table above; its {ty}E figure, shares, multiples and discount
          rates are edited there.
        </p>
      </section>
    </div>
  );
}

// One Target Price setting: its label with an ⓘ holding the description, then the control.
function SetRow({ label, note, dim = false, children }: { label: string; note: string; dim?: boolean; children: React.ReactNode }) {
  return (
    <div className={`tp-row${dim ? " is-dim" : ""}`}>
      <span className="tp-row-label">
        {label}
        <InfoTip label={label}>
          <p>{note}</p>
        </InfoTip>
      </span>
      <div className="tp-row-ctl">{children}</div>
    </div>
  );
}

function SdSelect({ value, options, text, onChange, label }: { value: number; options: readonly number[]; text: (v: number) => string; onChange: (v: number) => void; label: string }) {
  return (
    <select className="vm-sel" aria-label={label} value={value} onChange={(e) => onChange(Number(e.target.value))}>
      {options.map((o) => (
        <option key={o} value={o}>
          {text(o)}
        </option>
      ))}
    </select>
  );
}

/** A plain number box for a setting: commits on blur / Enter, Escape drops the edit; blank = null. */
function NumberBox({ value, onChange, label, decimals }: { value: number | null; onChange: (v: number | null) => void; label: string; decimals: number }) {
  const [draft, setDraft] = useState<string | null>(null);
  const cancelled = useRef(false);
  const shown = value === null ? "" : value.toFixed(decimals);
  const commit = () => {
    if (cancelled.current || draft === null) {
      cancelled.current = false;
      setDraft(null);
      return;
    }
    const text = draft.replace(/,/g, "").trim();
    setDraft(null);
    if (text === "") return onChange(null);
    const n = Number(text);
    if (Number.isFinite(n) && n > 0) onChange(n);
  };
  return (
    <input
      className="vm-in"
      inputMode="decimal"
      aria-label={label}
      placeholder="—"
      value={draft ?? shown}
      onFocus={() => setDraft(shown)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        if (e.key === "Escape") {
          cancelled.current = true;
          (e.target as HTMLInputElement).blur();
        }
      }}
    />
  );
}

// Best fit model's SD %: this company's typed % when there is one, else the auto SD, marked as such.
function SdPctInput({ typed, autoSd, onChange, label }: { typed: number | null; autoSd: number | null; onChange: (v: number | null) => void; label: string }) {
  const shown = typed !== null ? typed : autoSd !== null ? Number((autoSd * 100).toFixed(2)) : null;
  return (
    <div className="tp-sdpct">
      <NumberBox
        value={shown}
        onChange={(v) => {
          if (v === null) return onChange(null);
          if (v >= 100) return;
          // Committing the auto value unchanged keeps it auto.
          if (typed === null && autoSd !== null && Math.abs(v - autoSd * 100) < 0.005) return;
          onChange(v);
        }}
        label={label}
        decimals={2}
      />
      {typed === null ? (
        <small>auto</small>
      ) : (
        <button type="button" className="aa-btn aa-btn--ghost tp-mini" onClick={() => onChange(null)}>
          Auto
        </button>
      )}
    </div>
  );
}

function DaysInput({ value, onChange, label }: { value: number; onChange: (v: number) => void; label: string }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]); // eslint-disable-line react-hooks/set-state-in-effect
  return (
    <input
      className="vm-in"
      inputMode="numeric"
      aria-label={label}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        const n = parseInt(e.target.value, 10);
        if (Number.isInteger(n) && n >= 1 && n <= 250) onChange(n);
      }}
    />
  );
}
