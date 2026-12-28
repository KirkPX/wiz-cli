import { z } from "zod";
import { getCredentialStoreInfo, saveLocalKey, storeLabel } from "../../auth.js";
import { validLocalKey } from "../../client-local.js";
import { ConfigError } from "../../errors.js";
import { createClient } from "../client-helpers.js";
import { abortOutcome, assertWritable, confirmDestructive, dryRunSummary, printDryRun, type GuardOptions } from "../guardrails.js";
import { reporter } from "../output.js";

type Options = GuardOptions & { account?: string; baseUrl?: string };
const reply = z.object({
  success: z.literal(true),
  data: z.object({
    id: z.union([z.number(), z.string()]),
    udp_signing_key: z.string().nullish(),
  }),
});

function checkHome(data: unknown, homeId: number): string | null {
  const result = reply.safeParse(data);
  if (!result.success || String(result.data.data.id) !== String(homeId)) {
    throw new ConfigError("WiZ did not confirm the requested home.");
  }
  const key = result.data.data.udp_signing_key;
  if (!key) return null;
  if (!validLocalKey(key)) throw new ConfigError("WiZ returned a local security key in an unrecognized format.");
  return key;
}

export async function localKeyCommand(homeId: number, rotate: boolean, opts: Options): Promise<void> {
  assertWritable(opts);
  const r = reporter(opts);
  const summary = rotate
    ? `Replace the local security key for WiZ home ${homeId}. Existing integrations will need the new key.`
    : `Save the local security key for WiZ home ${homeId} to this CLI's credential store.`;
  if (opts.dryRun) {
    printDryRun(dryRunSummary(true, summary), true, r, { homeId, rotate });
    return;
  }
  const confirmation = await confirmDestructive(summary, opts);
  if (!confirmation.confirmed) {
    const outcome = abortOutcome(confirmation.reason, "The local security key stayed the same.");
    r.result(outcome, outcome.hint ?? outcome.summary);
    if (!outcome.ok) process.exitCode = 1;
    return;
  }
  if (!getCredentialStoreInfo().persistent) throw new ConfigError("Use a persistent credential store to save this key.");
  const client = createClient(opts);
  const path = `/api/v2/home/${homeId}`;
  const privateReply = true;
  // Confirm the selected home before changing the key its integrations use.
  const old = checkHome((await client.request(path, { privateReply })).data, homeId);
  let key = old;
  if (rotate) {
    try {
      const response = await client.request(`${path}/rotate-udp-signing-key`, { method: "POST", privateReply });
      key = checkHome(response.data, homeId);
      if (!key || key === old) key = checkHome((await client.request(path, { privateReply })).data, homeId);
      if (!key || key === old) throw new ConfigError("WiZ did not confirm a new local security key.");
    } catch (error) {
      throw new ConfigError(error instanceof Error ? error.message : "WiZ could not confirm the key change.",
        "Run wiz local-key export for this home to check and save its current key before retrying.");
    }
  }
  if (!key) throw new ConfigError("WiZ did not return a local security key for this home.");
  try {
    const credentialStore = saveLocalKey(homeId, key);
    printDryRun(dryRunSummary(true, `Saved the WiZ local security key to the ${storeLabel(credentialStore)}.`), false, r,
      { homeId, rotated: rotate, credentialStore });
  } catch {
    throw new ConfigError("Could not save the WiZ local security key.",
      "Check the credential store, then run wiz local-key export for this home to save its current key.");
  }
}
