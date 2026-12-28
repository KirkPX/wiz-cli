import { createHmac } from "node:crypto";
import { createSocket } from "node:dgram";
import { isIPv4 } from "node:net";
import { networkInterfaces } from "node:os";
import { getLocalKey } from "./auth.js";
import { ConfigError, NetworkError, TimeoutError, UsageError } from "./errors.js";

const port = 38899;
export type SystemConfig = {
  mac: string;
  address: string;
  model: string | null;
  firmware: string | null;
  homeId: number | null;
  network: string | null;
  fwOtaStatus?: number;
};
export type Pilot = {
  mac: string | null;
  state: boolean | null;
  dimming: number | null;
  temp: number | null;
  sceneId: number | null;
  r: number | null;
  g: number | null;
  b: number | null;
  rssi: number | null;
  c?: number; w?: number; speed?: number; fanState?: number; fanMode?: number;
  fanSpeed?: number; fanRevrs?: number; fanIndState?: number; ratio?: number;
  pc?: number; devices?: number; schdPsetId?: number; elm?: number;
};
export type PilotUpdate = Partial<{
  state: boolean; dimming: number; temp: number; sceneId: number; r: number; g: number; b: number;
}> & Record<string, unknown>;
export type LocalReadMethod = "getModelConfig" | "getUserConfig" | "getPower" | "getWifiConfig";
export type LocalWriteMethod = "setUserConfig" | "setPilot" | "setState" | "pulse" | "setSystemConfig" | "setModelConfig" | "setEffect" | "syncAmbience" | "reboot" | "reset" | "updateOta";
type Method = "getSystemConfig" | "getPilot" | LocalReadMethod | LocalWriteMethod;
type Reply = { result?: Record<string, unknown>; errorCode?: number };
export class LocalReplyError extends ConfigError {
  constructor(method: Method, readonly code: number) {
    super(`The bulb refused ${method} (code ${code}).`,
      method === "setPilot" ? "If the home requires verified controls, supply its WiZ local security key." : undefined);
  }
}

export type LocalInterface = { address: string; netmask: string };
export type LocalOptions = { timeoutMs?: number; port?: number; interfaces?: () => LocalInterface[]; key?: string };

export function normalizeMac(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const compact = value.replace(/[:-]/g, "").toLowerCase();
  if (!/^[a-f0-9]{12}$/.test(compact) || Number.parseInt(compact.slice(0, 2), 16) % 2 || /^0+$/.test(compact)) {
    return null;
  }
  return compact.match(/../g)!.join(":");
}

export function localAddress(value: string): boolean {
  if (!isIPv4(value)) return false;
  const [a, b] = value.split(".").map(Number);
  return a === 10 || a === 127 || a === 192 && b === 168 || a === 172 && b >= 16 && b <= 31
    || a === 169 && b === 254;
}

export function requireLocalAddress(value: string): string {
  if (!localAddress(value)) throw new UsageError("Use the bulb's private IPv4 address.");
  return value;
}

function interfaces(): LocalInterface[] {
  // Pin the adapter on machines with more than one local network.
  const filter = process.env.WIZ_LOCAL_INTERFACE;
  if (filter) requireLocalAddress(filter);
  return Object.values(networkInterfaces()).flatMap((entries) =>
    entries?.filter((entry) => entry.family === "IPv4" && localAddress(entry.address)
      && (filter ? entry.address === filter : !entry.internal)) ?? []);
}

function broadcast(link: LocalInterface): string {
  const mask = link.netmask.split(".").map(Number);
  return link.address.split(".").map((part, index) => Number(part) | (255 ^ mask[index]!)).join(".");
}

function parseReply(packet: Buffer, method: Method): Reply | undefined {
  try {
    const response: unknown = JSON.parse(packet.toString("utf8"));
    if (!record(response) || response.method !== method) return undefined;
    if (record(response.error) && typeof response.error.code === "number") return { errorCode: response.error.code };
    if (record(response.result)) return { result: response.result };
  } catch {
    // Other protocols and partial packets can share the discovery socket.
  }
  return undefined;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const integer = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) ? value : null;
const label = (value: unknown): string | null =>
  typeof value === "string" && value.length ? value : null;

function system(address: string, value: Record<string, unknown>): SystemConfig | undefined {
  const mac = normalizeMac(value.mac);
  return mac ? {
    mac, address, model: label(value.moduleName), firmware: label(value.fwVersion),
    homeId: integer(value.homeId), network: label(value.ssid),
    ...(typeof value.fwOtaStatus === "number" ? { fwOtaStatus: value.fwOtaStatus } : {}),
  } : undefined;
}

export function pilotPacket(params: PilotUpdate, key?: string, now = Date.now()): Buffer {
  return encodePacket("setPilot", params, key, now);
}

export function validLocalKey(key: string): boolean {
  return /^[a-f0-9]{32,128}$/i.test(key) && key.length % 2 === 0;
}

function encodePacket(method: Method, params: Record<string, unknown>, key?: string, now = Date.now()): Buffer {
  if (!key) return Buffer.from(JSON.stringify({ method, params }));
  if (!validLocalKey(key)) {
    throw new ConfigError("The WiZ local security key must be hexadecimal.");
  }
  const signed = { ...params, sigTs: Math.floor(now / 1000) };
  const hmac = createHmac("sha256", Buffer.from(key, "hex")).update(JSON.stringify(signed)).digest("base64");
  return Buffer.from(JSON.stringify({ method, params: signed, env: "pro", hmac }));
}

export class WiZLocalClient {
  private readonly timeoutMs: number;
  private readonly port: number;
  private readonly interfaces: () => LocalInterface[];
  private readonly key?: string;

  constructor(options: LocalOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? 1500;
    this.port = options.port ?? port;
    this.interfaces = options.interfaces ?? interfaces;
    const homeId = Number(process.env.WIZ_LOCAL_HOME_ID);
    this.key = options.key ?? process.env.WIZ_LOCAL_KEY
      ?? (Number.isSafeInteger(homeId) && homeId > 0 ? getLocalKey(homeId) ?? undefined : undefined);
  }

  async discover(): Promise<SystemConfig[]> {
    const links = this.interfaces();
    if (!links.length) throw new ConfigError("No suitable local IPv4 interface was found.");
    const scans = await Promise.allSettled(links.map((link) => this.broadcast(link)));
    const reachable = scans.filter((scan) => scan.status === "fulfilled");
    if (!reachable.length) {
      const failed = scans.find((scan) => scan.status === "rejected");
      throw failed?.reason ?? new ConfigError("WiZ discovery did not start.");
    }
    const devices = new Map<string, SystemConfig>();
    for (const { value } of reachable) {
      for (const device of value) devices.set(device.mac, device);
    }
    return [...devices.values()].sort((a, b) => a.mac.localeCompare(b.mac));
  }

  async getSystemConfig(address: string): Promise<SystemConfig> {
    const info = system(address, await this.exchange(address, "getSystemConfig"));
    if (!info) throw new ConfigError("The bulb did not give a valid MAC address.");
    return info;
  }

  async getPilot(address: string, head?: number): Promise<Pilot> {
    if (head !== undefined && head !== 1 && head !== 2) throw new UsageError("Choose lamp output 1 or 2.");
    const packet = head === undefined ? undefined : encodePacket("getPilot", { devices: head - 1 }, this.key);
    const pilot = readPilot(await this.exchange(address, "getPilot", packet));
    if (head !== undefined && pilot.devices !== head) throw new ConfigError("The lamp did not report state for the selected output.");
    return pilot;
  }

  async setPilot(address: string, params: PilotUpdate, key?: string): Promise<void> {
    const result = await this.exchange(address, "setPilot", pilotPacket(params, key ?? this.key));
    if (result.success !== true) throw new ConfigError("The bulb did not confirm the change. Read its state before retrying.");
  }

  async readConfig(address: string, method: LocalReadMethod): Promise<Record<string, unknown>> {
    return await this.exchange(address, method);
  }

  async writeCommand(address: string, method: LocalWriteMethod, params: Record<string, unknown>, key?: string): Promise<void> {
    if (method === "setPilot") return await this.setPilot(address, params, this.key ?? key);
    const result = await this.exchange(address, method, encodePacket(method, params, this.key ?? key));
    if (result.success === false) throw new ConfigError("The bulb refused the change.");
  }

  private exchange(address: string, method: Method, packet?: Buffer): Promise<Record<string, unknown>> {
    requireLocalAddress(address);
    const request = packet ?? encodePacket(method, {}, this.key);
    return new Promise((resolve, reject) => {
      const socket = createSocket("udp4");
      const timer = setTimeout(() => close(new TimeoutError({ operation: method, timeoutMs: this.timeoutMs })), this.timeoutMs);
      const close = (error?: Error, result?: Record<string, unknown>) => {
        clearTimeout(timer);
        try { socket.close(); } catch { /* Socket never bound. */ }
        if (error) reject(error);
        else resolve(result!);
      };
      const fail = (error: unknown) => close(new NetworkError({ operation: method, host: address, cause: error }));
      socket.on("error", fail);
      socket.on("message", (message, sender) => {
        if (sender.address !== address || sender.port !== this.port) return;
        const reply = parseReply(message, method);
        if (!reply) return;
        if (reply.errorCode !== undefined) {
          close(new LocalReplyError(method, reply.errorCode));
        } else close(undefined, reply.result);
      });
      socket.send(request, this.port, address, (error) => {
        if (error) fail(error);
      });
    });
  }

  private broadcast(link: LocalInterface): Promise<SystemConfig[]> {
    const request = encodePacket("getSystemConfig", {}, this.key);
    return new Promise((resolve, reject) => {
      const socket = createSocket("udp4");
      const destination = broadcast(link);
      const found = new Map<string, SystemConfig>();
      const timer = setTimeout(() => finish(), this.timeoutMs);
      const finish = (error?: unknown) => {
        clearTimeout(timer);
        try { socket.close(); } catch { /* Socket never bound. */ }
        if (error) reject(new NetworkError({ operation: "WiZ discovery", host: destination, cause: error }));
        else resolve([...found.values()]);
      };
      socket.on("error", finish);
      socket.on("message", (message, sender) => {
        if (!localAddress(sender.address) || sender.port !== this.port
          || broadcast({ address: sender.address, netmask: link.netmask }) !== destination) return;
        const reply = parseReply(message, "getSystemConfig");
        const device = reply?.result && system(sender.address, reply.result);
        if (device) found.set(device.mac, device);
      });
      socket.bind(0, link.address, () => {
        try {
          socket.setBroadcast(true);
          // Loopback stays on this computer and lets tests exercise real UDP.
          const target = link.address.startsWith("127.") ? link.address : destination;
          socket.send(request, this.port, target, (error) => {
            if (error) finish(error);
          });
        } catch (error) {
          finish(error);
        }
      });
    });
  }
}

export function readPilot(result: Record<string, unknown>): Pilot {
  const extra = Object.fromEntries(["c", "w", "speed", "fanState", "fanMode", "fanSpeed", "fanRevrs",
    "fanIndState", "ratio", "pc", "devices", "schdPsetId", "elm"].flatMap((name) =>
    typeof result[name] === "number" ? [[name, result[name]]] : []));
  return {
    mac: normalizeMac(result.mac), state: typeof result.state === "boolean" ? result.state : null,
    dimming: integer(result.dimming), temp: integer(result.temp), sceneId: integer(result.sceneId),
    r: integer(result.r), g: integer(result.g), b: integer(result.b), rssi: integer(result.rssi),
    ...extra,
  };
}
