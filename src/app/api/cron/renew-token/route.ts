import { renewDhanToken } from "@/lib/dhan/renew";

export const dynamic = "force-dynamic";
export const maxDuration = 90;

// Vercel Cron, about 6:00 AM and 6:30 PM IST every day: swaps the DHAN token
// for a new 24-hour one before it expires.
export async function GET(request: Request) {
  const expected = process.env.CRON_SECRET;
  if (!expected || request.headers.get("authorization") !== `Bearer ${expected}`) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const result = await renewDhanToken();
  return Response.json(result, { status: result.status === "failed" ? 502 : 200 });
}
