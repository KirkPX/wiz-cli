import { createSocket } from "node:dgram";
import { expect, it, vi } from "vitest";
import { guideLengths, smartPairing, smartPairingLengths } from "../src/client-smart-pairing.js";
import { smartPairCommand } from "../src/cli/commands/smart-pair.js";

const host = "127.0.0.1";
const bssid = "02:11:22:33:44:55";
const mac = "00:11:22:33:44:66";
const ssid = "Lamp";
const password = "fixture-pass";

it("packs the guide, data lengths and target identification used by Smart Pairing", async () => {
  const { lengths, replyMarker } = smartPairingLengths(ssid, password, bssid, host);
  expect(guideLengths).toEqual([515, 514, 513, 512]);
  expect(replyMarker).toBe(25);
  expect(lengths).toHaveLength(93);
  expect(lengths.filter((_, index) => index % 3 === 1).slice(0, 8)).toEqual([296, 297, 298, 299, 300, 321, 301, 302]);

  const bulb = createSocket("udp4");
  const probe = createSocket("udp4");
  await new Promise<void>((resolve) => probe.bind(0, host, resolve));
  const replyPort = probe.address().port;
  await new Promise<void>((resolve) => probe.close(resolve));
  const packetLengths: number[] = [];
  const reply = (target: string) => Buffer.from([replyMarker, ...Buffer.from(target.replaceAll(":", ""), "hex"), 127, 0, 0, 1]);
  let replied = false;
  bulb.on("message", (packet) => {
    packetLengths.push(packet.length);
    if (packet.length === 296 && !replied) {
      replied = true;
      bulb.send(reply("00:11:22:33:44:68"), replyPort, host);
      bulb.send(reply(mac), replyPort, host);
    }
  });
  await new Promise<void>((resolve) => bulb.bind(0, host, resolve));
  try {
    // Half a second of guide packets, so one stall on a busy machine cannot cut the first round short.
    const got = await smartPairing({ mac, bssid, source: host, ssid, password, waitMs: 8000 },
      new AbortController().signal, { port: bulb.address().port, replyPort, destination: host, guideMs: 500, gapMs: 5 });
    expect(got).toBe(host);
    expect(packetLengths.slice(0, 4)).toEqual(guideLengths);
  } finally { bulb.close(); }
});

it("previews Smart Pairing without reading the password or broadcasting, and verifies a matching bulb after confirmation", async () => {
  vi.stubEnv("WIZ_WIFI_PASSWORD", password);
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const run = vi.fn(async () => host);
  const getSystemConfig = vi.fn(async () => ({
    mac, address: host, model: null, firmware: null, homeId: null, network: ssid,
  }));
  const opts = { bssid, ssid, source: host, yes: true, json: true };
  try {
    await smartPairCommand(mac, { ...opts, dryRun: true }, run, { getSystemConfig });
    await expect(smartPairCommand(mac, { ...opts, readOnly: true }, run, { getSystemConfig })).rejects.toThrow("Read-only");
    expect(run).not.toHaveBeenCalled();
    await smartPairCommand(mac, opts, run, { getSystemConfig });
    expect(run).toHaveBeenCalledOnce();
    expect(getSystemConfig).toHaveBeenCalledWith(host);
    expect(JSON.stringify(log.mock.calls)).not.toContain(password);
  } finally { vi.unstubAllEnvs(); log.mockRestore(); }
});
