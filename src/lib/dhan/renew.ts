import { decryptSetting, encryptSetting } from "../encryption";
import { tokenClaims } from "./claims";
import { claimRenewLease, getDhanCredentials, getStoredToken, releaseRenewLease, replaceToken, setRenewError } from "./token";

const RENEW_URL = "https://api.dhan.co/v2/RenewToken";
const PROFILE_URL = "https://api.dhan.co/v2/profile";
const TIMEOUT_MS = 15_000;
const LEASE_MS = 2 * 60_000;
// Runs are ~12 h apart, so a token skipped by one run still has time for the next.
const RENEW_WHEN_LEFT_MS = 16 * 3_600_000;

export type RenewResult =
  | { status: "renewed"; expiresAt: string | null }
  | { status: "skipped"; reason: string }
  | { status: "failed"; reason: string };

async function failed(reason: string): Promise<RenewResult> {
  console.error(`[renew-token] ${reason}`);
  await setRenewError(reason).catch(() => console.error("[renew-token] could not record the failure"));
  return { status: "failed", reason };
}

/** DHAN's error code only; its message bodies are never logged. */
async function errorCode(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as { errorCode?: unknown } | null;
  return typeof body?.errorCode === "string" ? ` ${body.errorCode.slice(0, 20)}` : "";
}

/**
 * Swaps the active token for a new 24-hour one
 * (https://docs.dhanhq.co/api/v2/authentication/renew-token). DHAN ends the old
 * token at that moment, so one run at a time holds a lease and the save is
 * retried. The token never reaches a log or a response.
 */
export async function renewDhanToken(now = Date.now(), retryDelayMs = 1000): Promise<RenewResult> {
  if (!(await claimRenewLease(now, LEASE_MS))) return { status: "skipped", reason: "another renewal is running" };
  try {
    const stored = await getStoredToken();
    if (!stored) return await failed("no token saved yet");
    let token: string;
    let clientId: string;
    try {
      token = decryptSetting(stored);
      clientId = (await getDhanCredentials()).clientId;
      encryptSetting("probe"); // proves the new token can be stored before the old one is ended
    } catch {
      return await failed("saved credentials could not be read");
    }
    const { expiresAt } = tokenClaims(token);
    if (expiresAt && expiresAt.getTime() <= now) return await failed("token already expired");
    if (expiresAt && expiresAt.getTime() - now > RENEW_WHEN_LEFT_MS) return { status: "skipped", reason: "token is still fresh" };

    let res: Response;
    try {
      res = await fetch(RENEW_URL, {
        method: "GET",
        headers: { "access-token": token, dhanClientId: clientId },
        cache: "no-store",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      return await failed("DHAN could not be reached");
    }
    if (!res.ok) return await failed(`DHAN refused it (${res.status}${await errorCode(res)})`);
    const body = (await res.json().catch(() => null)) as { accessToken?: unknown } | null;
    const renewed = typeof body?.accessToken === "string" ? body.accessToken : "";
    if (!renewed) return await failed("DHAN sent no new token");

    for (let attempt = 1; ; attempt++) {
      try {
        if (!(await replaceToken(stored, renewed))) return { status: "skipped", reason: "a new token was pasted meanwhile" };
        break;
      } catch {
        if (attempt === 4) return await failed("the new token could not be saved");
        await new Promise((r) => setTimeout(r, attempt * retryDelayMs));
      }
    }

    const check = await fetch(PROFILE_URL, { headers: { "access-token": renewed }, cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) }).catch(() => null);
    if (check && (check.status === 400 || check.status === 401 || check.status === 403)) return await failed("DHAN rejected the renewed token");
    await setRenewError("").catch(() => {});
    return { status: "renewed", expiresAt: tokenClaims(renewed).expiresAt?.toISOString() ?? null };
  } finally {
    await releaseRenewLease().catch(() => {});
  }
}
