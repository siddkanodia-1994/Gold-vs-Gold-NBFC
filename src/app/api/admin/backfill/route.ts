import { adminError, requireAdminSecret } from "@/lib/admin-guard";
import type { RawRow } from "@/lib/analytics/series";
import { fillHistoryGaps } from "@/lib/prices";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const positive = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v > 0;

// Older history (gold from the MCX spot history file, closes from an Ace price export), sent as rows.
// Only empty values are written — see fillHistoryGaps.
export async function POST(request: Request) {
  try {
    requireAdminSecret(request);
    const body = (await request.json()) as { rows?: unknown[]; goldSource?: string; shareSource?: string };
    if (!Array.isArray(body.rows) || body.rows.length === 0 || body.rows.length > 10_000) {
      return Response.json({ error: "Send 1–10,000 rows" }, { status: 400 });
    }
    const rows: RawRow[] = [];
    for (const x of body.rows as Record<string, unknown>[]) {
      if (typeof x?.d !== "string" || !ISO.test(x.d)) return Response.json({ error: `Bad date: ${JSON.stringify(x?.d)}` }, { status: 400 });
      const row: RawRow = { d: x.d };
      for (const f of ["g", "mu", "ma", "ii"] as const) {
        if (x[f] === undefined) continue;
        if (!positive(x[f])) return Response.json({ error: `Bad ${f} on ${x.d}` }, { status: 400 });
        row[f] = x[f] as number;
      }
      rows.push(row);
    }
    const filled = await fillHistoryGaps(rows, (body.goldSource ?? "backfill").slice(0, 16), (body.shareSource ?? "backfill").slice(0, 16));
    return Response.json({ ok: true, rows: rows.length, filled });
  } catch (err) {
    return adminError(err);
  }
}
