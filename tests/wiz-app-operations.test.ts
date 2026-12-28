import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { getCredentialStore, resetCredentialStore } from "../src/auth.js";
import { appOperation } from "../src/cli/commands/app.js";
import { cloudOperations } from "../src/cloud-operations.js";

const home = mkdtempSync(join(tmpdir(), "wiz-app-test-"));
const replies = [
  { id: 8, name: "Fixture bulb", pairing_token: "fixture-secret", url: "https://example.invalid/signed-clip" },
];
const baseUrl = "http://127.0.0.1:9";
const mac = "00:11:22:33:44:55";
const device = "fixture-device";
const opts = { baseUrl, json: true, yes: true };

const http = vi.fn(async (_url: string, _request: RequestInit) => Response.json({ success: true, data: replies }));
let output: ReturnType<typeof vi.spyOn>;

beforeAll(() => {
  vi.stubEnv("WIZ_API_KEY", "test-token");
  vi.stubEnv("WIZ_CLI_CREDENTIAL_STORE", "file");
  vi.stubEnv("WIZ_CLI_CREDENTIALS_FILE", join(home, "credentials.json"));
  resetCredentialStore();
  vi.stubGlobal("fetch", http);
  output = vi.spyOn(console, "log").mockImplementation(() => {});
});
beforeEach(() => { http.mockClear(); output.mockClear(); });
afterAll(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetCredentialStore();
  rmSync(home, { recursive: true, force: true });
});

it.each(Object.entries(cloudOperations))("%s sends only its expected method, route and inputs", async (name, operation) => {
  const args = Array.from(operation.path.matchAll(/\{([a-z]+)\}/g), (_, index) => String(index + 12));
  const preferred = ["state", "enabled", "home_id", "light_id", "light_ids", "name", "delta", "limit"];
  const fields = operation.fields?.split(" ") ?? [];
  const field = preferred.find((item) => fields.includes(item)) ?? fields[0] ?? "fixture";
  const sample = field === "state" || field === "enabled" ? true : field === "name" ? "Test WiZ record"
    : field.endsWith("_ids") ? [12] : 12;
  const data = JSON.stringify(name === "pulse" ? { delta: 20, duration: 1000 } : { [field]: sample });
  const flags = {
    ...opts,
    ...(operation.body ? { data } : {}),
    ...(operation.mac ? { mac } : {}),
    ...(operation.braze ? { brazeDevice: device } : {}),
    ...(operation.privateResult ? { saveAs: name } : {}),
  };

  await appOperation(name, args, { ...flags, dryRun: true });
  expect(http).not.toHaveBeenCalled();
  if (operation.method !== "GET" || operation.privateResult) {
    await expect(appOperation(name, args, { ...flags, readOnly: true })).rejects.toThrow("Read-only");
  }
  expect(http).not.toHaveBeenCalled();

  await appOperation(name, args, flags);
  expect(http).toHaveBeenCalledOnce();
  const [url, req] = http.mock.calls[0]!;
  let argument = 0;
  expect(new URL(url).pathname).toBe(operation.path.replace(/\{[a-z]+\}/g, () => args[argument++]!));
  expect(req.method).toBe(operation.method);
  expect(req.body).toBe(operation.body ? data : undefined);
  expect(new Headers(req.headers).get("WiZ-mac-address")).toBe(operation.mac ? "001122334455" : null);
  expect(new Headers(req.headers).get("WiZ-braze-device-id")).toBe(operation.braze ? device : null);
  if (operation.privateResult) expect(getCredentialStore().getApiKey(`app-result:${name}`)).toBe(JSON.stringify(replies));
  expect(JSON.stringify(output.mock.calls)).not.toMatch(/fixture-secret|signed-clip/);
});

it("rejects missing confirmation, an invented operation and path traversal", async () => {
  try {
    await appOperation("pulse", ["78"], { ...opts, yes: false, data: '{"delta":20,"duration":1000}' });
    expect(JSON.parse(output.mock.calls[0]![0])).toMatchObject({ aborted: true, changed: false });
  } finally { process.exitCode = undefined; }
  await expect(appOperation("constructor", [], opts)).rejects.toThrow("Unknown");
  await expect(appOperation("getHome", ["../other"], opts)).rejects.toThrow("identifiers");
  expect(http).not.toHaveBeenCalled();
});

it("uses a private reply as a request body without printing it", async () => {
  getCredentialStore().setApiKey("app-result:fixture", '{"password":"example-secret"}');
  await appOperation("previewLight", [], { ...opts, dataKey: "fixture" });
  expect(http.mock.calls[0]?.[1].body).toBe('{"password":"example-secret"}');
  expect(JSON.stringify(output.mock.calls)).not.toContain("example-secret");
});
