import { addDays, isWeekday } from "../dates";

// The Summary's "Project next quarter" switch, as on the AMC dashboard: the
// latest price is taken as the next quarter's average, and held for every
// trading day left in the current financial year.

// NSE weekday holidays, from the AMC dashboard's calendar (market-hours.ts).
// 2027 is provisional there until NSE publishes its circular. A year with no
// list just counts every weekday.
const NSE_HOLIDAYS: ReadonlySet<string> = new Set([
  "2026-12-25", // Christmas
  "2027-01-26", // Republic Day
  "2027-03-10", // Id-ul-Fitr
  "2027-03-22", // Holi
  "2027-03-26", // Good Friday
  "2027-04-14", // Dr. Baba Saheb Ambedkar Jayanti
  "2027-04-15", // Shri Ram Navami
  "2027-04-19", // Shri Mahavir Jayanti
  "2027-05-17", // Bakri Id
  "2027-06-15", // Muharram
  "2027-10-29", // Diwali Laxmi Pujan
]);

/** NSE trading days strictly after `from`, up to and including `to`. */
export function tradingDaysAfter(from: string, to: string): number {
  let n = 0;
  for (let d = addDays(from, 1); d <= to; d = addDays(d, 1)) if (isWeekday(d) && !NSE_HOLIDAYS.has(d)) n++;
  return n;
}

const QUARTER = /^Q([1-4]) FY (\d{4})$/;

/** "Q3 FY 2027" → "Q4 FY 2027"; "Q4 FY 2027" → "Q1 FY 2028". */
export function nextQuarterLabel(label: string | null | undefined): string | null {
  const m = label?.match(QUARTER);
  if (!m) return null;
  return m[1] === "4" ? `Q1 FY ${Number(m[2]) + 1}` : `Q${Number(m[1]) + 1} FY ${m[2]}`;
}

/** "Q4 FY 2027" → "Q4 FY 2026". */
export function yearAgoQuarterLabel(label: string | null | undefined): string | null {
  const m = label?.match(QUARTER);
  return m ? `Q${m[1]} FY ${Number(m[2]) - 1}` : null;
}

/** "FY 2027" → 2027. */
export function fyNumber(label: string | null | undefined): number | null {
  const m = label?.match(/^FY (\d{4})$/);
  return m ? Number(m[1]) : null;
}

export interface FyProjection {
  value: number;
  observedDays: number;
  remainingDays: number;
}

/** (Average so far × days so far + latest price × trading days left to 31 March) ÷ all days. */
export function projectFyAverage(
  observed: { value: number | null; days: number },
  latest: number | null,
  lastDate: string | null,
  fiscalYear: number
): FyProjection | null {
  if (observed.value === null || observed.days <= 0 || latest === null || !lastDate) return null;
  const remainingDays = tradingDaysAfter(lastDate, `${fiscalYear}-03-31`);
  return {
    value: (observed.value * observed.days + latest * remainingDays) / (observed.days + remainingDays),
    observedDays: observed.days,
    remainingDays,
  };
}
