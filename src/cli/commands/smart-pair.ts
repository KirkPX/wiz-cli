import { getWifiPassword } from "../../auth.js";
import { normalizeMac, requireLocalAddress, WiZLocalClient } from "../../client-local.js";
import { smartPairing } from "../../client-smart-pairing.js";
import { ConfigError, UsageError } from "../../errors.js";
import { abortOutcome, assertWritable, confirmDestructive, dryRunSummary, printDryRun, type GuardOptions } from "../guardrails.js";
import { reporter } from "../output.js";

type Options = GuardOptions & { ssid: string; source: string; bssid: string; wait?: number };

export async function smartPairCommand(device: string, opts: Options, run = smartPairing, local: Pick<WiZLocalClient, "getSystemConfig"> = new WiZLocalClient()): Promise<void> {
  assertWritable(opts);
  const mac = normalizeMac(device);
  const bssid = normalizeMac(opts.bssid);
  if (!mac || !bssid) throw new UsageError("Enter full MAC addresses for the bulb and Wi-Fi access point.");
  const source = requireLocalAddress(opts.source);
  const wait = opts.wait ?? 60;
  if (wait < 10 || wait > 120) throw new UsageError("Use a wait from 10 to 120 seconds.");
  const r = reporter(opts);
  const summary = `Ask WiZ bulb ${mac} to join ${opts.ssid}. Other receivers in Smart Pairing mode may also join.`;
  if (opts.dryRun) {
    printDryRun(dryRunSummary(true, summary), true, r, { mac, ssid: opts.ssid, wait });
    return;
  }
  const confirmed = await confirmDestructive(summary, opts);
  if (!confirmed.confirmed) {
    const outcome = abortOutcome(confirmed.reason, "The CLI sent no pairing broadcasts.");
    r.result(outcome, outcome.hint ?? outcome.summary);
    if (!outcome.ok) process.exitCode = 1;
    return;
  }
  const password = getWifiPassword(opts.ssid);
  if (!password) throw new ConfigError("Save the network password with wiz wifi-password before Smart Pairing.");
  const stop = new AbortController();
  const interrupt = () => stop.abort();
  process.once("SIGINT", interrupt);
  try {
    const address = await run({ mac, bssid, source, ssid: opts.ssid, password, waitMs: wait * 1000 }, stop.signal);
    const verified = await local.getSystemConfig(address).catch(() => null);
    if (verified?.mac !== mac) throw new ConfigError("The bulb reported joining Wi-Fi, but its identity could not be confirmed. Check its state before retrying.");
    printDryRun(dryRunSummary(true, "The WiZ bulb joined Wi-Fi and confirmed its identity."), false, r, { mac, address });
  } finally {
    process.off("SIGINT", interrupt);
  }
}
