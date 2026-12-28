import { createDecipheriv, createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../src/client.js";
import { cloudInventory } from "../src/client-cloud.js";
import { setupBulb, setupPacket } from "../src/client-pairing.js";
import { reportDevices } from "../src/cli/commands/doctor-devices.js";
import { type SystemConfig, type Pilot } from "../src/client-local.js";
import { type Reporter } from "../src/cli/output.js";
import { ConfigError, NetworkError } from "../src/errors.js";
import { macSetupNetwork, withSetupWifi, type Wifi } from "../src/setup-wifi.js";

const mac = "00:11:22:33:44:55";
const address = "192.168.50.22";
const config = { baseUrl: "http://127.0.0.1:9", apiKey: "fake-key", account: "default" };
const info: SystemConfig = { mac, address, model: "fixture", firmware: null, homeId: 123, network: null };
const pilot: Pilot = {
  mac, state: true, dimming: null, temp: null, sceneId: null, r: null, g: null, b: null, rssi: null,
};
const report: Reporter = { format: "json", result: vi.fn(), line: vi.fn(), note: vi.fn(), warn: vi.fn() };

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("cloud inventory", () => {
  it("reads the dedicated lights endpoint and keeps the reported home region", async () => {
    const fetch = vi.fn(async (target: string) => {
      if (target.endsWith("/me")) return Response.json({ success: true, data: {
        id: "fixture-user", homes: [{ id: 123, region: "us" }],
      } });
      return Response.json({ success: true, data: [{ id: 45, mac_address: mac, state: true }] });
    });
    vi.stubGlobal("fetch", fetch);
    expect(await cloudInventory(new ApiClient(config))).toMatchObject({
      incomplete: false, lights: [{ mac, homeId: 123, region: "us", power: "on" }],
    });
    expect(fetch.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(["/api/v2/user/me", "/api/v2/home/123/lights"]);
  });

  it("reads the known cloud state and last report time without emitting raw fields", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (target: string) => {
      calls.push(new URL(target).pathname);
      if (target.endsWith("/me")) return Response.json({ success: true, data: {
        id: "fixture-user", homes: [{ id: 123 }],
      } });
      if (target.endsWith("/lights")) return new Response(null, { status: 404 });
      return Response.json({ success: true, data: {
        id: 123, region: "us", lights: [
          { id: 45, mac_address: mac, name: "Desk bulb", model_id: 7, connection_status: false,
            ip: address, last_report_date: "2026-01-10T02:04:05Z", secret: "ignore" },
          { id: 46, mac_address: "00:11:22:33:44:66", connection_status: true },
        ],
      } });
    }));
    const result = await cloudInventory(new ApiClient(config));
    expect(calls).toEqual(["/api/v2/user/me", "/api/v2/home/123/lights", "/api/v2/home/123"]);
    expect(result).toEqual({ incomplete: false, lights: [
      { id: 45, mac, name: "Desk bulb", address, model: "7", homeId: 123, region: "us", cloud: "offline", lastSeen: "2026-01-10T02:04:05.000Z" },
      { id: 46, mac: "00:11:22:33:44:66", name: null, address: null, model: null, homeId: 123, region: "us", cloud: "online", lastSeen: null },
    ] });
  });
});

describe("doctor repair guard and re-check", () => {
  const selected = { device: mac, address, ssid: "Example Wi-Fi", homeId: 123 };
  function deps() {
    let fixed = false;
    return {
      local: {
        discover: vi.fn(async () => fixed ? [info] : []),
        getSystemConfig: vi.fn(async () => {
          if (fixed) return info;
          throw new NetworkError({ operation: "getSystemConfig", host: address });
        }),
        getPilot: vi.fn(async () => {
          if (fixed) return pilot;
          throw new NetworkError({ operation: "getPilot", host: address });
        }),
      },
      cloud: vi.fn(async () => ({
        lights: [{ mac, name: "Desk bulb", address, model: "WiZ", homeId: 123, region: "us", cloud: fixed ? "online" as const : "offline" as const,
          lastSeen: "2026-01-10T02:04:05Z" }], incomplete: false,
      })),
      setup: vi.fn(async () => {
        fixed = true;
        return { result: "fixed" as const, address };
      }),
      password: vi.fn(() => "fake Wi-Fi password"),
    };
  }

  it("reports a known offline bulb and the exact person step with no write", async () => {
    const d = deps();
    const result = await reportDevices(selected, {}, config, report, d);
    expect(result.devices[0]).toMatchObject({ id: mac, mac, local: "no-answer", cloud: "offline", network: null });
    expect(result.findings).toContainEqual(expect.objectContaining({ id: "wiz.device-offline", target: mac,
      status: "fail", fix: expect.objectContaining({ by: "person", action: "wiz.setup", step: expect.stringContaining("five times") }),
      repair: { attempted: false, result: "skipped", detail: "" } }));
    expect(d.setup).not.toHaveBeenCalled();
  });

  it.each([
    { dryRun: true, yes: true }, { readOnly: true, yes: true }, { json: true },
  ])("does not set up a bulb when the guard refuses or previews %#", async (flags) => {
    const d = deps();
    const result = await reportDevices({ ...selected, repair: true, ...flags }, {}, config, report, d);
    expect(result.findings[0]?.repair).toMatchObject({ attempted: false, result: "skipped" });
    expect(d.setup).not.toHaveBeenCalled();
  });

  it("rechecks the bulb after guarded setup and records the outcome", async () => {
    const d = deps();
    const result = await reportDevices({ ...selected, repair: true, yes: true, wait: 4 }, {}, config, report, d);
    expect(d.setup).toHaveBeenCalledOnce();
    expect(d.setup).toHaveBeenCalledWith({ mac, ssid: "Example Wi-Fi", homeId: 123, region: "us", wait: 4,
      knownAddress: address, password: "fake Wi-Fi password", progress: expect.any(Function) });
    expect(d.local.discover).toHaveBeenCalledTimes(2);
    expect(result.devices[0]).toMatchObject({ local: "ok", cloud: "online" });
    expect(result.findings).toContainEqual(expect.objectContaining({ status: "ok",
      repair: expect.objectContaining({ attempted: true, result: "fixed" }) }));
    expect(JSON.stringify(result)).not.toContain("fake Wi-Fi password");
  });

  it("requires an explicit region when overriding the discovered home ID", async () => {
    const d = deps();
    const result = await reportDevices({ ...selected, homeId: 456, repair: true, yes: true }, {}, config, report, d);
    expect(result.findings[0]?.repair.detail).toContain("home region");
    expect(d.setup).not.toHaveBeenCalled();
  });
});

describe("WiZ hotspot setup", () => {
  it("creates the vendor payload against a fixed test vector", () => {
    const iv = Buffer.alloc(16, 3);
    const body = setupPacket("Test Wi-Fi", "longer-é-passphrase", 789, "us", iv, 2500);
    expect(body).toMatchObject({ offsets: [15, 1], hid: 789, ts: 2 });
    const key = Buffer.from(createHash("md5").update("3Ryb290Y2F4My5wN").digest("hex"), "ascii");
    const decode = (value: string) => {
      const cipher = createDecipheriv("aes-256-cbc", key, iv);
      return Buffer.concat([cipher.update(Buffer.from(value, "base64")), cipher.final()]).toString("utf8");
    };
    expect(decode(body.enc_ssid)).toBe("Test Wi-Fi");
    expect(decode(body.enc_pwd) + body.pwd).toBe("longer-é-passphrase");
  });

  it("checks the exact MAC, completes on the LAN, and verifies getPilot", async () => {
    let now = 0;
    const calls: string[] = [];
    const setup = await setupBulb({ mac, ssid: "Test Wi-Fi", password: "password", homeId: 123, region: "us", wait: 3 }, {
      connect: async (ssid, _, seconds, exchange) => {
        expect(ssid).toBe("WiZConfig_4455");
        expect(seconds).toBe(3);
        return await exchange("192.168.56.99", new AbortController().signal);
      },
      http: async (host, _, route, body) => {
        calls.push(`${host}${route}`);
        if (route === "/pairing") expect(body).toMatchObject({ hid: 123, reg: "us" });
        return { name: "fake-bulb", fw: "fake-firmware", mac, status: 5 };
      },
      local: { discover: async () => [info], getPilot: async () => pilot },
      sourceFor: () => "192.168.50.2", sleep: async () => { now += 1000; }, now: () => now,
    });
    expect(setup).toEqual({ result: "fixed", address });
    expect(calls).toEqual(["192.168.56.1/device", "192.168.56.1/pairing", "192.168.56.1/device",
      `${address}/device`, `${address}/complete`]);
  });

  it("allows the setup identity read to start late without repeating the settings write", async () => {
    const calls: string[] = [];
    let reads = 0;
    const result = await setupBulb({ mac, ssid: "Test Wi-Fi", password: "password", homeId: 123, region: "eu", wait: 3 }, {
      connect: async (_ssid, _host, _seconds, exchange) => exchange("192.168.56.99", new AbortController().signal),
      http: async (host, _, route) => {
        calls.push(route);
        if (host === "192.168.56.1" && route === "/device" && ++reads === 1) {
          throw new NetworkError({ operation: "read setup identity", host });
        }
        return { name: "fixture", fw: "fixture", mac, status: 5 };
      },
      local: { discover: async () => [info], getPilot: async () => pilot },
      sourceFor: () => "192.168.50.2", sleep: async () => undefined, now: Date.now,
    });
    expect(result).toEqual({ result: "fixed", address });
    expect(calls).toEqual(["/device", "/device", "/pairing", "/device", "/device", "/complete"]);
  });

  it("rejoins after losing the lease before the write and uses the verified setup peer", async () => {
    const setupAddress = "192.168.56.1";
    const leasedGateway = "192.168.56.2";
    let time = 0;
    let ssid = "Original Wi-Fi";
    let associating = 0;
    const calls: string[] = [];
    const wifi: Wifi = {
      current: async () => ({ ssid, profile: ssid }),
      setupGateway: async () => leasedGateway,
      addressFor: (peer) => ssid !== "Original Wi-Fi" && peer.startsWith("192.168.56.") ? "192.168.56.100" : undefined,
      join: async (network) => { ssid = network; associating++; },
      restore: async (old) => { ssid = old.ssid; },
      dispose: async () => {},
    };
    const result = await setupBulb({ mac, ssid: "Test Wi-Fi", password: "password", homeId: 123, region: "eu", wait: 15 }, {
      connect: (hotspot, host, wait, exchange, _, progress) => withSetupWifi(hotspot, host, wait, exchange, {
        open: async () => wifi, now: () => time, wait: async (ms) => { time += ms; },
      }, progress),
      http: async (peer, _, route) => {
        calls.push(`${peer}${route}`);
        if (peer === setupAddress && associating === 1) ssid = "Original Wi-Fi";
        else if (peer === setupAddress) throw new NetworkError({ operation: "read setup identity", host: peer });
        return { name: "fixture", fw: "fixture", mac, status: 5 };
      },
      local: { discover: async () => [info], getPilot: async () => pilot },
      sourceFor: () => "192.168.50.2", sleep: async () => undefined, now: () => time,
    });
    expect(associating).toBe(2);
    expect(result).toEqual({ result: "fixed", address });
    expect(calls).toEqual([
      `${setupAddress}/device`, `${setupAddress}/device`, `${leasedGateway}/device`,
      `${leasedGateway}/pairing`, `${leasedGateway}/device`, `${address}/device`, `${address}/complete`,
    ]);
  });

  it("stops before sending Wi-Fi settings if the setup peer has a different MAC", async () => {
    const http = vi.fn(async () => ({ name: "fake-bulb", fw: "fake-firmware", mac: "00:11:22:33:44:66", status: 0 }));
    await expect(setupBulb({ mac, ssid: "Test Wi-Fi", password: "password", homeId: 123, region: "us", wait: 3 }, {
      connect: async (_a, _b, _c, exchange) => exchange("192.168.56.99", new AbortController().signal),
      http, local: { discover: async () => [], getPilot: async () => pilot },
      sourceFor: () => undefined, sleep: async () => undefined, now: Date.now,
    })).rejects.toThrow("selected WiZ bulb");
    expect(http).toHaveBeenCalledOnce();
    expect(http).toHaveBeenCalledWith("192.168.56.1", "192.168.56.99", "/device");
  });

  it("uses the exact name from a macOS scan and ignores other WiZ hotspots", () => {
    expect(macSetupNetwork({ nearby: [
      { _name: "WiZConfig_4455" },
      { _name: "WiZConfig_6677", spairport_network_channel: "1 (2GHz)" },
      { _name: "WiZConfig_44AB", spairport_network_channel: "6 (2GHz)" },
    ] }, "WiZConfig_44ab")).toBe("WiZConfig_44AB");
  });

  it.each(["absent", "association", "address", "ready"] as const)(
    "separates the setup Wi-Fi stages when the fake network is %s", async (stage) => {
      let now = 0;
      let ssid = "Original Wi-Fi";
      let scans = 0;
      const progress = vi.fn();
      const wifi: Wifi = {
        current: async () => ({ ssid, profile: ssid }),
        findSetupNetwork: vi.fn(async () => {
          if (++scans === 1) throw new ConfigError("A fake Wi-Fi scan timed out.");
          return stage !== "absent" ? "WiZConfig_44AB" : undefined;
        }),
        join: vi.fn(async (name) => { if (stage !== "association") ssid = name; }),
        addressFor: () => stage === "ready" && now >= 11_000 ? "192.168.56.99" : undefined,
        restore: vi.fn(async (original) => { ssid = original.ssid; }),
        dispose: vi.fn(async () => {}),
      };
      const request = vi.fn(async () => true);
      const setup = withSetupWifi("WiZConfig_44ab", "192.168.56.1", 2, request, {
        open: async () => wifi, now: () => now, wait: async (ms) => { now += ms; },
      }, progress);
      if (stage === "absent") await expect(setup).resolves.toBeNull();
      if (stage === "association") await expect(setup).rejects.toThrow("saw the bulb’s setup Wi-Fi but could not join");
      if (stage === "address") await expect(setup).rejects.toThrow("did not get an address");
      if (stage === "ready") await expect(setup).resolves.toBe(true);
      expect(progress).toHaveBeenNthCalledWith(1, "Listening for the selected bulb’s setup Wi-Fi.");
      if (stage === "absent") expect(wifi.join).not.toHaveBeenCalled();
      else expect(wifi.join).toHaveBeenCalledExactlyOnceWith("WiZConfig_44AB");
      expect(request).toHaveBeenCalledTimes(stage === "ready" ? 1 : 0);
      expect(wifi.dispose).toHaveBeenCalledOnce();
      expect(ssid).toBe("Original Wi-Fi");
    },
  );

  it("restores the computer’s original network when setup fails", async () => {
    let ssid = "Original Wi-Fi";
    const wifi: Wifi = {
      current: async () => ({ ssid, profile: ssid }),
      addressFor: () => "192.168.56.99",
      join: async (network) => { ssid = network; },
      restore: vi.fn(async (previous) => { ssid = previous.ssid; }),
      dispose: vi.fn(async () => {}),
    };
    await expect(withSetupWifi("WiZConfig_4455", "192.168.56.1", 1, async () => {
      throw new NetworkError({ operation: "test pairing", host: "192.168.56.1" });
    }, { open: async () => wifi, wait: async () => undefined })).rejects.toThrow("test pairing");
    expect(wifi.restore).toHaveBeenCalledOnce();
    expect(wifi.dispose).toHaveBeenCalledOnce();
    expect(ssid).toBe("Original Wi-Fi");
  });

  it("waits for a normal network address after Wi-Fi reconnects", async () => {
    let ssid = "Original Wi-Fi";
    let waits = 0;
    const wifi: Wifi = {
      current: async () => ({ ssid, profile: ssid }),
      addressFor: () => "192.168.56.99",
      join: async (network) => { ssid = network; },
      restore: vi.fn(async (previous) => { ssid = previous.ssid; }),
      lanReady: () => waits >= 6,
      dispose: vi.fn(async () => {}),
    };
    await expect(withSetupWifi("WiZConfig_4455", "192.168.56.1", 1, async () => true, {
      open: async () => wifi,
      wait: async () => { waits++; },
    })).resolves.toBe(true);
    expect(waits).toBe(6);
    expect(wifi.restore).toHaveBeenCalledOnce();
  });
});
