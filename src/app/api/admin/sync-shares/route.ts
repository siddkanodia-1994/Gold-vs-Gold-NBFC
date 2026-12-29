import { adminError, requireAdminSecret } from "@/lib/admin-guard";
import { addDays, istDate, parseLooseDate } from "@/lib/dates";
import { COMPANIES } from "@/lib/instruments";
import { loadShareHistory, syncShareCloses } from "@/lib/sync";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request: Request) {
  try {
    requireAdminSecret(request);
    const { from, company } = (await request.json().catch(() => ({}))) as { from?: string; company?: string };
    const to = istDate();
    const start = (from && parseLooseDate(from)) || addDays(to, -30);
    // With a company: its older closes only, and only into days that have none for it.
    if (company !== undefined) {
      const co = COMPANIES.find((c) => c.key === company);
      if (!co) return Response.json({ error: "Unknown company" }, { status: 400 });
      return Response.json({ ok: true, ...(await loadShareHistory(co.key, start, to)) });
    }
    return Response.json({ ok: true, ...(await syncShareCloses(start, to)) });
  } catch (err) {
    return adminError(err);
  }
}
