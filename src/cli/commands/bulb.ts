import { z } from "zod";
import type { RequestOptions } from "../../client.js";
import { cloudInventory } from "../../client-cloud.js";
import { localAddress, normalizeMac } from "../../client-local.js";
import { ConfigError, UsageError } from "../../errors.js";
import { createClient } from "../client-helpers.js";
import { abortOutcome, assertWritable, confirmDestructive, dryRunSummary, printDryRun, type GuardOptions } from "../guardrails.js";
import { reporter } from "../output.js";

type Options = GuardOptions & { account?: string; baseUrl?: string };
type Target = { id: number; mac: string };
const deviceReply = z.object({
  success: z.literal(true),
  data: z.object({ id: z.union([z.number().int().positive(), z.string().min(1)]), name: z.string().nullish() }),
});
const removalReply = z.object({ success: z.literal(true), data: z.literal(true).nullish() });

export async function listBulbs(opts: Options): Promise<void> {
  const { lights, incomplete } = await cloudInventory(createClient(opts));
  const r = reporter(opts);
  if (incomplete) r.warn("WiZ did not return the complete bulb list.");
  r.result(lights, lights.map((light) => `${light.id ?? "unknown"}  ${light.mac}  ${light.name ?? "WiZ bulb"}`).join("\n") || "WiZ cloud returned no bulbs.");
  if (incomplete) process.exitCode = 1;
}

function bulbIdentity(input: string): string {
  const mac = normalizeMac(input);
  if (!mac) throw new UsageError("Enter the bulb’s full MAC address.");
  return mac;
}

function bulbName(input: string): string {
  const name = input.trim();
  if (!name || /\p{C}/u.test(name)) throw new UsageError("Enter a valid bulb name.");
  return name;
}

async function changeBulb(path: string, request: RequestOptions, summary: string, details: object, opts: Options) {
  const r = reporter(opts);
  if (opts.dryRun) {
    printDryRun(dryRunSummary(true, summary), true, r, { ...details });
    return;
  }
  const confirmation = await confirmDestructive(summary, opts);
  if (!confirmation.confirmed) {
    const outcome = abortOutcome(confirmation.reason, "WiZ made no change.");
    r.result(outcome, outcome.hint ?? outcome.summary);
    if (!outcome.ok) process.exitCode = 1;
    return;
  }
  const { data, status } = await createClient(opts).request(path, request);
  let result = details;
  if (request.method === "DELETE") {
    if (status !== 204 && !removalReply.safeParse(data).success) {
      throw new ConfigError("WiZ did not confirm bulb removal. Check your device list before retrying.");
    }
  } else {
    const response = deviceReply.safeParse(data);
    if (!response.success) throw new ConfigError("WiZ did not confirm the bulb change. Check your device list before retrying.");
    result = { ...details, id: response.data.data.id, name: response.data.data.name };
  }
  printDryRun(dryRunSummary(true, "WiZ confirmed the bulb change."), false, r, { ...result });
}

export async function registerBulb(macInput: string, opts: Options & {
  address: string; name: string; homeId: number; roomId: number;
}): Promise<void> {
  assertWritable(opts);
  const mac = bulbIdentity(macInput);
  const name = bulbName(opts.name);
  if (!localAddress(opts.address)) throw new UsageError("Enter the bulb’s private IPv4 address.");
  const body = { mac_address: mac.replaceAll(":", ""), ip: opts.address, name, home_id: opts.homeId, room_id: opts.roomId };
  await changeBulb("/api/v2/light", { method: "POST", body },
    `Register ${name} (${mac}) in WiZ room ${opts.roomId}.`,
    { mac, name, address: opts.address, homeId: opts.homeId, roomId: opts.roomId }, opts);
}

export async function updateBulb(target: Target, changes: { name?: string; room_id?: number; group_id?: number | null }, opts: Options) {
  assertWritable(opts);
  const mac = bulbIdentity(target.mac);
  const body = { ...changes, ...(changes.name === undefined ? {} : { name: bulbName(changes.name) }) };
  const headers = { "WiZ-mac-address": mac.replaceAll(":", "") };
  await changeBulb(`/api/v2/light/${target.id}`, { method: "PUT", headers, body },
    changes.name === undefined ? `Move WiZ bulb ${target.id} (${mac}).` : `Rename WiZ bulb ${target.id} (${mac}) to ${body.name}.`,
    { id: target.id, mac, ...body }, opts);
}

export async function removeBulb(target: Target, opts: Options): Promise<void> {
  assertWritable(opts);
  const mac = bulbIdentity(target.mac);
  await changeBulb(`/api/v2/light/${target.id}`, { method: "DELETE", headers: { "WiZ-mac-address": mac.replaceAll(":", "") } },
    `Remove WiZ bulb ${target.id} (${mac}) from its home.`, { id: target.id, mac }, opts);
}

export async function moveBulb(id: number, opts: Options & {
  mac: string; roomId?: number; groupId?: number; ungroup?: boolean;
}): Promise<void> {
  assertWritable(opts);
  if ((!opts.roomId && !opts.groupId && !opts.ungroup) || (opts.groupId && opts.ungroup)) {
    throw new UsageError("Pass --room-id or --group-id to move a bulb, or --ungroup to remove it from its group.");
  }
  await updateBulb({ id, mac: opts.mac }, {
    ...(opts.roomId ? { room_id: opts.roomId } : {}),
    ...(opts.groupId || opts.ungroup ? { group_id: opts.groupId ?? null } : {}),
  }, opts);
}
