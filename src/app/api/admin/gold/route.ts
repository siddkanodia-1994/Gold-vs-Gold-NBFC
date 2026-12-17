import { adminError, requireAdminSecret } from "@/lib/admin-guard";
import { parseLooseDate } from "@/lib/dates";
import { parseMcxSpotFile } from "@/lib/mcx-spot";
import { loadHistory, upsertGold, upsertSilver } from "@/lib/prices";

export const dynamic = "force-dynamic";

type Body =
  | { mode: "preview" | "commit"; text: string }
  | { mode: "manual"; date: string; price: number };

// MCX Spot Market file upload of Gold M, Silver M or both (preview first, then commit), or one typed-in gold price.
export async function POST(request: Request) {
  try {
    requireAdminSecret(request);
    const body = (await request.json()) as Body;
    if (body.mode === "manual") {
      const date = parseLooseDate(String(body.date ?? ""));
      const price = Number(body.price);
      if (!date || !(price > 1000)) return Response.json({ error: "Enter a date and a Gold M price in ₹ per 10 g" }, { status: 400 });
      await upsertGold([{ date, price }], "manual");
      return Response.json({ ok: true, saved: 1 });
    }

    const parsed = parseMcxSpotFile(body.text ?? "");
    if (parsed.rows.length === 0) return Response.json({ error: parsed.warnings.join(" ") || "No Gold M or Silver M rows found" }, { status: 400 });
    const stored = new Map((await loadHistory()).rows.map((r) => [r.d, r]));
    const rows = parsed.rows.map((r) => {
      const was = stored.get(r.date)?.[r.metal === "gold" ? "g" : "s"];
      return { ...r, stored: was ?? null, status: was === undefined ? "new" : was === r.price ? "same" : "changed" };
    });
    if (body.mode === "commit") {
      const toWrite = rows.filter((r) => r.status !== "same");
      const gold = await upsertGold(toWrite.filter((r) => r.metal === "gold"), "mcx_spot");
      const silver = await upsertSilver(toWrite.filter((r) => r.metal === "silver"), "mcx_spot");
      return Response.json({ ok: true, saved: { gold, silver } });
    }
    return Response.json({ rows, skipped: parsed.skipped, warnings: parsed.warnings });
  } catch (err) {
    return adminError(err);
  }
}
