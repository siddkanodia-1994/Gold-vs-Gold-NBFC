import { beforeEach, describe, expect, it, vi } from "vitest";

const NOW = Date.parse("2026-12-31T13:00:00Z");
const jwt = (hoursLeft: number, n = 0) => `h.${Buffer.from(JSON.stringify({ exp: NOW / 1000 + hoursLeft * 3600, dhanClientId: "1100000001", n })).toString("base64url")}.s`;

const store = vi.hoisted(() => ({ token: null as string | null, error: "", leased: false, saveFailures: 0 }));
vi.mock("../encryption", () => ({ encryptSetting: (v: string) => `enc:${v}`, decryptSetting: (v: string) => v.replace(/^enc:/, "") }));
vi.mock("./token", () => ({
  claimRenewLease: async () => (store.leased ? false : (store.leased = true)),
  releaseRenewLease: async () => void (store.leased = false),
  getStoredToken: async () => store.token,
  getDhanCredentials: async () => ({ clientId: "1100000001", token: "" }),
  setRenewError: async (e: string) => void (store.error = e),
  replaceToken: async (prev: string, next: string) => {
    if (store.saveFailures-- > 0) throw new Error("db down");
    if (store.token !== prev) return false;
    store.token = `enc:${next}`;
    return true;
  },
}));

import { renewDhanToken } from "./renew";

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const renewCalls = () => fetchMock.mock.calls.filter(([u]) => u.endsWith("/RenewToken"));

beforeEach(() => {
  Object.assign(store, { token: `enc:${jwt(12)}`, error: "", leased: false, saveFailures: 0 });
  fetchMock.mockReset().mockImplementation(async (url) => (url.endsWith("/RenewToken") ? reply({ accessToken: jwt(24, 1) }) : reply({})));
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("renewDhanToken", () => {
  it("sends DHAN's documented request and stores the new token encrypted", async () => {
    store.error = "old failure";
    expect(await renewDhanToken(NOW, 0)).toEqual({ status: "renewed", expiresAt: "2027-01-01T13:00:00.000Z" });
    const [url, init] = renewCalls()[0];
    expect(url).toBe("https://api.dhan.co/v2/RenewToken");
    expect(init?.method).toBe("GET");
    expect(init?.headers).toEqual({ "access-token": jwt(12), dhanClientId: "1100000001" });
    expect(store).toMatchObject({ token: `enc:${jwt(24, 1)}`, error: "", leased: false });
  });

  it("leaves a fresh token alone and doesn't call DHAN", async () => {
    store.token = `enc:${jwt(20)}`;
    expect((await renewDhanToken(NOW, 0)).status).toBe("skipped");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("renews once when two runs start together", async () => {
    const results = await Promise.all([renewDhanToken(NOW, 0), renewDhanToken(NOW, 0)]);
    expect(results.map((r) => r.status).sort()).toEqual(["renewed", "skipped"]);
    expect(renewCalls()).toHaveLength(1);
  });

  it("records an expired token without calling DHAN", async () => {
    store.token = `enc:${jwt(-1)}`;
    expect((await renewDhanToken(NOW, 0)).status).toBe("failed");
    expect(store.error).toBe("token already expired");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps the old token when DHAN refuses, and records only its error code", async () => {
    fetchMock.mockResolvedValue(reply({ errorCode: "DH-905", errorMessage: "private detail" }, 400));
    expect(await renewDhanToken(NOW, 0)).toEqual({ status: "failed", reason: "DHAN refused it (400 DH-905)" });
    expect(store).toMatchObject({ token: `enc:${jwt(12)}`, error: "DHAN refused it (400 DH-905)", leased: false });
  });

  it("retries the save, since the old token is already dead", async () => {
    store.saveFailures = 3;
    expect((await renewDhanToken(NOW, 0)).status).toBe("renewed");
    expect(store.token).toBe(`enc:${jwt(24, 1)}`);
  });

  it("never overwrites a token pasted during the renewal", async () => {
    fetchMock.mockImplementation(async () => {
      store.token = "enc:pasted";
      return reply({ accessToken: jwt(24, 1) });
    });
    expect((await renewDhanToken(NOW, 0)).status).toBe("skipped");
    expect(store.token).toBe("enc:pasted");
  });
});
