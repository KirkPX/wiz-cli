import { createSocket } from "node:dgram";
import { z } from "zod";
import { normalizeMac, readPilot, requireLocalAddress, type Pilot } from "./client-local.js";
import { ConfigError, NetworkError } from "./errors.js";

type Settings = {
  address: string; mac: string; source: string; listenerMac: string; waitMs: number;
  devicePort?: number; listenerPort?: number;
};
export type Update = {
  method: "syncPilot" | "firstBeat" | "updateOta" | "spaceSenseTelemetryReport";
  receivedAt: string; pilot?: Pilot; firmware?: string; updateStatus?: number; telemetry?: { counter: number; report: string };
};
const push = z.object({
  method: z.enum(["syncPilot", "firstBeat", "updateOta", "spaceSenseTelemetryReport"]),
  id: z.union([z.string(), z.number()]).optional(),
  env: z.string().optional(),
  params: z.record(z.string(), z.unknown()),
});

export async function collectUpdates(
  settings: Settings, signal: AbortSignal, onEvent: (update: Update) => void = () => {},
): Promise<Update[]> {
  const address = requireLocalAddress(settings.address);
  const source = requireLocalAddress(settings.source);
  const mac = normalizeMac(settings.mac);
  const phoneMac = normalizeMac(settings.listenerMac)?.replaceAll(":", "");
  if (!mac || !phoneMac) throw new ConfigError("WiZ updates need valid bulb and listener MAC addresses.");
  if (signal.aborted) return [];
  const devicePort = settings.devicePort ?? 38899;
  const socket = createSocket("udp4");
  const events: Update[] = [];
  let registered = false;
  let interval: ReturnType<typeof setInterval> | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  let acceptUpdates = true;
  const send = (packet: object, targetPort = devicePort) => new Promise<void>((resolve, reject) => {
    socket.send(JSON.stringify(packet), targetPort, address, (error) => error ? reject(error) : resolve());
  });
  const registration = (register: boolean) => send({
    method: "registration", params: { register, phoneMac, phoneIp: source, id: "1" },
  });
  try {
    await new Promise<void>((resolve, reject) => {
      socket.on("error", reject);
      socket.bind(settings.listenerPort ?? 38900, source, resolve);
    });
    await new Promise<void>((resolve, reject) => {
      socket.on("error", reject);
      onAbort = resolve;
      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted) { resolve(); return; }
      socket.on("message", (message, sender) => {
        if (!acceptUpdates || sender.address !== address || message.length > 8192) return;
        let json: unknown;
        try { json = JSON.parse(message.toString("utf8")); } catch { return; }
        const checked = push.safeParse(json);
        if (!checked.success) return;
        const { method, params, env, id } = checked.data;
        const from = normalizeMac(params.mac);
        if (from !== mac && (method !== "updateOta" || params.mac !== undefined)) return;
        const update: Update = { method, receivedAt: new Date().toISOString() };
        if (method === "syncPilot") {
          update.pilot = readPilot(params);
          void send({ method, env: env === "dev" ? "dev" : "pro", id, result: { mac: phoneMac } }, sender.port).catch(reject);
        } else if (method === "firstBeat" && typeof params.fwVersion === "string") {
          update.firmware = params.fwVersion;
        } else if (method === "updateOta" && typeof params.updateStatus === "number") {
          update.updateStatus = params.updateStatus;
        }
        if (method === "spaceSenseTelemetryReport") {
          if (typeof params.counter !== "number" || typeof params.report !== "string") return;
          update.telemetry = { counter: params.counter, report: params.report };
        }
        if (events.length >= 1000) return;
        events.push(update);
        onEvent(update);
      });
      registered = true;
      void registration(true).catch(reject);
      interval = setInterval(() => { void registration(true).catch(reject); }, 20_000);
      timeout = setTimeout(resolve, settings.waitMs);
    });
  } catch (cause) {
    throw new NetworkError({ operation: "WiZ updates", host: address, cause });
  } finally {
    acceptUpdates = false;
    if (onAbort) signal.removeEventListener("abort", onAbort);
    clearInterval(interval);
    clearTimeout(timeout);
    if (registered) await registration(false).catch(() => {});
    try { socket.close(); } catch { /* The socket could not bind. */ }
  }
  return events;
}
