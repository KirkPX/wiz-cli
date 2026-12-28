import { createSocket, type Socket } from "node:dgram";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WiZLocalClient, pilotPacket } from "../src/client-local.js";
import { powerCommand } from "../src/cli/commands/devices.js";
import { readLocalSettings, writeLocalSettings } from "../src/cli/commands/local-settings.js";

const mac = "00:11:22:33:44:55";
const host = "127.0.0.1";
let server: Socket;
let client: WiZLocalClient;
let calls: Array<{ method: string; params: object }>;
let rejectWrite: boolean;
let wifiError: number | undefined;

beforeEach(async () => {
  calls = [];
  rejectWrite = false;
  wifiError = undefined;
  server = createSocket("udp4");
  server.on("message", (message, peer) => {
    const body = JSON.parse(message.toString());
    calls.push(body);
    if (body.method === "getWifiConfig" && wifiError !== undefined) {
      server.send(JSON.stringify({ method: body.method, error: { code: wifiError } }), peer.port, peer.address);
      return;
    }
    const payload = body.method === "getSystemConfig" ? { mac: "001122334455", moduleName: "fixture", wifiPassword: "drop this" }
      : body.method === "getWifiConfig" ? { mac, ssid: "Fixture network", password: "hidden-fixture" }
      : body.method === "getPilot" ? { mac, state: true, dimming: 40, rssi: -57, ...(body.params.devices === 1 ? { devices: 2 } : {}) }
        : { success: !rejectWrite };
    server.send(Buffer.from(JSON.stringify({ method: "unrelated", result: payload })), peer.port, peer.address);
    server.send(Buffer.from(JSON.stringify({ method: body.method, result: payload })), peer.port, peer.address);
  });
  await new Promise<void>((resolve) => server.bind(0, host, resolve));
  client = new WiZLocalClient({
    port: server.address().port,
    timeoutMs: 750,
    interfaces: () => [{ address: host, netmask: "255.0.0.0" }],
  });
});

afterEach(() => new Promise<void>((resolve) => server.close(resolve)));

describe("WiZ local phone protocol", () => {
  it("finds and reads a fake bulb and exposes only allowed read fields", async () => {
    const got = await client.discover();
    expect(got).toEqual([{
      mac, address: host, model: "fixture", firmware: null, homeId: null, network: null,
    }]);
    expect(await client.getSystemConfig(host)).toEqual(got[0]);
    expect(await client.getPilot(host)).toMatchObject({ mac, state: true, dimming: 40 });
  });

  it("reads the available Wi-Fi details when the bulb lacks the dedicated method", async () => {
    wifiError = -32601;
    const output = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await readLocalSettings(host, "getWifiConfig", { json: true }, client);
      expect(JSON.parse(output.mock.calls[0]![0])).toEqual({ mac, ip: host, rssi: -57 });
      expect(calls.map(({ method }) => method)).toEqual(["getWifiConfig", "getSystemConfig", "getPilot"]);
      wifiError = -32600;
      calls = [];
      await expect(readLocalSettings(host, "getWifiConfig", { json: true }, client)).rejects.toThrow("code -32600");
      expect(calls.map(({ method }) => method)).toEqual(["getWifiConfig"]);
    } finally {
      output.mockRestore();
    }
  });

  it("writes one fake-bulb request and waits for confirmation", async () => {
    await client.setPilot(host, { state: false, dimming: 25 });
    expect(calls).toEqual([{ method: "setPilot", params: { state: false, dimming: 25 } }]);
    rejectWrite = true;
    await expect(client.setPilot(host, { state: true })).rejects.toThrow("did not confirm");
    expect(calls).toHaveLength(2);
  });

  it("can sign a controlled write with the exported home key", () => {
    const packet = JSON.parse(pilotPacket({ state: true }, "12345678000000001234567800000000", 2000).toString());
    expect(packet).toMatchObject({ method: "setPilot", env: "pro", params: { state: true, sigTs: 2 } });
    expect(Buffer.from(packet.hmac, "base64")).toHaveLength(32);
    expect(packet.hmac).not.toContain("12345678");
  });

  it("previews and confirms shared power changes and checks the MAC before sending them", async () => {
    await powerCommand(host, "off", { dryRun: true, yes: true, json: true }, client);
    await expect(powerCommand(host, "off", { readOnly: true, yes: true }, client)).rejects.toThrow("Read-only");
    expect(calls.filter(({ method }) => method === "setPilot")).toEqual([]);

    await powerCommand(mac, "off", { yes: true, json: true }, client);
    await powerCommand(host, "on", { yes: true, json: true }, client);
    expect(calls.filter(({ method }) => method === "setPilot")).toEqual([
      { method: "setPilot", params: { state: false } },
      { method: "setPilot", params: { state: true } },
    ]);
  });

  it("validates user defaults and sends extra light and fan fields to the expected bulb", async () => {
    const opts = { mac, json: true, yes: true };
    await writeLocalSettings(host, "setUserConfig", {
      ...opts, dryRun: true, data: '{"startupMode":"fixture","dftDim":65,"whiteRange":[2700,6500]}',
    }, client);
    await expect(writeLocalSettings(host, "setUserConfig", {
      ...opts, data: '{"whiteRange":[6500,2700]}',
    }, client)).rejects.toThrow("valid WiZ bulb settings");
    await expect(writeLocalSettings(host, "setPilot", {
      ...opts, mac: "00:11:22:33:44:66", data: '{"fanSpeed":2}',
    }, client)).rejects.toThrow("different MAC");
    expect(calls.map(({ method }) => method)).toEqual(["getSystemConfig"]);

    await writeLocalSettings(host, "setUserConfig", {
      ...opts, data: '{"startupMode":"fixture","dftDim":65,"whiteRange":[2700,6500]}',
    }, client);
    await writeLocalSettings(host, "setPilot", { ...opts, data: '{"fanSpeed":2,"w":75,"c":50}' }, client);
    expect(calls.filter(({ method }) => method.startsWith("set"))).toEqual([
      { method: "setUserConfig", params: { startupMode: "fixture", dftDim: 65, whiteRange: [2700, 6500], userConfigTs: 0 } },
      { method: "setPilot", params: { fanSpeed: 2, w: 75, c: 50 } },
    ]);
  });

  it("sends one firmware update request after checking the bulb's MAC", async () => {
    await writeLocalSettings(host, "updateOta", { mac, json: true, yes: true }, client);
    expect(calls).toEqual([
      { method: "getSystemConfig", params: {} },
      { method: "updateOta", params: { fw: "default", force: 0 } },
    ]);
  });

  it("sends restart and factory reset once and only when allowed", async () => {
    const opts = { mac, json: true, yes: true };
    await writeLocalSettings(host, "reset", { ...opts, dryRun: true }, client);
    await expect(writeLocalSettings(host, "reboot", { ...opts, readOnly: true }, client)).rejects.toThrow("Read-only");
    expect(calls).toEqual([]);
    await writeLocalSettings(host, "reboot", opts, client);
    await writeLocalSettings(host, "reset", opts, client);
    expect(calls).toEqual([
      { method: "getSystemConfig", params: {} }, { method: "reboot", params: {} },
      { method: "getSystemConfig", params: {} }, { method: "reset", params: {} },
    ]);
  });
});

it.each([
  ["setState", { dimming: 30 }],
  ["pulse", { delta: -20, duration: 1000 }],
  ["setSystemConfig", { homeId: 12, env: "pro", rgn: "eu" }],
  ["setModelConfig", { pwmRange: [1, 100] }],
  ["setEffect", { preview: { sceneId: 4 } }],
  ["syncAmbience", { type: 1, transition: 120 }],
] as const)("guards and sends %s with its vendor fields", async (method, params) => {
  const flags = { mac, json: true, yes: true, data: JSON.stringify(params) };
  await writeLocalSettings(host, method, { ...flags, dryRun: true }, client);
  await expect(writeLocalSettings(host, method, { ...flags, readOnly: true }, client)).rejects.toThrow("Read-only");
  expect(calls).toEqual([]);
  await writeLocalSettings(host, method, flags, client);
  expect(calls).toEqual([{ method: "getSystemConfig", params: {} }, { method, params }]);
});


it("reads Wi-Fi details without emitting passwords", async () => {
  const stdout = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    await readLocalSettings(host, "getWifiConfig", { json: true }, client);
    expect(JSON.parse(stdout.mock.calls[0]![0])).toEqual({ mac, ssid: "Fixture network" });
  } finally {
    stdout.mockRestore();
  }
});


it("reads one output and refuses an untagged reply from a two-output lamp", async () => {
  await expect(client.getPilot(host, 2)).resolves.toMatchObject({ devices: 2, state: true });
  await expect(client.getPilot(host, 1)).rejects.toThrow("selected output");
  expect(calls).toEqual([
    { method: "getPilot", params: { devices: 1 } },
    { method: "getPilot", params: { devices: 0 } },
  ]);
});
