import { spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it } from "vitest";

it("shares sign-in and renewal across CLI invocations and keeps doctor headless", async () => {
  const scratch = await mkdtemp(join(process.env.HOME!, "session-test-"));
  const credentials = join(scratch, "credentials.json");
  const counts = { google: 0, signIn: 0, refresh: 0, rejectedAccess: 0 };
  let version = 1;
  let rejectedVersion: number | undefined;
  let rateLimited = false;
  let rateLimitedAt = 0;
  let retriedAt = 0;
  let rejectRefreshedAccess = false;
  let refreshUnavailable = false;
  let refuseSignIn = false;
  const server = createServer(async (request, response) => {
    const reply = (status: number, body: object) => {
      response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
    };
    if (request.url === "/api/v2/user/me") {
      if (rejectRefreshedAccess || rejectedVersion === version || request.headers.authorization !== `Bearer access-${version}`) {
        counts.rejectedAccess++;
        return reply(401, { error: "expired" });
      }
      return reply(200, { success: true, data: { id: "fixture", homes: [] } });
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const data = new URLSearchParams(Buffer.concat(chunks).toString());
    if (request.url === "/google-token") {
      counts.google++;
      return reply(200, { access_token: "fixture-google-token" });
    }
    if (request.url !== "/oauth/v2/token") return reply(404, {});
    switch (data.get("grant_type")) {
      case "google_v2":
        counts.signIn++;
        await delay(120);
        if (refuseSignIn) {
          // Refuse only once the other command waits for the lock. On a busy machine it can start
          // so late that it is a new sign-in, not a shared one.
          for (let i = 0; i < 80 && !(await readdir(scratch)).some((name) => name.startsWith(".wiz-session-")); i++) await delay(50);
          return reply(401, {});
        }
        break;
      case "refresh_token":
        counts.refresh++;
        if (refreshUnavailable) return reply(503, {});
        if (rateLimited) {
          rateLimited = false;
          rateLimitedAt = Date.now();
          response.writeHead(429, { "Retry-After": "0.08" }).end();
          return;
        }
        if (rateLimitedAt && !retriedAt) retriedAt = Date.now();
        if (data.get("refresh_token") !== `refresh-${version}`) return reply(400, { error: "invalid_grant" });
        await delay(120);
        version++;
        break;
      default:
        return reply(400, {});
    }
    reply(200, { access_token: `access-${version}`, refresh_token: `refresh-${version}`, expires_in: 3600, refresh_expires_in: 7200 });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing fake server address");
  const origin = `http://127.0.0.1:${address.port}`;
  const preload = `data:text/javascript,${encodeURIComponent(`
    const original = globalThis.fetch;
    globalThis.fetch = (input, options) => {
      const url = new URL(input);
      if (url.origin === "https://api.wiz.world") return original(${JSON.stringify(origin)} + url.pathname + url.search, options);
      if (url.origin === "https://oauth2.googleapis.com") return original(${JSON.stringify(origin)} + "/google-token", options);
      if (url.hostname === "127.0.0.1") return original(input, options);
      throw new Error("Unexpected host in fake WiZ test");
    };
  `)}`;
  const env = {
    ...process.env,
    WIZ_BASE_URL: "https://api.wiz.world",
    WIZ_CLI_CREDENTIAL_STORE: "file",
    WIZ_CLI_CREDENTIALS_FILE: credentials,
    WIZ_CLI_CONFIG_FILE: join(scratch, "config.json"),
    WIZ_GOOGLE_CLIENT_ID: "google-fixture",
    WIZ_GOOGLE_CLIENT_SECRET: "google-fixture-secret",
    WIZ_OAUTH_CLIENT_ID: "wiz-fixture",
    WIZ_OAUTH_CLIENT_SECRET: "wiz-fixture-secret",
    WIZ_OAUTH_SCOPE: "fixture",
  };
  function run(...args: string[]) {
    return new Promise<{ code: number | null; stdout: string; stderr: string }>((done, reject) => {
      const child = spawn(process.execPath, ["--import", preload, resolve("dist/index.js"), "--json", ...args],
        { env, timeout: 8_000 });
      let stdout = "";
      let stderr = "";
      let responded = false;
      child.stdout.on("data", (chunk) => { stdout += chunk; });
      child.stderr.on("data", (chunk) => {
        stderr += chunk;
        const match = /Open (http:\/\/127\.0\.0\.1:\d+) in a browser/.exec(stderr);
        if (!match || responded) return;
        responded = true;
        void (async () => {
          const redirect = await fetch(match[1]!, { redirect: "manual" });
          const google = new URL(redirect.headers.get("location")!);
          const callback = new URL(google.searchParams.get("redirect_uri")!);
          callback.searchParams.set("state", google.searchParams.get("state")!);
          callback.searchParams.set("code", "fake-code");
          expect((await fetch(callback)).ok).toBe(true);
        })().catch(reject);
      });
      child.on("error", reject);
      child.on("close", (code) => done({ code, stdout, stderr }));
    });
  }

  try {
    const signIns = await Promise.all([run("login", "--google"), run("login", "--google")]);
    expect(signIns.map((result) => result.code)).toEqual([0, 0]);
    expect(signIns.filter((result) => JSON.parse(result.stdout).changed === false)).toHaveLength(1);
    const issued = JSON.parse(Object.values(JSON.parse(await readFile(credentials, "utf8")))[0] as string);
    expect(issued.expiresAt).toBeGreaterThan(Date.now());
    expect(issued.refreshExpiresAt).toBeGreaterThan(issued.expiresAt);

    for (const command of ["whoami", "doctor", "whoami"]) {
      const result = await run("--verbose", command);
      if (command === "doctor") {
        expect(JSON.parse(result.stdout).checks).toContainEqual(expect.objectContaining({ name: "WiZ cloud", ok: true }));
      } else {
        expect(result.code, result.stderr).toBe(0);
      }
      expect(result.stderr).toContain("Using the saved WiZ session.");
    }
    const reads = await Promise.all([run("whoami"), run("whoami")]);
    expect(reads.map((result) => result.code)).toEqual([0, 0]);
    expect(counts).toEqual({ google: 1, signIn: 1, refresh: 0, rejectedAccess: 0 });

    // Force expiry in the store. Both callers must use the same rotated token.
    const disk = JSON.parse(await readFile(credentials, "utf8"));
    const name = Object.keys(disk)[0]!;
    disk[name] = JSON.stringify({ ...issued, expiresAt: Date.now() - 1 });
    await writeFile(credentials, JSON.stringify(disk));
    rateLimited = true;
    const renewed = await Promise.all([run("whoami"), run("whoami")]);
    expect(renewed.map((result) => result.code)).toEqual([0, 0]);
    expect(counts.refresh).toBe(2); // one refresh flow, including its 429 retry
    expect(retriedAt - rateLimitedAt).toBeGreaterThanOrEqual(75);
    expect(counts.rejectedAccess).toBe(0);

    rejectedVersion = version;
    expect((await run("whoami")).code).toBe(0);
    expect(counts.refresh).toBe(3);
    expect(counts.rejectedAccess).toBe(1);

    rejectRefreshedAccess = true;
    expect((await run("whoami")).code).toBe(1);
    expect(counts.refresh).toBe(4);
    expect(counts.rejectedAccess).toBe(3);
    expect(counts.signIn).toBe(1);
    expect(counts.google).toBe(1);

    // A token service outage must neither erase the session nor start sign-in.
    refreshUnavailable = true;
    const unavailable = await Promise.all([run("whoami"), run("whoami")]);
    expect(unavailable.map((result) => result.code)).toEqual([1, 1]);
    expect(counts.refresh).toBe(5);
    expect(counts.signIn).toBe(1);
    const saved = JSON.parse(JSON.parse(await readFile(credentials, "utf8"))[name]);
    expect(saved).toMatchObject({ accessToken: `access-${version}`, refreshToken: `refresh-${version}`, retryReason: "temporary" });

    expect((await run("auth", "--logout")).code).toBe(0);
    expect((await run("whoami")).code).toBe(1);
    await expect(readFile(credentials)).rejects.toMatchObject({ code: "ENOENT" });

    refuseSignIn = true;
    const refused = await Promise.all([run("login", "--google"), run("login", "--google")]);
    expect(refused.map((result) => result.code)).toEqual([1, 1]);
    expect(counts.signIn).toBe(2); // exactly one more exchange for both callers
  } finally {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    await rm(scratch, { recursive: true, force: true });
  }
});
