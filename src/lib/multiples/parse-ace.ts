import { COMPANIES, type CompanyKey } from "../instruments";
import { ACCORD_CODES, ACE_NAMES, type MultipleRow } from "./types";

// Parses the Ace Equity "Query Expression" export (title row, header row
// Accord Code | Company Name | NDP_Date | NDP_Consolidated MCAP NS |
// NDP_Consolidated Price BV | NDP_Consolidated PE, one row per company per
// date, then a disclaimer footer). Columns are found by header name. Pure:
// the caller reads the workbook (SheetJS `sheet_to_json(ws, { header: 1, raw: true })`).

const HEADERS = {
  code: "accord code",
  date: "ndp_date",
  mcapSales: "ndp_consolidated mcap ns",
  pbv: "ndp_consolidated price bv",
  pe: "ndp_consolidated pe",
} as const;

export interface ParsedAceFile {
  rows: MultipleRow[];
  errors: string[];
}

// Excel day serial → YYYY-MM-DD without touching local time (25569 = 1970-01-01).
function serialToIso(serial: number): string {
  return new Date(Math.round(serial - 25569) * 86_400_000).toISOString().slice(0, 10);
}

function toIsoDate(v: unknown): string | null {
  if (typeof v === "number" && v > 0) return serialToIso(v);
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10);
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10);
  return null;
}

function toMultiple(v: unknown): number | null | undefined {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return undefined;
}

export function parseAceRows(sheetRows: unknown[][]): ParsedAceFile {
  const errors: string[] = [];
  const err = (m: string) => errors.length < 20 && errors.push(m);
  const headerIdx = sheetRows.findIndex((r) => r?.some((c) => typeof c === "string" && c.trim().toLowerCase() === HEADERS.code));
  if (headerIdx < 0) return { rows: [], errors: ["Header row not found: expected an 'Accord Code' column."] };
  const header = sheetRows[headerIdx].map((c) => (typeof c === "string" ? c.trim().toLowerCase() : ""));
  const col = Object.fromEntries(Object.entries(HEADERS).map(([k, name]) => [k, header.indexOf(name)])) as Record<keyof typeof HEADERS, number>;
  const missing = Object.entries(col).filter(([, i]) => i < 0).map(([k]) => HEADERS[k as keyof typeof HEADERS]);
  if (missing.length) return { rows: [], errors: [`Missing column(s): ${missing.join(", ")}.`] };

  // Optional: only needed for a company known by name.
  const nameCol = header.indexOf("company name");
  const byName = (v: unknown) => (typeof v === "string" ? ACE_NAMES[v.trim().toLowerCase().replace(/\s+(ltd\.?|limited)$/, "")] : undefined);

  const rows: MultipleRow[] = [];
  const seen = new Set<string>();
  for (let i = headerIdx + 1; i < sheetRows.length; i++) {
    const r = sheetRows[i] ?? [];
    const code = r[col.code];
    if (!(typeof code === "number" || (typeof code === "string" && /^\d+$/.test(code.trim())))) continue;
    const company = ACCORD_CODES[String(code).trim()] ?? (nameCol >= 0 ? byName(r[nameCol]) : undefined);
    if (!company) {
      err(`Row ${i + 1}: Accord Code ${code} is not Muthoot (221790), Manappuram (131213) or IIFL Finance — skipped.`);
      continue;
    }
    const date = toIsoDate(r[col.date]);
    if (!date) {
      err(`Row ${i + 1}: unreadable date.`);
      continue;
    }
    const pe = toMultiple(r[col.pe]);
    const pbv = toMultiple(r[col.pbv]);
    const mcapSales = toMultiple(r[col.mcapSales]);
    if (pe === undefined || pbv === undefined || mcapSales === undefined) {
      err(`Row ${i + 1}: a multiple is not a number.`);
      continue;
    }
    const key = `${company}|${date}`;
    if (seen.has(key)) {
      err(`Row ${i + 1}: duplicate date ${date} for ${company}.`);
      continue;
    }
    seen.add(key);
    rows.push({ company, date, pe, pbv, mcapSales });
  }
  if (!rows.length && !errors.length) errors.push("No data rows found.");
  return { rows: rows.sort((a, b) => a.company.localeCompare(b.company) || a.date.localeCompare(b.date)), errors };
}

// The per-company sheet: the company's name in the lines above a header row of
// Date | … | Cons TTM PE(x) | … | Cons P/BV(x) | … | Cons MCAP/Sales(x), one row
// per day, newest first. PE and P/BV band tables sit to the right under repeated
// names ("Date", "Cons TTM PE(x)"), so only the columns before the second "Date" are read.
const COMPANY_HEADERS = { pe: "cons ttm pe(x)", pbv: "cons p/bv(x)", mcapSales: "cons mcap/sales(x)" } as const;

/** Earlier days in a company sheet are left out, so "All" covers the same span for every company. */
export const COMPANY_SHEET_FROM = "2021-01-01";

const norm = (c: unknown) => (typeof c === "string" ? c.trim().toLowerCase().replace(/\s+/g, " ") : "");

const companyHeaderRow = (rows: unknown[][]) =>
  rows.findIndex((r) => {
    const h = (r ?? []).map(norm);
    return h.includes("date") && Object.values(COMPANY_HEADERS).some((n) => h.includes(n));
  });

function companyNamed(v: unknown): CompanyKey | undefined {
  const name = norm(v).replace(/\s+(ltd\.?|limited)$/, "");
  return COMPANIES.find((c) => c.name.toLowerCase() === name)?.key;
}

export function parseCompanySheet(sheetRows: unknown[][]): ParsedAceFile {
  const headerIdx = companyHeaderRow(sheetRows);
  if (headerIdx < 0) return { rows: [], errors: ["Header row not found: expected 'Date' and 'Cons TTM PE(x)' columns."] };
  const header = Array.from(sheetRows[headerIdx], norm);
  const dateCol = header.indexOf("date");
  const nextTable = header.indexOf("date", dateCol + 1);
  const own = nextTable < 0 ? header : header.slice(0, nextTable);
  const col = { pe: own.indexOf(COMPANY_HEADERS.pe), pbv: own.indexOf(COMPANY_HEADERS.pbv), mcapSales: own.indexOf(COMPANY_HEADERS.mcapSales) };
  const missing = (Object.keys(col) as (keyof typeof col)[]).filter((k) => col[k] < 0).map((k) => COMPANY_HEADERS[k]);
  if (missing.length) return { rows: [], errors: [`Missing column(s): ${missing.join(", ")}.`] };

  const named = new Set(sheetRows.slice(0, headerIdx).flatMap((r) => (r ?? []).flatMap((c) => companyNamed(c) ?? [])));
  if (named.size !== 1) {
    const names = COMPANIES.map((c) => c.name).join(", ");
    return { rows: [], errors: [`${named.size ? "More than one company name" : "No known company name"} above the header row: expected one of ${names}.`] };
  }
  const [company] = named;

  const errors: string[] = [];
  const err = (m: string) => errors.length < 20 && errors.push(m);
  const rows: MultipleRow[] = [];
  const seen = new Set<string>();
  for (let i = headerIdx + 1; i < sheetRows.length; i++) {
    const r = sheetRows[i] ?? [];
    const cells = [r[col.pe], r[col.pbv], r[col.mcapSales]];
    // The band tables run further down than the daily rows.
    if ([r[dateCol], ...cells].every((c) => c === null || c === undefined || c === "")) continue;
    const date = toIsoDate(r[dateCol]);
    if (!date) {
      err(`Row ${i + 1}: unreadable date.`);
      continue;
    }
    if (date < COMPANY_SHEET_FROM) continue;
    // A multiple of exactly 0 is Ace's "not available", not a value.
    const [pe, pbv, mcapSales] = cells.map(toMultiple).map((v) => (v === 0 ? null : v));
    if (pe === undefined || pbv === undefined || mcapSales === undefined) {
      err(`Row ${i + 1}: a multiple is not a number.`);
      continue;
    }
    if (pe === null && pbv === null && mcapSales === null) continue;
    if (seen.has(date)) {
      err(`Row ${i + 1}: duplicate date ${date} for ${company}.`);
      continue;
    }
    seen.add(date);
    rows.push({ company, date, pe, pbv, mcapSales });
  }
  if (!rows.length && !errors.length) errors.push("No data rows found.");
  return { rows: rows.sort((a, b) => a.date.localeCompare(b.date)), errors };
}

/** Reads the first sheet, in whichever of the two layouts it has. */
export function parseMultiplesSheet(sheetRows: unknown[][]): ParsedAceFile {
  if (companyHeaderRow(sheetRows) >= 0) return parseCompanySheet(sheetRows);
  if (sheetRows.some((r) => r?.some((c) => norm(c) === HEADERS.code))) return parseAceRows(sheetRows);
  return { rows: [], errors: ["Header row not found: expected 'Date' and 'Cons TTM PE(x)' columns, or an 'Accord Code' column."] };
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Server-side re-check of rows posted by the admin page's own parse. */
export function validateAceRows(input: unknown): { rows: MultipleRow[]; error: string | null } {
  if (!Array.isArray(input) || input.length === 0) return { rows: [], error: "No rows to upload." };
  if (input.length > 20_000) return { rows: [], error: "Too many rows." };
  const companies = new Set(COMPANIES.map((c) => c.key));
  const rows: MultipleRow[] = [];
  const seen = new Set<string>();
  for (const o of input as Record<string, unknown>[]) {
    if (typeof o?.company !== "string" || !companies.has(o.company as MultipleRow["company"])) return { rows: [], error: `Unknown company ${String(o?.company)}` };
    if (typeof o.date !== "string" || !DATE_RE.test(o.date)) return { rows: [], error: `Bad date ${String(o.date)}` };
    const key = `${o.company}|${o.date}`;
    if (seen.has(key)) return { rows: [], error: `Duplicate ${key}` };
    seen.add(key);
    const row = { company: o.company, date: o.date } as MultipleRow;
    for (const m of ["pe", "pbv", "mcapSales"] as const) {
      const v = o[m];
      if (v === null || v === undefined) row[m] = null;
      else if (typeof v === "number" && Number.isFinite(v) && Math.abs(v) < 100_000) row[m] = v;
      else return { rows: [], error: `Bad ${m} on ${o.date}` };
    }
    rows.push(row);
  }
  return { rows, error: null };
}
