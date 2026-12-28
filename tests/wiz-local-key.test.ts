import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { getLocalKey, resetCredentialStore } from "../src/auth.js";
import { localKeyCommand } from "../src/cli/commands/local-key.js";

it("exports and rotates a home key into private storage without printing it", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "wiz-key-"));
  const file = join(tmp, "credentials.json");
  const original = "01".repeat(32);
  const rotated = "21".repeat(32);
  vi.stubEnv("WIZ_CLI_CREDENTIAL_STORE", "file");
  vi.stubEnv("WIZ_CLI_CREDENTIALS_FILE", file);
  vi.stubEnv("WIZ_API_KEY", "fixture-token");
  resetCredentialStore();
  const output = vi.spyOn(console, "log").mockImplementation(() => {});
  const fetch = vi.fn(async (url: string) => Response.json({
    success: true, data: { id: 8, udp_signing_key: url.endsWith("/rotate-udp-signing-key") ? rotated : original },
  }));
  vi.stubGlobal("fetch", fetch);
  const opts = { baseUrl: "http://127.0.0.1:9", json: true, yes: true };
  try {
    await localKeyCommand(8, true, { ...opts, dryRun: true });
    await expect(localKeyCommand(8, true, { ...opts, readOnly: true })).rejects.toThrow("Read-only");
    expect(fetch).not.toHaveBeenCalled();
    await localKeyCommand(8, false, opts);
    expect(getLocalKey(8)).toBe(original);
    await localKeyCommand(8, true, opts);
    expect(getLocalKey(8)).toBe(rotated);
    expect(fetch.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
      "/api/v2/home/8", "/api/v2/home/8", "/api/v2/home/8/rotate-udp-signing-key",
    ]);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.stringify(output.mock.calls)).not.toContain(original);
    expect(JSON.stringify(output.mock.calls)).not.toContain(rotated);
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    resetCredentialStore();
    rmSync(tmp, { recursive: true, force: true });
  }
});
