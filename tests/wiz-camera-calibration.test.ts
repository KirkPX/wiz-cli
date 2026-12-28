import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { getCredentialStore, resetCredentialStore } from "../src/auth.js";
import { calibrationCommand } from "../src/cli/commands/calibration.js";

it("guards both local camera calls, stores encrypted bytes privately, and saves the key reply", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "wiz-camera-"));
  vi.stubEnv("WIZ_CLI_CREDENTIAL_STORE", "file");
  vi.stubEnv("WIZ_CLI_CREDENTIALS_FILE", join(tmp, "credentials.json"));
  resetCredentialStore();
  const authCode = Buffer.from("fixture-authorization").toString("base64");
  getCredentialStore().setApiKey("app-result:calibration", JSON.stringify({ auth_code: authCode }));
  const publicKey = Buffer.alloc(32, 23).toString("base64");
  const peer = Buffer.alloc(32, 71).toString("base64");
  const output = vi.spyOn(console, "log").mockImplementation(() => {});
  const reply = new Uint8Array([19, 64, 92]);
  const fetch = vi.fn(async (url: string, _opts: RequestInit) =>
    url.endsWith("/capture") ? new Response(reply) : Response.json({ publicKey: peer }));
  vi.stubGlobal("fetch", fetch);
  try {
    const opts = { port: 8080, authKey: "calibration", yes: true, json: true };
    const file = join(tmp, "frame.bin");
    await calibrationCommand("capture", "127.0.0.1", { ...opts, output: file, dryRun: true });
    await expect(calibrationCommand("key-exchange", "127.0.0.1",
      { ...opts, readOnly: true, saveAs: "peer" })).rejects.toThrow("Read-only");
    expect(fetch).not.toHaveBeenCalled();
    await calibrationCommand("key-exchange", "127.0.0.1", { ...opts, data: JSON.stringify({ publicKey }), saveAs: "peer" });
    await calibrationCommand("capture", "127.0.0.1", { ...opts, output: file });
    expect(fetch.mock.calls.map(([url, req]) => [new URL(url).pathname, req.method])).toEqual([
      ["/key-exchange", "POST"], ["/capture", "GET"],
    ]);
    expect(new Headers(fetch.mock.calls[0]![1].headers).get("Authorization")).toBe(`Basic ${authCode}`);
    expect(getCredentialStore().getApiKey("app-result:peer")).toBe(JSON.stringify({ publicKey: peer }));
    expect([...readFileSync(file)]).toEqual([...reply]);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.stringify(output.mock.calls)).not.toContain(authCode);
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    resetCredentialStore();
    rmSync(tmp, { recursive: true, force: true });
  }
});
