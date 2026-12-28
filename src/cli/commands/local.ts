import { removeWifiPassword, saveWifiPassword, storeLabel } from "../../auth.js";
import { requireLocalAddress, WiZLocalClient, type PilotUpdate } from "../../client-local.js";
import { ConfigError, UsageError } from "../../errors.js";
import { promptSecret } from "../../login/prompt.js";
import { loadSettings } from "../../settings.js";
import { abortOutcome, assertWritable, confirmDestructive, dryRunSummary, printDryRun, type GuardOptions } from "../guardrails.js";
import { reporter } from "../output.js";

function localClient(): WiZLocalClient {
  return new WiZLocalClient({ timeoutMs: loadSettings().timeoutMs });
}

export async function discoverCommand(opts: { json?: boolean }): Promise<void> {
  const r = reporter(opts);
  const devices = await localClient().discover();
  r.result(devices, devices.map((entry) => `${entry.address}  ${entry.mac}  ${entry.model ?? "WiZ"}`).join("\n")
    || "No WiZ bulbs answered. Try the bulb’s address directly.");
}

export async function localReadCommand(address: string, method: "getPilot" | "getSystemConfig", opts: { json?: boolean; head?: number }): Promise<void> {
  const r = reporter(opts);
  const local = localClient();
  r.result(method === "getPilot" ? await local.getPilot(address, opts.head) : await local.getSystemConfig(address));
}

type PilotOptions = GuardOptions & {
  state?: string; brightness?: number; temperature?: number; red?: number; green?: number; blue?: number; scene?: number;
};

export async function setPilotCommand(input: string, opts: PilotOptions): Promise<void> {
  const r = reporter(opts);
  assertWritable(opts);
  const address = requireLocalAddress(input);
  const update: PilotUpdate = {};
  if (opts.state) update.state = opts.state === "on";
  if (opts.brightness !== undefined) update.dimming = opts.brightness;
  if (opts.temperature !== undefined) update.temp = opts.temperature;
  if (opts.scene !== undefined) update.sceneId = opts.scene;
  const colors = [opts.red, opts.green, opts.blue].filter((value) => value !== undefined);
  if (colors.length && (colors.length !== 3 || colors.some((value) => value! > 255))) {
    throw new UsageError("Supply red, green, and blue together, each from 0 to 255.");
  }
  if ([colors.length > 0, update.temp !== undefined, update.sceneId !== undefined].filter(Boolean).length > 1) {
    throw new UsageError("Choose RGB, a white temperature, or a scene for each command.");
  }
  if (colors.length) [update.r, update.g, update.b] = colors as number[];
  if (!Object.keys(update).length) throw new UsageError("Specify a light setting to change.");
  const summary = `Change the WiZ bulb at ${address}.`;
  if (opts.dryRun) {
    printDryRun(dryRunSummary(true, summary), true, r, { address, settings: update });
    return;
  }
  const confirmed = await confirmDestructive(summary, opts);
  if (!confirmed.confirmed) {
    const outcome = abortOutcome(confirmed.reason, "The bulb settings stayed the same.");
    r.result(outcome, outcome.hint ?? outcome.summary);
    if (!outcome.ok) process.exitCode = 1;
    return;
  }
  await localClient().setPilot(address, update);
  printDryRun(dryRunSummary(true, `The bulb at ${address} accepted the settings.`), false, r, {
    address, settings: update,
  });
}

export async function wifiPasswordCommand(ssid: string, opts: { json?: boolean; remove?: boolean }): Promise<void> {
  const r = reporter(opts);
  if (Buffer.byteLength(ssid) < 1 || Buffer.byteLength(ssid) > 32 || /\p{C}/u.test(ssid)) {
    throw new UsageError("Enter a Wi-Fi network name of 1 to 32 bytes.");
  }
  if (opts.remove) {
    removeWifiPassword(ssid);
    r.result({ removed: true }, "Removed the saved Wi-Fi password.");
    return;
  }
  const password = process.env.WIZ_WIFI_PASSWORD || await promptSecret("Wi-Fi password: ");
  if (Buffer.byteLength(password) < 8 || Buffer.byteLength(password) > 63 || password.includes("\0")) {
    throw new ConfigError("Enter a WPA2 passphrase of 8 to 63 bytes.");
  }
  const store = saveWifiPassword(ssid, password);
  r.result({ saved: true, credentialStore: store },
    `Saved the Wi-Fi password to the ${storeLabel(store)}.`);
}
