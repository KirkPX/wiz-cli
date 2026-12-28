import { z } from "zod";
import { ApiClient } from "./client.js";
import { ApiError, ConfigError } from "./errors.js";
import { localAddress, normalizeMac } from "./client-local.js";

const id = z.union([z.number().int().positive(), z.string().min(1)]);
const light = z.object({
  id: id.optional(),
  name: z.string().nullish(),
  mac_address: z.string().nullish(),
  model_id: id.nullish(),
  ip: z.string().nullish(),
  connection_status: z.boolean().nullish(),
  last_report_date: z.string().nullish(),
  fw_version: z.string().nullish(),
  fw_update_status: z.number().nullish(),
  state: z.boolean().nullish(),
});
const home = z.object({ id, lights: z.array(light).nullish(), region: z.string().nullish() });
const account = z.object({
  success: z.literal(true), data: z.object({ id, homes: z.array(home).nullish() }),
});
const homeReply = z.object({ success: z.literal(true), data: home });
const lightsReply = z.object({
  success: z.literal(true), data: z.union([
    z.array(light), z.object({ id: id.optional(), region: z.string().nullish(), lights: z.array(light) }),
  ]),
});

async function readHomeLights(client: Pick<ApiClient, "request">, entry: z.infer<typeof home>) {
  if (entry.lights != null) return { ...entry, lights: entry.lights };
  const path = `/api/v2/home/${encodeURIComponent(entry.id)}`;
  try {
    const response = lightsReply.safeParse((await client.request(`${path}/lights`)).data);
    if (!response.success) throw new ConfigError("WiZ returned an unexpected device list.");
    const data = response.data.data;
    if (Array.isArray(data)) return { ...entry, lights: data };
    if (data.id !== undefined && String(data.id) !== String(entry.id)) {
      throw new ConfigError("WiZ returned a device list for a different home.");
    }
    return { ...entry, region: data.region ?? entry.region, lights: data.lights };
  } catch (error) {
    if (!(error instanceof ApiError) || ![404, 405].includes(error.status)) throw error;
  }
  // The WiZ app also reads a home with its lights included.
  const response = homeReply.safeParse((await client.request(path)).data);
  if (!response.success || String(response.data.data.id) !== String(entry.id) || response.data.data.lights == null) {
    throw new ConfigError("WiZ returned an unexpected home response.");
  }
  return { ...response.data.data, lights: response.data.data.lights, region: response.data.data.region ?? entry.region };
}

export type CloudLight = {
  id?: string | number;
  mac: string;
  name: string | null;
  address: string | null;
  model: string | null;
  homeId: number | null;
  region: string | null;
  cloud: "online" | "offline" | "unknown";
  lastSeen: string | null;
  firmware?: string;
  fwUpdateStatus?: number;
  power?: "on" | "off";
};

export async function cloudInventory(client: Pick<ApiClient, "request">): Promise<{
  lights: CloudLight[]; incomplete: boolean;
}> {
  const result = account.safeParse((await client.request("/api/v2/user/me")).data);
  if (!result.success) throw new ConfigError("WiZ returned an unexpected account response.");
  const homes = result.data.data.homes ?? [];
  const reads = await Promise.allSettled(homes.map((entry) => readHomeLights(client, entry)));
  const lights = new Map<string, CloudLight>();
  let incomplete = false;
  for (const entry of reads) {
    if (entry.status === "rejected") {
      incomplete = true;
      continue;
    }
    for (const item of entry.value.lights) {
      const mac = normalizeMac(item.mac_address);
      if (!mac) {
        incomplete = true;
        continue;
      }
      const date = item.last_report_date ? Date.parse(item.last_report_date) : NaN;
      const homeId = Number(entry.value.id);
      lights.set(mac, {
        id: item.id, mac, name: item.name || null, model: item.model_id == null ? null : String(item.model_id),
        address: item.ip && localAddress(item.ip) ? item.ip : null,
        homeId: Number.isSafeInteger(homeId) && homeId > 0 ? homeId : null,
        region: entry.value.region ?? null,
        cloud: item.connection_status === true ? "online" : item.connection_status === false ? "offline" : "unknown",
        lastSeen: Number.isFinite(date) ? new Date(date).toISOString() : null,
        ...(item.fw_version ? { firmware: item.fw_version } : {}),
        ...(typeof item.fw_update_status === "number" ? { fwUpdateStatus: item.fw_update_status } : {}),
        ...(typeof item.state === "boolean" ? { power: item.state ? "on" : "off" } : {}),
      });
    }
  }
  return { lights: [...lights.values()], incomplete };
}
