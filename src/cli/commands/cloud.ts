import { z } from "zod";
import type { RequestOptions } from "../../client.js";
import { normalizeMac } from "../../client-local.js";
import { ConfigError, UsageError } from "../../errors.js";
import { createClient } from "../client-helpers.js";
import { abortOutcome, assertWritable, confirmDestructive, dryRunSummary, printDryRun, type GuardOptions } from "../guardrails.js";
import { reporter } from "../output.js";
import { readJsonBody, type BodyOptions } from "../read-file.js";

export type CloudOptions = GuardOptions & BodyOptions & { account?: string; baseUrl?: string };
const record = z.record(z.string(), z.unknown());
const label = z.object({
  id: z.union([z.number().int().positive(), z.string().min(1)]),
  name: z.string().nullish(), home_id: z.number().nullish(), room_id: z.number().nullish(),
  light_ids: z.array(z.number()).nullish(),
});
const success = z.object({ success: z.literal(true), data: z.unknown().optional() });
const root = "/api/v2";
export const resources = {
  home: { path: "home", collection: "homes" },
  room: { path: "room", collection: "rooms" },
  group: { path: "group", collection: "groups" },
  scene: { path: "moment", collection: "moments" },
  "quick-action": { path: "room-quick-control", collection: "room_quick_controls" },
  schedule: { path: "schedule", collection: "schedules" },
  "schedule-group": { path: "schedule/group", collection: "schedule_groups" },
  rhythm: { path: "scheduled-preset", collection: "scheduled_presets" },
} as const;
export type Resource = keyof typeof resources;

function validateReply(value: unknown): unknown {
  const result = success.safeParse(value);
  if (!result.success) throw new ConfigError("WiZ returned an unexpected response. Check the current state before retrying.");
  return result.data.data;
}

export async function cloudBody(opts: BodyOptions): Promise<Record<string, unknown>> {
  const parsed = record.safeParse(await readJsonBody(opts));
  if (!parsed.success || !Object.keys(parsed.data).length) {
    throw new UsageError("Pass a JSON object with the fields to send, using --data or --data-file.");
  }
  return parsed.data;
}

export async function cloudChange(
  path: string, request: RequestOptions, description: string, opts: CloudOptions, expected: "record" | "ack",
): Promise<void> {
  const r = reporter(opts);
  const details = {
    method: request.method, path,
    ...(request.body && typeof request.body === "object" ? { fields: Object.keys(request.body) } : {}),
  };
  if (opts.dryRun) {
    printDryRun(dryRunSummary(true, description), true, r, details);
    return;
  }
  const confirmation = await confirmDestructive(description, opts);
  if (!confirmation.confirmed) {
    const outcome = abortOutcome(confirmation.reason, "WiZ made no change.");
    r.result(outcome, outcome.hint ?? outcome.summary);
    if (!outcome.ok) process.exitCode = 1;
    return;
  }
  const { status, data } = await createClient(opts).request(path, request);
  const result = status === 204 ? undefined : validateReply(data);
  if (expected === "ack") {
    if (result !== true && result != null) throw new ConfigError("WiZ did not confirm the change. Check the current state before retrying.");
    printDryRun(dryRunSummary(true, "WiZ confirmed the change."), false, r, details);
    return;
  }
  const item = label.safeParse(result);
  if (!item.success) throw new ConfigError("WiZ did not return the changed record. Check the current state before retrying.");
  printDryRun(dryRunSummary(true, "WiZ confirmed the change."), false, r, { ...details, record: item.data });
}

export async function listResources(kind: Resource, homeId: number | undefined, opts: CloudOptions): Promise<void> {
  if (kind === "scene") {
    reporter(opts).result(await listScenes(homeId!, opts));
    return;
  }
  const path = kind === "home" ? `${root}/user/me` : `${root}/home/${homeId}`;
  const values = validateReply((await createClient(opts).request(path)).data);
  const entries = record.safeParse(values);
  if (!entries.success) throw new ConfigError("WiZ returned an unexpected home response.");
  if (kind !== "home" && String(entries.data.id) !== String(homeId)) {
    throw new ConfigError("WiZ returned a different home than requested.");
  }
  const items = z.array(label).safeParse(entries.data[resources[kind].collection] ?? []);
  if (!items.success) throw new ConfigError(`WiZ returned an unexpected ${kind} list.`);
  reporter(opts).result(items.data);
}

async function listScenes(homeId: number, opts: CloudOptions) {
  const { data } = await createClient(opts).request(`${root}/home/${homeId}/moments`);
  const found = z.array(label).safeParse(validateReply(data));
  if (!found.success) throw new ConfigError("WiZ returned an unexpected scene list.");
  return found.data;
}

export async function applyScene(scene: string, opts: CloudOptions & { homeId?: number }): Promise<void> {
  assertWritable(opts);
  const name = scene.trim();
  const numericId = /^\d+$/.test(name) ? Number(name) : null;
  let id: number | string;
  if (numericId !== null) {
    if (!Number.isSafeInteger(numericId) || numericId < 1) throw new UsageError("Enter a valid scene ID.");
    id = numericId;
  } else {
    if (!name || !opts.homeId) throw new UsageError("Use --home-id to apply a scene by name.");
    const matches = (await listScenes(opts.homeId, opts)).filter((item) => item.name?.toLowerCase() === name.toLowerCase());
    if (matches.length !== 1) throw new UsageError("Use a scene name that matches one scene, or pass its ID.");
    id = matches[0]!.id;
  }
  await cloudChange(`${root}/moment/${encodeURIComponent(id)}`, { method: "POST" },
    `Apply WiZ scene ${id}.`, opts, "ack");
}

export async function changeResource(
  kind: Resource, action: "create" | "update" | "delete", id: number | undefined, opts: CloudOptions,
): Promise<void> {
  assertWritable(opts);
  const base = `${root}/${resources[kind].path}`;
  const path = id === undefined ? base : `${base}/${id}`;
  const method = { create: "POST", update: "PUT", delete: "DELETE" }[action] as "POST" | "PUT" | "DELETE";
  const body = action === "delete" ? undefined : await cloudBody(opts);
  await cloudChange(path, { method, body }, `${action} WiZ ${kind}${id === undefined ? "" : ` ${id}`}.`,
    opts, action === "delete" ? "ack" : "record");
}

export async function cloudPilot(
  kind: "bulb" | "room" | "group" | "home", id: number, opts: CloudOptions & { mac?: string },
): Promise<void> {
  assertWritable(opts);
  const mac = opts.mac ? normalizeMac(opts.mac) : null;
  if (kind === "bulb" && !mac) throw new UsageError("Pass the bulb’s full MAC address with --mac.");
  if (kind !== "bulb" && opts.mac !== undefined) throw new UsageError("--mac is only used for a single bulb.");
  const path = `${root}/${kind === "bulb" ? "light" : kind}/${id}/pilot`;
  const body = await cloudBody(opts);
  const change = typeof body.state === "boolean" && Object.keys(body).length === 1
    ? `Turn WiZ ${kind} ${id} ${body.state ? "on" : "off"}.`
    : `Change the settings for WiZ ${kind} ${id}.`;
  await cloudChange(path, {
    method: "POST", body, ...(mac ? { headers: { "WiZ-mac-address": mac.replaceAll(":", "") } } : {}),
  }, change, opts, "ack");
}

export async function firmwareCloud(id: number, stage: "ota" | "apply-update", opts: CloudOptions & { mac?: string }): Promise<void> {
  assertWritable(opts);
  const mac = opts.mac ? normalizeMac(opts.mac) : null;
  if (stage === "ota" && !mac) throw new UsageError("Pass the bulb’s full MAC address with --mac.");
  await cloudChange(`${root}/light/${id}/${stage}`, {
    method: "POST", ...(mac ? { headers: { "WiZ-mac-address": mac.replaceAll(":", "") } } : {}),
  }, `${stage === "ota" ? "Request firmware for" : "Apply firmware to"} WiZ bulb ${id}.`,
  opts, stage === "ota" ? "record" : "ack");
}
