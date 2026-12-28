import { z } from "zod";
import { getLocalKey } from "../../auth.js";
import {
  LocalReplyError, normalizeMac, requireLocalAddress, WiZLocalClient, type LocalReadMethod, type LocalWriteMethod,
} from "../../client-local.js";
import { ConfigError, UsageError } from "../../errors.js";
import { loadSettings } from "../../settings.js";
import { abortOutcome, assertWritable, confirmDestructive, dryRunSummary, printDryRun, type GuardOptions } from "../guardrails.js";
import { reporter } from "../output.js";
import { readJsonBody, type BodyOptions } from "../read-file.js";

type Options = GuardOptions & BodyOptions & { mac?: string; firmware?: string; force?: boolean };
const parameterMap = z.record(z.string(), z.unknown());
const pair = z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative()])
  .refine(([min, max]) => min <= max);
const userConfig = z.looseObject({
  startupMode: z.string().min(1).optional(),
  dftDim: z.number().int().min(1).max(100).optional(),
  whiteRange: pair.optional(), extRange: pair.optional(), pwmRange: pair.optional(),
  userConfigTs: z.number().int().nonnegative().default(0),
});
const safeReadFields = {
  getModelConfig: ["mac", "moduleName", "model", "modelId", "cctRange", "whiteRange", "dimmingRange", "fanSpeedMax",
    "fanSpeed", "fanType", "pwmRange", "extRange", "rgb", "cct", "channels", "class", "headNum", "hasMeter"],
  getUserConfig: ["mac", "startupMode", "dftDim", "whiteRange", "extRange", "pwmRange", "cctRange", "fadeIn",
    "fadeOut", "fadeNight", "opMode", "po", "fanSpeed", "userConfigTs"],
  getPower: ["mac", "power"],
  getWifiConfig: ["mac", "ssid", "ip", "rssi", "channel", "security"],
};

async function wifiConfig(address: string, local: WiZLocalClient): Promise<Record<string, unknown>> {
  try {
    return await local.readConfig(address, "getWifiConfig");
  } catch (error) {
    // Older firmware returns JSON-RPC method not found for the dedicated read.
    if (!(error instanceof LocalReplyError) || error.code !== -32601) throw error;
  }
  const identity = await local.getSystemConfig(address);
  const pilot = await local.getPilot(address).catch(() => null);
  return {
    mac: identity.mac, ip: identity.address, ssid: identity.network,
    rssi: pilot?.mac === identity.mac ? pilot.rssi : undefined,
  };
}

export async function readLocalSettings(address: string, method: LocalReadMethod, opts: Options, local = new WiZLocalClient({ timeoutMs: loadSettings().timeoutMs })): Promise<void> {
  const reply = method === "getWifiConfig" ? await wifiConfig(address, local) : await local.readConfig(address, method);
  const fields = Object.fromEntries(safeReadFields[method].flatMap((key) => {
    const value = reply[key];
    if (typeof value === "number" || typeof value === "boolean" || typeof value === "string"
      || Array.isArray(value) && value.every((item) => typeof item === "number")) return [[key, value]];
    return [];
  }));
  if (!Object.keys(fields).some((key) => key !== "mac")) throw new ConfigError("The bulb returned none of the expected settings.");
  reporter(opts).result(fields);
}

async function parameters(method: LocalWriteMethod, opts: Options): Promise<Record<string, unknown>> {
  if (method === "reboot" || method === "reset") return {};
  if (method === "updateOta") {
    const fw = opts.firmware ?? "default";
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(fw)) throw new UsageError("Enter a WiZ firmware version.");
    return { fw, force: opts.force ? 1 : 0 };
  }
  const parsed = parameterMap.safeParse(await readJsonBody(opts));
  if (!parsed.success || !Object.keys(parsed.data).length) throw new UsageError("Pass a JSON object with settings to change.");
  if (method === "pulse") {
    const pulse = z.strictObject({
      delta: z.number().int().min(-100).max(100).refine((value) => value !== 0),
      duration: z.number().int().positive(),
    }).safeParse(parsed.data);
    if (!pulse.success) throw new UsageError("Use a nonzero brightness delta from -100 to 100 and a positive duration in milliseconds.");
    return pulse.data;
  }
  if (method !== "setUserConfig") return parsed.data;
  const settings = userConfig.safeParse(parsed.data);
  if (!settings.success || Object.keys(settings.data).length < 2) throw new UsageError("Enter valid WiZ bulb settings.");
  return settings.data;
}

export async function firmwareStatus(address: string, opts: Options): Promise<void> {
  const local = new WiZLocalClient({ timeoutMs: loadSettings().timeoutMs });
  const { mac, firmware, fwOtaStatus } = await local.getSystemConfig(address);
  reporter(opts).result({ address, mac, firmware, updateStatus: fwOtaStatus ?? null });
}

export async function writeLocalSettings(
  input: string, method: LocalWriteMethod, opts: Options, local = new WiZLocalClient({ timeoutMs: loadSettings().timeoutMs }),
): Promise<void> {
  assertWritable(opts);
  const address = requireLocalAddress(input);
  const mac = opts.mac ? normalizeMac(opts.mac) : null;
  if (!mac) throw new UsageError("Pass the bulb's full MAC address with --mac.");
  const params = await parameters(method, opts);
  const r = reporter(opts);
  const summary = {
    setPilot: "Change light or fan settings on", setUserConfig: "Change default settings on",
    setState: "Change state settings on", pulse: "Pulse the brightness of",
    setSystemConfig: "Change system settings on", setModelConfig: "Change hardware settings on",
    setEffect: "Apply a local effect to", syncAmbience: "Send an ambience frame to",
    reboot: "Restart", reset: "Reset to factory settings on", updateOta: "Request a firmware update for",
  }[method] + ` WiZ bulb ${mac} at ${address}.`;
  const details = { address, mac, method, fields: Object.keys(params) };
  if (opts.dryRun) {
    printDryRun(dryRunSummary(true, summary), true, r, details);
    return;
  }
  const confirmation = await confirmDestructive(summary, opts);
  if (!confirmation.confirmed) {
    const outcome = abortOutcome(confirmation.reason, "The bulb stayed in its previous state.");
    r.result(outcome, outcome.hint ?? outcome.summary);
    if (!outcome.ok) process.exitCode = 1;
    return;
  }
  const identity = await local.getSystemConfig(address);
  if (identity.mac !== mac) throw new ConfigError("The bulb at that address has a different MAC address.");
  const key = identity.homeId ? getLocalKey(identity.homeId) ?? undefined : undefined;
  await local.writeCommand(address, method, params, key);
  printDryRun(dryRunSummary(true, "The bulb acknowledged the command."), false, r, details);
}
