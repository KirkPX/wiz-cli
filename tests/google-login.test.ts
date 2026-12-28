import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { exchangeGoogleCode, exchangeWiZToken, refreshWiZToken } from "../src/client-oauth.js";
import { receiveGoogleCode } from "../src/login/google.js";

afterEach(() => vi.restoreAllMocks());

async function startLogin() {
  let publishAddress!: (address: string) => void;
  const address = new Promise<string>((resolve) => { publishAddress = resolve; });
  const login = receiveGoogleCode("test.apps.googleusercontent.com", (message) => {
    publishAddress(message.match(/http:\/\/127\.0\.0\.1:\d+/)![0]);
  }, 3_000);
  const localUrl = await address;
  const response = await fetch(localUrl, { redirect: "manual" });
  const google = new URL(response.headers.get("location")!);
  const callback = google.searchParams.get("redirect_uri")!;
  const state = google.searchParams.get("state")!;
  return { login, localUrl, response, google, callback, state };
}

describe("Google OAuth callback", () => {
  it("uses an ephemeral listener, verifies state and returns a code bound to PKCE", async () => {
    const { login, localUrl, response, google, callback, state } = await startLogin();
    expect(response.status).toBe(302);
    expect(google.origin).toBe("https://accounts.google.com");
    expect(google.searchParams.get("scope")).toBe("email");
    expect(google.searchParams.get("code_challenge_method")).toBe("S256");
    expect(callback).toBe(`${localUrl}/oauth/google`);
    expect((await fetch(`${callback}?state=wrong&code=untrusted`)).status).toBe(403);
    expect((await fetch(`${callback}?state=${state}&state=${state}&code=duplicate`)).status).toBe(403);
    expect((await fetch(`${callback}?state=${state}`)).status).toBe(400);
    const reply = await fetch(`${callback}?state=${state}&code=one-time-test-code`);
    expect(reply.status).toBe(200);
    expect(await reply.text()).not.toContain("one-time-test-code");
    const result = await login;
    expect(result).toMatchObject({ code: "one-time-test-code", redirectUri: callback });
    expect(createHash("sha256").update(result.verifier).digest("base64url"))
      .toBe(google.searchParams.get("code_challenge"));
  });

  it("reports cancellation without echoing the provider response", async () => {
    const { login, callback, state } = await startLogin();
    const rejected = expect(login).rejects.toThrow("Google sign-in did not complete.");
    const response = await fetch(`${callback}?state=${state}&error=access_denied&error_description=private`);
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain("private");
    await rejected;
  });

  it("stops waiting when no callback arrives", async () => {
    await expect(receiveGoogleCode("test", () => undefined, 50)).rejects.toThrow("timed out");
  });
});

describe("token requests", () => {
  it("exchanges the one-time Google code and then the Google access token with WiZ", async () => {
    const send = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ access_token: "simulated-google-token" }))
      .mockResolvedValueOnce(Response.json({ access_token: "simulated-wiz-token" }));
    const google = await exchangeGoogleCode({ id: "google-client", secret: "google-secret" }, {
      code: "one-time-code", verifier: "pkce-test-verifier", redirectUri: "http://127.0.0.1:9000/oauth/google",
    });
    const wiz = await exchangeWiZToken({ id: "wiz-client", secret: "wiz-secret" }, "test-scope", google);
    expect(wiz).toEqual({ accessToken: "simulated-wiz-token", refreshToken: null });
    const [[googleUrl, googleRequest], [wizUrl, wizRequest]] = send.mock.calls;
    expect(googleUrl).toBe("https://oauth2.googleapis.com/token");
    expect(Object.fromEntries(googleRequest?.body as URLSearchParams)).toMatchObject({
      grant_type: "authorization_code", client_id: "google-client", code_verifier: "pkce-test-verifier",
    });
    expect(wizUrl).toBe("https://api.wiz.world/oauth/v2/token");
    expect(wizRequest).toMatchObject({ redirect: "manual", method: "POST" });
    expect(Object.fromEntries(wizRequest?.body as URLSearchParams)).toEqual({
      grant_type: "google_v2", scope: "test-scope", token: "simulated-google-token",
    });
    expect(new Headers(wizRequest?.headers).get("Authorization"))
      .toBe(`Basic ${Buffer.from("wiz-client:wiz-secret").toString("base64")}`);
  });

  it("keeps the refresh token WiZ returns on sign-in", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      Response.json({ access_token: "access-1", refresh_token: "refresh-1" })
    );
    const wiz = await exchangeWiZToken({ id: "c", secret: "s" }, "scope", "google-token");
    expect(wiz).toEqual({ accessToken: "access-1", refreshToken: "refresh-1" });
  });

  it("refreshes with the rotating refresh token, sending the app credentials as body fields", async () => {
    const send = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      Response.json({ access_token: "access-2", refresh_token: "refresh-2" })
    );
    const tokens = await refreshWiZToken({ id: "wiz-client", secret: "wiz-secret" }, "refresh-1");
    expect(tokens).toEqual({ accessToken: "access-2", refreshToken: "refresh-2" });
    const [[url, request]] = send.mock.calls;
    expect(url).toBe("https://api.wiz.world/oauth/v2/token");
    expect(request).toMatchObject({ redirect: "manual", method: "POST" });
    expect(Object.fromEntries(request?.body as URLSearchParams)).toEqual({
      grant_type: "refresh_token", refresh_token: "refresh-1",
      client_id: "wiz-client", client_secret: "wiz-secret",
    });
    // The refresh grant uses body credentials, not a Basic header.
    expect(new Headers(request?.headers).get("Authorization")).toBeNull();
  });

  it("does not retry or disclose credentials when WiZ refuses the request", async () => {
    const send = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ error: "secret-from-upstream" }, { status: 401 })
    );
    const result = exchangeWiZToken({ id: "test", secret: "private" }, "test-scope", "private");
    await expect(result).rejects.toThrow("HTTP 401");
    await expect(result).rejects.not.toThrow(/secret-from-upstream|private/);
    expect(send).toHaveBeenCalledTimes(1);
  });
});
