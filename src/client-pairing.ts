import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { request } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { ConfigError, InterruptedError, NetworkError, TimeoutError } from "./errors.js";
import { normalizeMac, requireLocalAddress, WiZLocalClient, type SystemConfig, type Pilot } from "./client-local.js";
import { addressFor, knownNeighbor, SetupIdentityUnavailable, withSetupWifi } from "./setup-wifi.js";

const bulbAddress = "192.168.56.1";
const certificateBlock = "3Ryb290Y2F4My5wN"; // The public certificate bytes at offsets [15, 1].
type Device = { mac: string; status: number };
type Route = "/device" | "/pairing" | "/complete";
type SetupResult = { result: "fixed"; address: string } | { result: "waiting" };
type SetupOptions = {
  mac: string; ssid: string; password: string; homeId: number; region: string; wait: number;
  knownAddress?: string | null;
  progress?: (message: string) => void;
};

export function validPairingRegion(value: string): boolean {
  return /^[a-z]{2,12}(?:-[a-z0-9]{1,12})*$/.test(value);
}

export function setupPacket(ssid: string, password: string, homeId: number, region: string, iv = randomBytes(16), time = Date.now()) {
  const name = Buffer.from(ssid, "utf8");
  const pass = Buffer.from(password, "utf8");
  if (name.length < 1 || name.length > 32 || pass.length < 8 || pass.length > 63
    || name.includes(0) || pass.includes(0)) {
    throw new ConfigError("WiZ setup needs a 1–32 byte network name and an 8–63 byte WPA2 password.");
  }
  if (!Number.isSafeInteger(homeId) || homeId < 1) {
    throw new ConfigError("WiZ setup requires the bulb’s WiZ home ID.");
  }
  if (!validPairingRegion(region)) throw new ConfigError("WiZ setup requires a valid home region.");
  // The vendor's manual-pairing format uses the selected public certificate bytes for this key.
  // See https://github.com/50ck/wiz/blob/80624dce3cd381e08f986d13df83b1dce2828fc1/src/wiz/pairing.py
  const key = Buffer.from(createHash("md5").update(certificateBlock).digest("hex"), "ascii");
  const encrypt = (bytes: Buffer) => {
    const cipher = createCipheriv("aes-256-cbc", key, iv);
    return Buffer.concat([cipher.update(bytes), cipher.final()]).toString("base64");
  };
  let split = Math.ceil(pass.length / 2);
  while (split < pass.length && (pass[split]! & 0xc0) === 0x80) split++;
  return {
    enc_ssid: encrypt(name), enc_pwd: encrypt(pass.subarray(0, split)),
    pwd: pass.subarray(split).toString("utf8"), offsets: [15, 1], iv: iv.toString("base64"),
    hid: homeId, env: "pro", reg: region, ts: Math.floor(time / 1000),
  };
}

export function pairingRequest(host: string, source: string, route: Route, body?: object): Promise<Record<string, unknown>> {
  requireLocalAddress(host);
  requireLocalAddress(source);
  const timeoutMs = 2500;
  return new Promise((resolve, reject) => {
    const signal = AbortSignal.timeout(timeoutMs);
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = request({
      hostname: host, port: 80, localAddress: source, path: route, signal, method: data === undefined ? "GET" : "POST",
      agent: false, headers: data === undefined ? {} : {
        "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(data),
      },
    }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        reject(new ConfigError(`The bulb refused ${route} (HTTP ${res.statusCode ?? "unknown"}).`));
        return;
      }
      let bytes = 0;
      const chunks: Buffer[] = [];
      res.on("data", (part: Buffer) => {
        bytes += part.length;
        if (bytes > 8192) {
          reject(new ConfigError("The bulb returned an oversized setup response."));
          req.destroy();
        } else chunks.push(part);
      });
      res.on("error", fail);
      res.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        try {
          const value: unknown = raw ? JSON.parse(raw) : {};
          if (!object(value)) throw new ConfigError("The bulb returned invalid setup data.");
          if (value.error || value.success === false || object(value.result) && value.result.success === false) {
            throw new ConfigError(`The bulb reported a failure for ${route}.`);
          }
          resolve(value);
        } catch (error) {
          reject(error instanceof ConfigError ? error : new ConfigError("The bulb returned unreadable setup data."));
        }
      });
    });
    function fail(cause: unknown) {
      reject(signal.aborted ? new TimeoutError({ operation: route, timeoutMs })
        : new NetworkError({ operation: route, host, cause }));
    }
    req.on("error", fail);
    req.end(data);
  });
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function identity(value: Record<string, unknown>, expected: string): Device {
  const mac = normalizeMac(value.mac);
  if (mac !== expected || typeof value.status !== "number" || !Number.isInteger(value.status)
    || typeof value.name !== "string" || !value.name || typeof value.fw !== "string" || !value.fw) {
    throw new ConfigError("The device did not identify itself as the selected WiZ bulb.");
  }
  return { mac, status: value.status };
}

function cancelled(signal: AbortSignal): void {
  if (signal.aborted) throw new InterruptedError();
}

/** Pair a known bulb by MAC, then confirm it answers on the usual network. */
export async function setupBulb(
  opts: SetupOptions,
  deps: {
    connect: typeof withSetupWifi; http: typeof pairingRequest; local: Pick<WiZLocalClient, "discover" | "getPilot">;
    sourceFor: typeof addressFor; neighbor?: typeof knownNeighbor; sleep(ms: number): Promise<unknown>; now(): number;
  } = {
    connect: withSetupWifi, http: pairingRequest, local: new WiZLocalClient(),
    sourceFor: addressFor, neighbor: knownNeighbor, sleep: delay, now: Date.now,
  },
): Promise<SetupResult> {
  const mac = normalizeMac(opts.mac);
  if (!mac) throw new ConfigError("The bulb’s full MAC address is required for setup.");
  const payload = setupPacket(opts.ssid, opts.password, opts.homeId, opts.region);
  const hotspot = `WiZConfig_${mac.replaceAll(":", "").slice(-4)}`;
  const paired = await deps.connect(hotspot, bulbAddress, opts.wait, async (source, signal, link) => {
    const peers = link?.peers ?? [bulbAddress];
    opts.progress?.(`Reading the bulb’s identity from ${source} on TCP port 80 at ${peers.join(" or ")}.`);
    const recheck = async (peer: string) => {
      cancelled(signal);
      if (link && !await link.isCurrent(peer)) {
        throw new SetupIdentityUnavailable("The computer lost its setup Wi-Fi connection during the bulb’s identity check.");
      }
      cancelled(signal);
    };
    let peer: string | undefined;
    for (let attempt = 0; attempt < 3 && !peer; attempt++) {
      for (const candidate of peers) {
        await recheck(candidate);
        try {
          identity(await deps.http(candidate, source, "/device"), mac);
          peer = candidate;
          break;
        } catch (error) {
          if (!(error instanceof NetworkError || error instanceof TimeoutError)) throw error;
        }
      }
      if (!peer && attempt < 2) await deps.sleep(250);
    }
    if (!peer) throw new SetupIdentityUnavailable("The computer joined setup Wi-Fi, but the bulb’s identity did not answer.");
    await recheck(peer);
    opts.progress?.("The bulb’s identity matched. Sending the home Wi-Fi settings.");
    try {
      await deps.http(peer, source, "/pairing", { ...payload, ts: Math.floor(Date.now() / 1000) });
    } catch (error) {
      // A bulb may leave its hotspot before sending an HTTP reply. Read back
      // state and verify the same MAC on the LAN, without repeating the write.
      if (!(error instanceof NetworkError) && !(error instanceof TimeoutError)) throw error;
    }
    let misses = 0;
    const end = deps.now() + 35_000;
    do {
      cancelled(signal);
      try {
        const seen = identity(await deps.http(peer, source, "/device"), mac);
        if ([4, 6, 8].includes(seen.status)) throw new ConfigError("The bulb could not join the new Wi-Fi network.");
        if (seen.status === 5) return true;
        misses = 0;
      } catch (error) {
        if (!(error instanceof NetworkError) && !(error instanceof TimeoutError)) throw error;
        if (++misses >= 3) return true;
      }
      await deps.sleep(1000);
    } while (deps.now() < end);
    throw new ConfigError("The bulb stayed on its setup network after the pairing request.");
  }, undefined, opts.progress);
  if (!paired) return { result: "waiting" };

  opts.progress?.("Back on the original Wi-Fi. Checking whether the bulb joined.");
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.on("SIGINT", interrupt);
  try {
    const end = deps.now() + 90_000;
    let completed = false;
    do {
      cancelled(controller.signal);
      const discoveries: SystemConfig[] = await deps.local.discover().catch(() => []);
      const seen = discoveries.find((entry) => entry.mac === mac)?.address;
      const candidates: Set<string | null | undefined> = new Set([
        seen, opts.knownAddress, seen ? null : await deps.neighbor?.(mac),
      ]);
      for (const address of candidates) {
        if (!address || address === bulbAddress) continue;
        const source = deps.sourceFor(address);
        if (!source) continue;
        if (!completed) {
          try {
            if (identity(await deps.http(address, source, "/device"), mac).status !== 5) continue;
          } catch (error) {
            if (error instanceof ConfigError || error instanceof NetworkError || error instanceof TimeoutError) continue;
            throw error;
          }
          cancelled(controller.signal);
          try {
            await deps.http(address, source, "/complete", {});
          } catch (error) {
            if (!(error instanceof NetworkError) && !(error instanceof TimeoutError)) throw error;
          }
          completed = true;
        }
        const pilot: Pilot | null = await deps.local.getPilot(address).catch(() => null);
        if (pilot?.mac === mac || (pilot?.mac == null && pilot && seen === address)) {
          return { result: "fixed", address };
        }
      }
      await deps.sleep(1000);
    } while (deps.now() < end);
    throw new ConfigError(completed ? "The bulb accepted setup but did not confirm its local state."
      : "The bulb did not appear in setup completion mode on the local network.");
  } finally {
    process.off("SIGINT", interrupt);
  }
}
