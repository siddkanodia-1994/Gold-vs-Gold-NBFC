"use client";

import "../dashboard/dashboard.css";
import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { dayLabel, inr } from "../dashboard/format";
import { tokenClaims } from "@/lib/dhan/claims";
import { parseMultiplesSheet } from "@/lib/multiples/parse-ace";
import type { MultipleRow } from "@/lib/multiples/types";

const SECRET_KEY = "gold-nbfc-admin-secret";

interface Status {
  database: boolean;
  source: "db" | "seed";
  dhan: { configured: boolean; clientId: string | null; updatedAt: string | null; expiresAt: string | null; renewError: string | null };
  rows: number;
  sessions: number;
  firstDate: string | null;
  gold: { date: string; price: number } | null;
  silver: { date: string; price: number } | null;
  muthoot: { date: string; price: number } | null;
  manappuram: { date: string; price: number } | null;
  iifl: { date: string; price: number } | null;
  missingGold: string[];
  /** When this status was fetched (ms), the "now" for the token's time left. */
  fetchedAt: number;
  multiples: Record<string, { ace: number; derived: number; lastAce: string | null; last: string | null }> | null;
}

interface PreviewRow {
  metal: "gold" | "silver";
  date: string;
  price: number;
  time: string | null;
  stored: number | null;
  status: "new" | "same" | "changed";
}

// fetch() rejects (Chrome: "Failed to fetch") only when no reply arrived at all — a dropped
// connection, VPN or blocker — never for an HTTP error, so this is the one case worth retrying.
class NetworkError extends Error {}
const NO_REPLY = "Couldn't reach the server — check your connection.";
const STATUS_RETRY_MS = [1000, 3000];

function readSecret(): string {
  try {
    return localStorage.getItem(SECRET_KEY) ?? "";
  } catch {
    return "";
  }
}

function stamp(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" }) + " IST";
}

/** "expires 19 Nov, 09:39 IST · in 23 h", flagged once fewer than 3 hours are left. */
function TokenExpiry({ iso, now, onBand = false }: { iso: string | null; now: number; onBand?: boolean }) {
  if (!iso) return <>expiry unknown</>;
  const hours = (Date.parse(iso) - now) / 3_600_000;
  const left = hours <= 0 ? `expired ${Math.max(1, Math.round(-hours))} h ago` : hours < 1 ? `in ${Math.max(1, Math.round(hours * 60))} min` : `in ${Math.round(hours)} h`;
  const text = `${hours <= 0 ? "expired" : "expires"} ${stamp(iso)} · ${left}`;
  if (hours >= 3) return <>{text}</>;
  // On the red band the warning sits on a white pill so it stays readable.
  const pill = onBand ? { background: "#fff", padding: "1px 6px", borderRadius: 3 } : {};
  return <strong style={{ color: hours <= 0 ? "#b0101a" : "var(--pl-color-warning)", ...pill }}>{text}</strong>;
}

export function AdminPanel() {
  const [secret, setSecret] = useState("");
  const [secretInput, setSecretInput] = useState("");
  const [status, setStatus] = useState<Status | null>(null);
  const [message, setMessage] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);

  useEffect(() => {
    setSecret(readSecret()); // eslint-disable-line react-hooks/set-state-in-effect
  }, []);

  const call = useCallback(
    async <T,>(path: string, body?: unknown): Promise<T> => {
      const res = await fetch(path, {
        method: body === undefined ? "GET" : "POST",
        headers: { "x-admin-secret": secret, "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      }).catch(() => {
        throw new NetworkError(NO_REPLY);
      });
      const json = await res.json().catch(() => ({}));
      if (res.status === 401) {
        try {
          localStorage.removeItem(SECRET_KEY);
        } catch {}
        setSecret("");
      }
      if (!res.ok) throw new Error(json.error ?? `Request failed (${res.status})`);
      return json as T;
    },
    [secret]
  );

  // Status is a read, so a dropped connection is retried twice (after 1 s, then 3 s) before giving up.
  const refresh = useCallback(async () => {
    setStatusError(null);
    for (let attempt = 0; ; attempt++) {
      try {
        const s = await call<Omit<Status, "fetchedAt">>("/api/admin/status");
        setStatus({ ...s, fetchedAt: Date.now() });
        return;
      } catch (err) {
        if (err instanceof NetworkError && attempt < STATUS_RETRY_MS.length) {
          await new Promise((r) => setTimeout(r, STATUS_RETRY_MS[attempt]));
          continue;
        }
        setStatusError(err instanceof Error ? err.message : "Could not load status");
        return;
      }
    }
  }, [call]);

  useEffect(() => {
    if (secret) refresh(); // eslint-disable-line react-hooks/set-state-in-effect
  }, [secret, refresh]);

  async function run(label: string, f: () => Promise<string>) {
    setBusy(label);
    setMessage(null);
    try {
      setMessage({ tone: "ok", text: await f() });
      await refresh();
    } catch (err) {
      setMessage({ tone: "bad", text: err instanceof Error ? err.message : "Failed" });
    } finally {
      setBusy(null);
    }
  }

  if (!secret) {
    return (
      <div className="aa" style={{ display: "block" }}>
        <div className="aa-body" style={{ maxWidth: 420, margin: "60px auto" }}>
          <form
            className="gn-card"
            onSubmit={(e) => {
              e.preventDefault();
              try {
                localStorage.setItem(SECRET_KEY, secretInput);
              } catch {}
              setSecret(secretInput);
            }}
          >
            <p className="gn-cap">Admin</p>
            <label className="aa-field">
              Admin secret
              <input className="aa-input" type="password" autoComplete="current-password" value={secretInput} onChange={(e) => setSecretInput(e.target.value)} />
            </label>
            <div style={{ marginTop: 12 }}>
              <button className="aa-btn" type="submit" disabled={!secretInput}>
                Unlock
              </button>
            </div>
            <p className="aa-note">Remembered in this browser until you log out.</p>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="aa" style={{ display: "block" }}>
      <div className="aa-strip">
        <span className="aa-strip-label">Gold vs Gold NBFC · Admin</span>
        <Link className="aa-chip-note" href="/">
          ← Dashboard
        </Link>
        <button
          type="button"
          className="aa-btn aa-btn--ghost"
          style={{ marginLeft: "auto" }}
          onClick={() => {
            try {
              localStorage.removeItem(SECRET_KEY);
            } catch {}
            setSecret("");
          }}
        >
          Log out
        </button>
      </div>
      <div className="aa-body" style={{ maxWidth: 1100 }}>
        {message && (
          <p className={message.tone === "ok" ? "gn-tile gn-tile--ok" : "gn-tile gn-tile--bad"} style={{ marginBottom: 16 }} role="status">
            {message.text}
          </p>
        )}
        <div className="gn-stack">
          <StatusCard status={status} error={statusError} onRetry={refresh} />
          <SpotUpload call={call} busy={busy} run={run} />
          <AceUpload call={call} busy={busy} run={run} />
          <ManualGold call={call} busy={busy} run={run} />
          <DhanCard status={status} call={call} busy={busy} run={run} />
          <SyncCard call={call} busy={busy} run={run} />
        </div>
      </div>
    </div>
  );
}

type Call = <T>(path: string, body?: unknown) => Promise<T>;
type Run = (label: string, f: () => Promise<string>) => Promise<void>;

function StatusRetry({ error, onRetry }: { error: string; onRetry: () => void }) {
  return (
    <div className="gn-tile gn-tile--bad flex flex-wrap items-center gap-3" role="status">
      <span>Status didn&apos;t load: {error}</span>
      <button type="button" className="aa-btn" onClick={onRetry}>
        Retry
      </button>
    </div>
  );
}

function StatusCard({ status, error, onRetry }: { status: Status | null; error: string | null; onRetry: () => void }) {
  if (!status) return error ? <StatusRetry error={error} onRetry={onRetry} /> : <div className="gn-card">Loading status…</div>;
  return (
    <>
      {error && <StatusRetry error={error} onRetry={onRetry} />}
      <section className="pl-panel" aria-label="Data status">
        <div className="pl-band">
          Data status <span className="pl-band-unit">{status.database ? "Neon Postgres" : "no DATABASE_URL — read-only seed history"}</span>
        </div>
        <table className="aa-kv">
          <tbody>
            <tr>
              <th>Latest Gold M spot</th>
              <td>{status.gold ? `${inr(status.gold.price)} · ${dayLabel(status.gold.date)}` : "—"}</td>
            </tr>
            <tr>
              <th>Latest Silver M spot</th>
              <td>{status.silver ? `${inr(status.silver.price)} · ${dayLabel(status.silver.date)}` : "—"}</td>
            </tr>
            <tr>
              <th>Latest Muthoot close</th>
              <td>{status.muthoot ? `${inr(status.muthoot.price, 2)} · ${dayLabel(status.muthoot.date)}` : "—"}</td>
            </tr>
            <tr>
              <th>Latest Manappuram close</th>
              <td>{status.manappuram ? `${inr(status.manappuram.price, 2)} · ${dayLabel(status.manappuram.date)}` : "—"}</td>
            </tr>
            <tr>
              <th>Latest IIFL Finance close</th>
              <td>{status.iifl ? `${inr(status.iifl.price, 2)} · ${dayLabel(status.iifl.date)}` : "—"}</td>
            </tr>
            <tr>
              <th>History</th>
              <td>
                {status.rows} dates · {status.sessions} sessions with Muthoot and Manappuram · from {status.firstDate ?? "—"}
              </td>
            </tr>
            <tr>
              <th>DHAN</th>
              <td>
                {status.dhan.configured ? (
                  <>
                    client {status.dhan.clientId} · token saved {stamp(status.dhan.updatedAt)} · <TokenExpiry iso={status.dhan.expiresAt} now={status.fetchedAt} />
                    {status.dhan.renewError && (
                      <strong style={{ color: "#b0101a" }}> · automatic renewal failed: {status.dhan.renewError}. Paste a new token below.</strong>
                    )}
                  </>
                ) : (
                  "not set"
                )}
              </td>
            </tr>
            <tr>
              <th>Sessions still on carried-forward gold (last 45 days)</th>
              <td>{status.missingGold.length ? status.missingGold.map((d) => dayLabel(d, false)).join(", ") : "none"}</td>
            </tr>
            <tr>
              <th>Multiples (PE, P/BV, Mcap/Sales)</th>
              <td>
                {status.multiples
                  ? Object.entries(status.multiples)
                      .map(([k, v]) => `${k}: Ace ${v.ace} days to ${v.lastAce ? dayLabel(v.lastAce, false) : "—"}, ${v.derived} price-updated to ${v.last ? dayLabel(v.last, false) : "—"}`)
                      .join(" · ")
                  : "not set up — run setup"}
              </td>
            </tr>
          </tbody>
        </table>
      </section>
    </>
  );
}

function SpotUpload({ call, busy, run }: { call: Call; busy: string | null; run: Run }) {
  const [text, setText] = useState<string | null>(null);
  const [fileName, setFileName] = useState("");
  const [preview, setPreview] = useState<PreviewRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function onFile(file: File | undefined) {
    setPreview(null);
    setError(null);
    if (!file) return;
    const t = await file.text();
    setText(t);
    setFileName(file.name);
    try {
      const res = await call<{ rows: PreviewRow[]; warnings: string[] }>("/api/admin/gold", { mode: "preview", text: t });
      setPreview(res.rows);
      if (res.warnings.length) setError(res.warnings.join(" "));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read the file");
    }
  }

  const changes = preview?.filter((r) => r.status !== "same") ?? [];
  return (
    <section className="pl-panel" aria-label="Upload MCX spot file">
      <div className="pl-band">
        Upload MCX Gold M / Silver M spot{" "}
        <span className="pl-band-unit">mcxindia.com → Market Data → Spot Market → GOLDM or SILVERM → download (.xls or .csv)</span>
      </div>
      <div className="aa-controls">
        <input type="file" accept=".xls,.xlsx,.csv,.htm,.html,text/csv,text/html" onChange={(e) => onFile(e.target.files?.[0])} />
        {preview && (
          <button
            type="button"
            className="aa-btn"
            disabled={busy !== null || changes.length === 0}
            onClick={() =>
              run("gold", async () => {
                const { saved } = await call<{ saved: { gold: number; silver: number } }>("/api/admin/gold", { mode: "commit", text });
                setPreview(null);
                const parts = [saved.gold ? `${saved.gold} Gold M` : "", saved.silver ? `${saved.silver} Silver M` : ""].filter(Boolean);
                return `Saved ${parts.join(" and ")} spot price${saved.gold + saved.silver === 1 ? "" : "s"} from ${fileName}.`;
              })
            }
          >
            {busy === "gold" ? "Saving…" : changes.length ? `Save ${changes.length} new / changed price${changes.length === 1 ? "" : "s"}` : "Nothing new to save"}
          </button>
        )}
      </div>
      {error && <p className="aa-warn">{error}</p>}
      {preview && (
        <div className="gn-scroll" style={{ padding: "0 12px 12px", maxHeight: 360, overflowY: "auto" }}>
          <table className="gn-grid-t">
            <thead>
              <tr>
                <th>Date</th>
                <th>Metal</th>
                <th>MCX spot</th>
                <th>Stored now</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {[...preview].reverse().map((r) => (
                <tr key={`${r.metal}-${r.date}`}>
                  <th scope="row">{dayLabel(r.date)}</th>
                  <td>{r.metal === "gold" ? "Gold M · ₹/10 g" : "Silver M · ₹/kg"}</td>
                  <td>{inr(r.price)}</td>
                  <td>{inr(r.stored)}</td>
                  <td>
                    <span className={`pl-chg pl-chg--${r.status === "new" ? "pos" : r.status === "changed" ? "neg" : "neu"}`}>{r.status}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

interface AcePreview {
  rows: MultipleRow[];
  errors: string[];
  byCompany: { company: string; n: number; from: string; to: string }[];
}

function AceUpload({ call, busy, run }: { call: Call; busy: string | null; run: Run }) {
  const [preview, setPreview] = useState<AcePreview | null>(null);
  const [fileName, setFileName] = useState("");

  async function onFile(file: File | undefined) {
    setPreview(null);
    if (!file) return;
    setFileName(file.name);
    // SheetJS is loaded only when a file is picked.
    const XLSX = await import("xlsx");
    const wb = XLSX.read(await file.arrayBuffer(), { type: "array" });
    const sheet = wb.Sheets[wb.SheetNames[0]];
    const { rows, errors } = parseMultiplesSheet(XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: null }) as unknown[][]);
    const byCompany = [...new Set(rows.map((r) => r.company))].map((company) => {
      const mine = rows.filter((r) => r.company === company);
      return { company, n: mine.length, from: mine[0].date, to: mine[mine.length - 1].date };
    });
    setPreview({ rows, errors, byCompany });
  }

  return (
    <section className="pl-panel" aria-label="Upload Ace Equity multiples">
      <div className="pl-band">
        Upload Ace Equity multiples{" "}
        <span className="pl-band-unit">one file per company · Date, Cons TTM PE(x), Cons P/BV(x), Cons MCAP/Sales(x) · Query Expression export also works</span>
      </div>
      <div className="aa-controls">
        <input type="file" accept=".xlsx,.xls" onChange={(e) => onFile(e.target.files?.[0])} />
        {preview && preview.rows.length > 0 && (
          <button
            type="button"
            className="aa-btn"
            disabled={busy !== null}
            onClick={() =>
              run("ace", async () => {
                const res = await call<{ summary: { company: string; added: number; changed: number; replacedDerived: number; to: string }[] }>("/api/admin/multiples", {
                  rows: preview.rows,
                });
                setPreview(null);
                return `Saved ${fileName}: ${res.summary
                  .map((x) => `${x.company} ${x.added} new, ${x.changed} changed, ${x.replacedDerived} price-updated days replaced (to ${dayLabel(x.to)})`)
                  .join("; ")}. Later days were re-priced on the new TTM figures.`;
              })
            }
          >
            {busy === "ace" ? "Saving…" : `Save ${preview.rows.length} rows`}
          </button>
        )}
      </div>
      {preview && (
        <div style={{ padding: "0 12px 12px" }}>
          {preview.byCompany.map((c) => (
            <p key={c.company} className="aa-note" style={{ margin: "2px 0" }}>
              {c.company}: {c.n} days, {dayLabel(c.from)} → {dayLabel(c.to)}
            </p>
          ))}
          {preview.errors.length > 0 && <p className="aa-warn" style={{ padding: 0 }}>{preview.errors.join(" ")}</p>}
        </div>
      )}
    </section>
  );
}

function ManualGold({ call, busy, run }: { call: Call; busy: string | null; run: Run }) {
  const [date, setDate] = useState("");
  const [price, setPrice] = useState("");
  function submit(e: FormEvent) {
    e.preventDefault();
    run("manual", async () => {
      await call("/api/admin/gold", { mode: "manual", date, price: Number(price.replace(/,/g, "")) });
      setPrice("");
      return `Saved Gold M spot ${inr(Number(price.replace(/,/g, "")))} for ${dayLabel(date)}.`;
    });
  }
  return (
    <section className="pl-panel" aria-label="Enter a gold price">
      <div className="pl-band">
        Enter one day by hand <span className="pl-band-unit">MCX Gold M spot, ₹ per 10 g — replaces that day&apos;s stored value</span>
      </div>
      <form className="aa-controls" onSubmit={submit}>
        <label className="aa-field">
          Date
          <input className="aa-input" type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
        </label>
        <label className="aa-field">
          Gold M spot (₹/10 g)
          <input className="aa-input" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="135797" required />
        </label>
        <button className="aa-btn" type="submit" disabled={busy !== null}>
          {busy === "manual" ? "Saving…" : "Save"}
        </button>
      </form>
    </section>
  );
}

function DhanCard({ status, call, busy, run }: { status: Status | null; call: Call; busy: string | null; run: Run }) {
  const [clientId, setClientId] = useState("");
  const [token, setToken] = useState("");
  const [fromToken, setFromToken] = useState(false);
  function pasteToken(value: string) {
    setToken(value);
    const id = tokenClaims(value).clientId;
    if (id) setClientId(id);
    else if (fromToken) setClientId("");
    setFromToken(Boolean(id));
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    run("dhan", async () => {
      const res = await call<{ expiresAt: string | null; sync?: { days: number; from: string; latest: string | null }; syncError?: string }>("/api/admin/dhan", {
        clientId,
        token,
      });
      setToken("");
      setClientId("");
      setFromToken(false);
      const synced = res.sync
        ? ` Share closes synced: ${res.sync.days} sessions from ${dayLabel(res.sync.from)}${res.sync.latest ? ` to ${dayLabel(res.sync.latest)}` : ""}.`
        : ` Share closes not synced (${res.syncError ?? "unknown error"}) — press Sync now below.`;
      return `DHAN credentials tested and saved${res.expiresAt ? ` — the token expires ${stamp(res.expiresAt)}` : ""}. Every viewer's live prices and the daily sync now use them.${synced}`;
    });
  }
  return (
    <section className="pl-panel" aria-label="DHAN credentials">
      <div className="pl-band">
        DHAN credentials{" "}
        <span className="pl-band-unit">
          renews itself at about 6:00 AM and 6:30 PM IST; paste one only if that fails · Dhan Web → Profile → DhanHQ Trading APIs · last saved {stamp(status?.dhan.updatedAt ?? null)}
          {status?.dhan.configured && (
            <>
              {" · "}
              <TokenExpiry iso={status.dhan.expiresAt} now={status.fetchedAt} onBand />
            </>
          )}
        </span>
      </div>
      <form className="aa-controls" onSubmit={submit}>
        <label className="aa-field" style={{ flex: 1, minWidth: 260 }}>
          Access token
          <input className="aa-input" type="password" value={token} onChange={(e) => pasteToken(e.target.value)} autoComplete="off" required style={{ textAlign: "left" }} />
        </label>
        <label className="aa-field">
          Client ID {fromToken ? "· from token ✓" : "· optional"}
          <input
            className="aa-input"
            value={clientId}
            onChange={(e) => {
              setClientId(e.target.value);
              setFromToken(false);
            }}
            placeholder="read from the token"
            autoComplete="off"
          />
        </label>
        <button className="aa-btn" type="submit" disabled={busy !== null}>
          {busy === "dhan" ? "Testing & syncing…" : "Test & save"}
        </button>
      </form>
      <p className="aa-note" style={{ padding: "0 12px 12px", margin: 0 }}>
        Just paste the token — DHAN tokens carry the client ID, so it fills in by itself (type one only if it doesn&apos;t). The pair is checked
        with one live quote call before it&apos;s stored (encrypted), then the last 30 days of share closes are synced straight away. The token is never shown again. There is one pair for the
        whole site: saving replaces it for every viewer&apos;s live prices and the daily sync.
      </p>
    </section>
  );
}

// Where the workbook history of the other two starts.
const IIFL_HISTORY_FROM = "2021-11-01";

function SyncCard({ call, busy, run }: { call: Call; busy: string | null; run: Run }) {
  const [from, setFrom] = useState("");
  return (
    <section className="pl-panel" aria-label="Sync share prices">
      <div className="pl-band">
        Sync share closes from DHAN <span className="pl-band-unit">runs automatically at 4:05 PM and 7:05 PM IST on weekdays (last 14 days)</span>
      </div>
      <div className="aa-controls">
        <label className="aa-field">
          From (default: 30 days ago)
          <input className="aa-input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <button
          type="button"
          className="aa-btn"
          disabled={busy !== null}
          onClick={() =>
            run("sync", async () => {
              const res = await call<{ days: number; latest: string | null; from: string }>("/api/admin/sync-shares", from ? { from } : {});
              return `Stored ${res.days} sessions from ${dayLabel(res.from)}${res.latest ? ` to ${dayLabel(res.latest)}` : ""}.`;
            })
          }
        >
          {busy === "sync" ? "Syncing…" : "Sync now"}
        </button>
        <button
          type="button"
          className="aa-btn aa-btn--ghost"
          disabled={busy !== null}
          title={`IIFL Finance closes from ${dayLabel(from || IIFL_HISTORY_FROM)}, only into days that have none`}
          onClick={() =>
            run("iifl", async () => {
              const res = await call<{ days: number; filled: number; from: string }>("/api/admin/sync-shares", { company: "iifl", from: from || IIFL_HISTORY_FROM });
              return `IIFL Finance: ${res.filled} empty days filled from DHAN's ${res.days} sessions since ${dayLabel(res.from)}. No stored price was changed.`;
            })
          }
        >
          {busy === "iifl" ? "Loading…" : "Load IIFL history"}
        </button>
      </div>
    </section>
  );
}
