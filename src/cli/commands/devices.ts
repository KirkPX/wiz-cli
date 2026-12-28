import { getLocalKey } from "../../auth.js";
import { cloudInventory } from "../../client-cloud.js";
import { WiZLocalClient } from "../../client-local.js";
import { resolveConfig } from "../../config.js";
import { ConfigError, UsageError } from "../../errors.js";
import { loadSettings } from "../../settings.js";
import { createClient } from "../client-helpers.js";
import { abortOutcome, assertWritable, confirmDestructive, dryRunSummary, printDryRun, type GuardOptions } from "../guardrails.js";
import { reporter } from "../output.js";
import { probe, publicDevice } from "./doctor-devices.js";

type Options = GuardOptions & { account?: string; baseUrl?: string };
type State = "on" | "off";

async function inventory(opts: Options, device?: string, local?: WiZLocalClient) {
  const settings = loadSettings();
  const client = local ?? new WiZLocalClient({ timeoutMs: settings.timeoutMs });
  const report = await probe({ ...opts, device }, settings, resolveConfig(opts, settings), {
    local: client, cloud: () => cloudInventory(createClient(opts)),
  }, false);
  return { ...report, client };
}

async function select(device: string, opts: Options, local?: WiZLocalClient) {
  if (!device.trim()) throw new UsageError("Enter a bulb name, MAC address, or IP address.");
  const { devices, client } = await inventory(opts, device, local);
  if (!devices.length) throw new UsageError("No WiZ bulb matched. Use its full MAC address or private IP address.");
  if (devices.length > 1) throw new UsageError("More than one WiZ bulb matched. Use the full MAC address.");
  return { device: devices[0]!, client };
}

export async function devicesCommand(opts: Options): Promise<void> {
  const r = reporter(opts);
  const { devices, checks } = await inventory(opts);
  for (const check of checks.filter((entry) => !entry.ok)) r.note(check.value);
  r.result(devices.map(publicDevice), devices.map(({ name, mac, address, local, cloud }) =>
    `${name}  ${mac}  ${address ?? "no address"}  local ${local}, cloud ${cloud}`).join("\n") || "No WiZ bulbs found.");
}

export async function statusCommand(input: string, opts: Options): Promise<void> {
  const { device, client } = await select(input, opts);
  const pilot = device.local === "ok" && device.address ? await client.getPilot(device.address).catch(() => null) : null;
  const matched = pilot && (pilot.mac === device.mac || pilot.mac === null);
  const power = matched && pilot.state !== null ? (pilot.state ? "on" : "off") : device.power;
  reporter(opts).result({ ...publicDevice(device), ...(power ? { power } : {}), pilot: matched ? pilot : null },
    `${device.name}  power ${power ?? "unknown"}  local ${device.local}, cloud ${device.cloud}`);
}

export async function powerCommand(input: string, state: State, opts: Options, local?: WiZLocalClient): Promise<void> {
  assertWritable(opts);
  const r = reporter(opts);
  const { device, client } = await select(input, opts, local);
  if (device.local !== "ok" || !device.address) {
    const id = Number(device.cloudId);
    if (!Number.isSafeInteger(id) || id < 1) throw new ConfigError("The bulb did not answer locally and has no WiZ cloud ID.");
    const { cloudPilot } = await import("./cloud.js");
    await cloudPilot("bulb", id, { ...opts, mac: device.mac, data: JSON.stringify({ state: state === "on" }) });
    return;
  }
  const address = device.address;
  const summary = `Turn ${device.name} at ${address} ${state}.`;
  const details = { device: device.mac, address, power: state };
  if (opts.dryRun) {
    printDryRun(dryRunSummary(true, summary), true, r, details);
    return;
  }
  const confirmed = await confirmDestructive(summary, opts);
  if (!confirmed.confirmed) {
    const outcome = abortOutcome(confirmed.reason, "The bulb stayed in its previous state.");
    r.result(outcome, outcome.hint ?? outcome.summary);
    if (!outcome.ok) process.exitCode = 1;
    return;
  }
  const identity = await client.getSystemConfig(address).catch(() => null);
  const mac = identity?.mac ?? (await client.getPilot(address).catch(() => null))?.mac;
  if (mac !== device.mac) throw new ConfigError("The bulb at that address did not confirm the expected MAC address.");
  const key = identity?.homeId ? getLocalKey(identity.homeId) ?? undefined : undefined;
  await client.writeCommand(address, "setPilot", { state: state === "on" }, key);
  printDryRun(dryRunSummary(true, `${device.name} accepted the power change.`), false, r, details);
}
