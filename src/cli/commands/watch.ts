import { networkInterfaces } from "node:os";
import { normalizeMac, requireLocalAddress, WiZLocalClient } from "../../client-local.js";
import { collectUpdates } from "../../client-push.js";
import { ConfigError, UsageError } from "../../errors.js";
import { loadSettings } from "../../settings.js";
import { abortOutcome, assertWritable, confirmDestructive, dryRunSummary, printDryRun, type GuardOptions } from "../guardrails.js";
import { reporter } from "../output.js";

type Options = GuardOptions & { mac: string; source: string; listenerMac?: string; wait?: number };

export async function watchCommand(input: string, opts: Options): Promise<void> {
  assertWritable(opts);
  const address = requireLocalAddress(input);
  const source = requireLocalAddress(opts.source);
  const mac = normalizeMac(opts.mac);
  const interfaceMac = Object.values(networkInterfaces()).flat().find((entry) => entry?.address === source)?.mac;
  const listenerMac = normalizeMac(opts.listenerMac ?? interfaceMac);
  if (!mac) throw new UsageError("Use --mac to select the bulb by its full MAC address.");
  if (!listenerMac) throw new UsageError("Use --listener-mac to identify this computer's network adapter.");
  const wait = opts.wait ?? 30;
  if (wait < 1 || wait > 3600) throw new UsageError("Use a wait from 1 to 3600 seconds.");
  const r = reporter(opts);
  const summary = `Ask WiZ bulb ${mac} at ${address} to send updates for ${wait} seconds.`;
  const details = { address, mac, source, wait };
  if (opts.dryRun) {
    printDryRun(dryRunSummary(true, summary), true, r, details);
    return;
  }
  const confirmation = await confirmDestructive(summary, opts);
  if (!confirmation.confirmed) {
    const outcome = abortOutcome(confirmation.reason, "The bulb was not asked to send updates.");
    r.result(outcome, outcome.hint ?? outcome.summary);
    if (!outcome.ok) process.exitCode = 1;
    return;
  }
  const identity = await new WiZLocalClient({ timeoutMs: loadSettings().timeoutMs }).getSystemConfig(address);
  if (identity.mac !== mac) throw new ConfigError("The bulb at that address has a different MAC address.");
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.once("SIGINT", interrupt);
  try {
    const updates = await collectUpdates({ address, mac, source, listenerMac, waitMs: wait * 1000 }, controller.signal,
      (event) => {
        const detail = event.pilot
          ? `power ${event.pilot.state === null ? "unknown" : event.pilot.state ? "on" : "off"}, brightness ${event.pilot.dimming ?? "unknown"}`
          : event.firmware ?? event.updateStatus ?? "";
        r.note(`${event.receivedAt}  ${event.method}  ${detail}`);
      });
    r.result({ ...details, updates }, `Received ${updates.length} bulb updates.`);
  } finally {
    process.off("SIGINT", interrupt);
  }
}
