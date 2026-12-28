import { z } from "zod";
import { getCredentialStore, getCredentialStoreInfo } from "../../auth.js";
import { type RequestOptions } from "../../client.js";
import { normalizeMac } from "../../client-local.js";
import { cloudOperations, type CloudOperation } from "../../cloud-operations.js";
import { ConfigError, UsageError, safeErrorMessage } from "../../errors.js";
import { createClient } from "../client-helpers.js";
import { abortOutcome, assertWritable, confirmDestructive, dryRunSummary, printDryRun, type GuardOptions } from "../guardrails.js";
import { reporter } from "../output.js";
import { readJsonBody, type BodyOptions } from "../read-file.js";

type Options = GuardOptions & BodyOptions & {
  account?: string; baseUrl?: string; mac?: string; brazeDevice?: string; saveAs?: string; dataKey?: string;
};

const envelope = z.object({ success: z.literal(true), data: z.unknown().optional() });
const jsonBody = z.union([z.array(z.unknown()), z.record(z.string(), z.unknown())]);
const keyName = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const secretField = /secret|token|password|pwd|credential|signing|signature|certificate|private|auth.?code|onboarding|access.?key|api.?key|ssid.?key|serial.?key|^code$|^url$|uri$|^pin$|^sdp$|^psk$|^key$/i;

function safeResult(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(safeResult);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).filter(([key]) => !secretField.test(key))
      .map(([key, child]) => [key, safeResult(child)]));
  }
  if (typeof value === "string") {
    if (/^\s*(?:https?:\/\/|wss?:\/\/|matter:|mt:)|\bBearer\s|^[a-f0-9]{32,}$|^[a-z0-9_+.-]{64,}={0,2}$/i.test(value)) return "[redacted]";
    return safeErrorMessage(value);
  }
  return value;
}

function requestPath(operation: CloudOperation, args: string[]): string {
  const fields = [...operation.path.matchAll(/\{([a-z]+)\}/g)].map((match) => match[1]);
  if (fields.length !== args.length) throw new UsageError(`Pass these path arguments in order: ${fields.join(", ") || "none"}.`);
  if (args.some((argument) => !/^[a-zA-Z0-9][a-zA-Z0-9_,.-]{0,127}$/.test(argument))) {
    throw new UsageError("Path arguments must be WiZ identifiers or comma-separated model IDs.");
  }
  let index = 0;
  return operation.path.replace(/\{[a-z]+\}/g, () => encodeURIComponent(args[index++]!));
}

function credentialKey(value: string | undefined, option: string): string | undefined {
  if (value === undefined) return undefined;
  if (!keyName.test(value)) throw new UsageError(`Use a short name with letters, numbers, dashes or underscores for ${option}.`);
  return `app-result:${value}`;
}

export async function appOperation(name: string, args: string[], opts: Options): Promise<void> {
  if (!Object.hasOwn(cloudOperations, name)) {
    throw new UsageError("Unknown WiZ app operation.", "Run wiz app operations to see the available names.");
  }
  const operation = cloudOperations[name]!;
  const changing = operation.method !== "GET" || Boolean(operation.privateResult);
  if (changing) assertWritable(opts);
  const path = requestPath(operation, args);
  const mac = opts.mac ? normalizeMac(opts.mac) : null;
  if (operation.mac ? !mac : opts.mac !== undefined) throw new UsageError(
    operation.mac ? "Pass a full MAC address with --mac." : "--mac is unavailable for this operation.");
  if (operation.braze ? !opts.brazeDevice || !keyName.test(opts.brazeDevice) : opts.brazeDevice !== undefined) {
    throw new UsageError(operation.braze ? "Pass the registered app device ID with --braze-device." : "--braze-device is unavailable for this operation.");
  }
  const saveKey = credentialKey(opts.saveAs, "--save-as");
  const dataKey = credentialKey(opts.dataKey, "--data-key");
  if (Boolean(operation.privateResult) !== Boolean(saveKey)) {
    throw new UsageError(operation.privateResult ? "Name the saved reply with --save-as." : "--save-as is unavailable for this operation.");
  }
  if (dataKey && (opts.data !== undefined || opts.dataFile !== undefined)) {
    throw new UsageError("Choose either --data-key or a JSON request body.");
  }
  const requestBody = dataKey ? undefined : await readJsonBody(opts);
  if (operation.body ? !dataKey && !jsonBody.safeParse(requestBody).success : (requestBody !== undefined || dataKey)) {
    throw new UsageError(operation.body ? "Supply the WiZ JSON object or array using --data, --data-file, or --data-key."
      : "This operation takes no request body.");
  }
  const r = reporter(opts);
  const details = { operation: name, method: operation.method, route: operation.path, target: args };
  const summary = `Run WiZ operation ${name}${args.length ? ` for ${args.join(", ")}` : ""}.`;
  if (opts.dryRun) {
    printDryRun(dryRunSummary(changing, summary), true, r, details);
    return;
  }
  if (changing) {
    const confirmed = await confirmDestructive(summary, opts);
    if (!confirmed.confirmed) {
      const outcome = abortOutcome(confirmed.reason, "WiZ made no change.");
      r.result(outcome, outcome.hint ?? outcome.summary);
      if (!outcome.ok) process.exitCode = 1;
      return;
    }
  }
  if (saveKey && !getCredentialStoreInfo().persistent) throw new ConfigError("Use a persistent credential store for this reply.");
  let body = requestBody;
  if (dataKey) {
    const value = getCredentialStore().getApiKey(dataKey);
    if (!value) throw new ConfigError("The named WiZ reply is missing from the credential store.");
    try { body = JSON.parse(value); } catch { throw new ConfigError("The saved reply is invalid JSON."); }
    if (!jsonBody.safeParse(body).success) throw new ConfigError("The saved reply cannot be used as a request body.");
  }
  const request: RequestOptions = {
    method: operation.method, body, privateReply: true,
    headers: {
      ...(mac ? { "WiZ-mac-address": mac.replaceAll(":", "") } : {}),
      ...(opts.brazeDevice ? { "WiZ-braze-device-id": opts.brazeDevice } : {}),
    },
  };
  const reply = await createClient(opts).request(path, request);
  const parsed = envelope.safeParse(reply.data);
  if (reply.status !== 204 && !parsed.success) throw new ConfigError("WiZ did not confirm the operation. Check the current state before retrying.");
  const result = parsed.success ? parsed.data.data : undefined;
  if (result === false && changing) throw new ConfigError("WiZ refused the change.");
  if (saveKey && result == null) throw new ConfigError("WiZ did not return a reply to save.");
  if (saveKey) {
    const store = getCredentialStore();
    const value = JSON.stringify(result);
    store.setApiKey(saveKey, value);
    if (store.getApiKey(saveKey) !== value) throw new ConfigError("Could not verify the saved WiZ reply.");
  }
  const output = { ...details, ...(saveKey ? { savedAs: opts.saveAs } : { data: safeResult(result) }) };
  if (changing) printDryRun(dryRunSummary(true, "WiZ confirmed the operation."), false, r, output);
  else r.result(output);
}
