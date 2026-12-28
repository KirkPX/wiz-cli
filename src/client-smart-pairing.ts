import { createSocket } from "node:dgram";
import { setTimeout as delay } from "node:timers/promises";
import { localAddress, normalizeMac, requireLocalAddress } from "./client-local.js";
import { ConfigError, InterruptedError, NetworkError, TimeoutError } from "./errors.js";

export const guideLengths = [515, 514, 513, 512];

function crc8(bytes: Iterable<number>): number {
  let crc = 0;
  for (const value of bytes) {
    crc ^= value;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0x8c : 0);
  }
  return crc;
}

function valueLengths(value: number, index: number): number[] {
  const crc = crc8([value, index]);
  return [40 + (crc & 0xf0) + (value >>> 4), 296 + index, 40 + ((crc & 0x0f) << 4) + (value & 0x0f)];
}

export function smartPairingLengths(ssid: string, password: string, bssid: string, source: string) {
  const ssidBytes = Buffer.from(ssid);
  const passwordBytes = Buffer.from(password);
  if (!ssidBytes.length || ssidBytes.length > 32 || passwordBytes.length < 8 || passwordBytes.length > 63
    || ssidBytes.includes(0) || passwordBytes.includes(0)) {
    throw new ConfigError("Smart Pairing needs a 1–32 byte Wi-Fi name and an 8–63 byte password.");
  }
  const accessPoint = normalizeMac(bssid);
  if (!accessPoint) throw new ConfigError("Smart Pairing requires a Wi-Fi access point MAC address.");
  const ap = Buffer.from(accessPoint.replaceAll(":", ""), "hex");
  const ip = requireLocalAddress(source).split(".").map(Number);
  const total = 9 + passwordBytes.length + ssidBytes.length;
  const fields = [total, passwordBytes.length, crc8(ssidBytes), crc8(ap), 0, ...ip, ...passwordBytes, ...ssidBytes];
  fields[4] = fields.reduce((xor, byte) => xor ^ byte, 0);
  const tuples = fields.map((byte, index) => valueLengths(byte, index));
  for (let index = 0; index < ap.length; index++) {
    tuples.splice(5 + index * 4, 0, valueLengths(ap[index]!, total + index));
  }
  return { lengths: tuples.flat(), replyMarker: total };
}

type SmartConfig = { mac: string; source: string; bssid: string; ssid: string; password: string; waitMs: number };
type Network = { destination?: string; port?: number; replyPort?: number; gapMs?: number; guideMs?: number };
export async function smartPairing(config: SmartConfig, signal: AbortSignal, network: Network = {}): Promise<string> {
  const expected = normalizeMac(config.mac);
  if (!expected) throw new ConfigError("Smart Pairing requires the bulb's full MAC address.");
  const { lengths, replyMarker } = smartPairingLengths(config.ssid, config.password, config.bssid, config.source);
  if (signal.aborted) throw new InterruptedError();
  const destination = network.destination ?? "255.255.255.255";
  const sender = createSocket("udp4");
  const listener = createSocket("udp4");
  const stopSending = new AbortController();
  const close = () => {
    stopSending.abort();
    for (const socket of [sender, listener]) {
      try { socket.close(); } catch { /* Could not bind the socket. */ }
    }
  };
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const host = await new Promise<string>((resolve, reject) => {
      const fail = (cause: unknown) => reject(new NetworkError({ operation: "WiZ Smart Pairing", host: config.source, cause }));
      const onAbort = () => reject(new InterruptedError());
      signal.addEventListener("abort", onAbort, { once: true, signal: stopSending.signal });
      sender.on("error", fail);
      listener.on("error", fail);
      timeout = setTimeout(() => reject(new TimeoutError({ operation: "WiZ Smart Pairing", timeoutMs: config.waitMs })), config.waitMs);
      listener.on("message", (packet, peer) => {
        if (packet.length !== 11 || packet[0] !== replyMarker) return;
        const mac = normalizeMac(packet.subarray(1, 7).toString("hex"));
        const address = [...packet.subarray(7)].join(".");
        if (mac === expected && address === peer.address && localAddress(address)) resolve(address);
      });
      listener.bind(network.replyPort ?? 18266, () => {
        sender.bind(0, config.source, async () => {
          try {
            sender.setBroadcast(true);
            const gap = network.gapMs ?? 8;
            const end = Date.now() + Math.max(0, config.waitMs - Math.min(15_000, config.waitMs / 4));
            const sendLengths = async (values: number[], until: number) => {
              for (const length of values) {
                if (stopSending.signal.aborted || Date.now() >= until) return;
                await new Promise<void>((sent, sendError) => sender.send(Buffer.alloc(length), network.port ?? 7001,
                  destination, (error) => error ? sendError(error) : sent()));
                await delay(gap, undefined, { signal: stopSending.signal });
              }
            };
            while (!stopSending.signal.aborted && Date.now() < end) {
              const cycle = Date.now();
              const guideEnd = Math.min(cycle + (network.guideMs ?? 2000), end);
              const dataEnd = Math.min(cycle + 6000, end);
              while (!stopSending.signal.aborted && Date.now() < guideEnd) await sendLengths(guideLengths, guideEnd);
              while (!stopSending.signal.aborted && Date.now() < dataEnd) await sendLengths(lengths, dataEnd);
            }
          } catch (error) {
            if (!stopSending.signal.aborted) fail(error);
          }
        });
      });
    });
    return host;
  } finally {
    clearTimeout(timeout);
    close();
  }
}
