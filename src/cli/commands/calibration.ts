import { writeFile } from "node:fs/promises";
import { z } from "zod";
import { getCredentialStore, getCredentialStoreInfo } from "../../auth.js";
import { requireLocalAddress } from "../../client-local.js";
import { ConfigError, NetworkError, TimeoutError, UsageError, fileErrorReason } from "../../errors.js";
import { abortOutcome, assertWritable, confirmDestructive, dryRunSummary, printDryRun, type GuardOptions } from "../guardrails.js";
import { reporter } from "../output.js";
import { readJsonBody, type BodyOptions } from "../read-file.js";

type Options = GuardOptions & BodyOptions & { port: number; authKey: string; output?: string; saveAs?: string };
const deadline = 15_000;
const maxCapture = 16 * 1024 * 1024;
const storeName = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const exchange = z.strictObject({ publicKey: z.string().regex(/^[A-Za-z0-9+/]{43}=$/) });
const auth = z.object({ auth_code: z.string().regex(/^[A-Za-z0-9+/_-]+={0,2}$/) });

async function cameraRequest(address: string, port: number, action: "capture" | "key-exchange", authCode: string, body?: object) {
  const signal = AbortSignal.timeout(deadline);
  try {
    const response = await fetch(`http://${address}:${port}/${action}`, {
      method: body ? "POST" : "GET",
      redirect: "manual", signal,
      headers: { Authorization: `Basic ${authCode}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) throw new ConfigError(`The camera refused the request (HTTP ${response.status}).`);
    const reader = response.body?.getReader();
    if (!reader) throw new ConfigError("The camera returned an empty reply.");
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > (body ? 8192 : maxCapture)) throw new ConfigError("The camera reply exceeded the expected size.");
        chunks.push(value);
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    if (!size) throw new ConfigError("The camera returned an empty reply.");
    return Buffer.concat(chunks, size);
  } catch (cause) {
    if (signal.aborted) throw new TimeoutError({ operation: "WiZ calibration camera", timeoutMs: deadline });
    if (cause instanceof ConfigError) throw cause;
    throw new NetworkError({ operation: "WiZ calibration camera", host: address });
  }
}

export async function calibrationCommand(action: "capture" | "key-exchange", input: string, opts: Options): Promise<void> {
  assertWritable(opts);
  const address = requireLocalAddress(input);
  if (!Number.isSafeInteger(opts.port) || opts.port < 1 || opts.port > 65535) throw new UsageError("Enter the camera's local port from 1 to 65535.");
  if (!storeName.test(opts.authKey)) throw new UsageError("Use the saved cloud calibration reply name with --auth-key.");
  const capture = action === "capture";
  const body = capture ? undefined : exchange.safeParse(await readJsonBody(opts));
  if (capture && !opts.output) throw new UsageError("Choose a new output file for the camera capture.");
  if (!capture && (!body?.success || !opts.saveAs || !storeName.test(opts.saveAs))) {
    throw new UsageError("Supply a Base64 X25519 publicKey in a JSON file and a short name for --save-as.");
  }
  const r = reporter(opts);
  const summary = capture ? `Save an encrypted screen image from the WiZ camera at ${address}.`
    : `Exchange public keys with the WiZ calibration camera at ${address}.`;
  if (opts.dryRun) {
    printDryRun(dryRunSummary(true, summary), true, r, { action, address });
    return;
  }
  const confirmation = await confirmDestructive(summary, opts);
  if (!confirmation.confirmed) {
    const outcome = abortOutcome(confirmation.reason, "The camera received no request.");
    r.result(outcome, outcome.hint ?? outcome.summary);
    if (!outcome.ok) process.exitCode = 1;
    return;
  }
  if (!capture && !getCredentialStoreInfo().persistent) throw new ConfigError("Use a persistent credential store for this reply.");
  const store = getCredentialStore();
  let privateValue: unknown;
  try { privateValue = JSON.parse(store.getApiKey(`app-result:${opts.authKey}`) ?? "null"); } catch { privateValue = null; }
  const code = auth.safeParse(privateValue);
  if (!code.success) throw new ConfigError("Save a valid initCalibration reply before contacting the camera.");
  const reply = await cameraRequest(address, opts.port, action, code.data.auth_code, body?.data);
  if (capture) {
    try { await writeFile(opts.output!, reply, { flag: "wx", mode: 0o600 }); }
    catch (error) { throw new ConfigError(`Could not save the capture: ${fileErrorReason(error)}.`); }
  } else {
    let value: unknown;
    try { value = JSON.parse(reply.toString("utf8")); } catch { value = null; }
    const parsed = exchange.safeParse(value);
    if (!parsed.success) throw new ConfigError("The camera did not return an X25519 public key.");
    const keyName = `app-result:${opts.saveAs}`;
    const json = JSON.stringify(parsed.data);
    store.setApiKey(keyName, json);
    if (store.getApiKey(keyName) !== json) throw new ConfigError("Could not verify the saved camera reply.");
  }
  printDryRun(dryRunSummary(true, capture ? "Saved the encrypted calibration image." : "Saved the camera's key exchange reply."),
    false, r, { action, address, ...(capture ? { file: opts.output } : { savedAs: opts.saveAs }) });
}
