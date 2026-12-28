import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { isIPv4 } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { ConfigError, InterruptedError } from "./errors.js";

const exec = promisify(execFile);
type Connection = { ssid: string; profile: string };
export type SetupLink = { peers: string[]; isCurrent(peer: string): Promise<boolean> };

// Only reads made before sending credentials may ask for another association.
export class SetupIdentityUnavailable extends ConfigError {}
export type Wifi = {
  current(): Promise<Connection | undefined>;
  addressFor(host: string): string | undefined;
  findSetupNetwork?(ssid: string): Promise<string | undefined>;
  setupGateway?(): Promise<string | undefined>;
  join(ssid: string): Promise<void>;
  restore(connection: Connection): Promise<void>;
  lanReady?(setupHost: string): boolean;
  dispose(): Promise<void>;
};

async function run(file: string, args: string[], optional = false): Promise<string> {
  try {
    return (await exec(file, args, {
      timeout: 8000, windowsHide: true, env: { ...process.env, LC_ALL: "C" },
    })).stdout;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new ConfigError(`The Wi-Fi tool ${file} is unavailable.`,
        "This command needs a Wi-Fi adapter and permission to join a network.");
    }
    if (optional) return "";
    throw new ConfigError("The operating system refused the Wi-Fi command.",
      "Check that Wi-Fi is enabled and this account can change networks.");
  }
}

async function macWifi(): Promise<Wifi> {
  const setup = "/usr/sbin/networksetup";
  const ports = await run(setup, ["-listallhardwareports"]);
  const iface = ports.match(/Hardware Port: (?:Wi-Fi|AirPort)\s*\nDevice: (en\d+)/)?.[1];
  if (!iface) throw new ConfigError("No Wi-Fi adapter was found.");
  const connect = async (ssid: string) => { await run(setup, ["-setairportnetwork", iface, ssid], true); };
  return {
    async findSetupNetwork(ssid) {
      const output = await run("/usr/sbin/system_profiler", ["SPAirPortDataType", "-json"], true);
      if (!output) throw new ConfigError("macOS could not scan for the bulb’s setup Wi-Fi.");
      let data: unknown;
      try {
        data = JSON.parse(output);
      } catch {
        throw new ConfigError("macOS returned an unreadable Wi-Fi scan.");
      }
      return macSetupNetwork(data, ssid);
    },
    addressFor: (host) => addressFor(host, iface),
    async setupGateway() {
      const output = await run("/usr/sbin/ipconfig", ["getoption", iface, "router"], true);
      return output.trim().split(/\s+/)[0] || undefined;
    },
    async current() {
      const summary = await run("/usr/sbin/ipconfig", ["getsummary", iface], true);
      const ssid = summary.match(/^\s*SSID\s*:\s*(.+)$/m)?.[1];
      return ssid ? { ssid, profile: ssid } : undefined;
    },
    join: connect,
    restore: ({ profile }) => connect(profile),
    lanReady: (setupHost) => !addressFor(setupHost, iface) && (networkInterfaces()[iface] ?? [])
      .some((entry) => entry.family === "IPv4" && !entry.address.startsWith("169.254.")),
    async dispose() {},
  };
}

/** Keep the spelling broadcast by the bulb, because Wi-Fi names are case sensitive. */
export function macSetupNetwork(node: unknown, ssid: string): string | undefined {
  if (!node || typeof node !== "object") return undefined;
  const record = node as Record<string, unknown>;
  const name = record._name;
  if (typeof name === "string" && name.toLowerCase() === ssid.toLowerCase()
    && typeof record.spairport_network_channel === "string") return name;
  for (const value of Object.values(record)) {
    const found = macSetupNetwork(value, ssid);
    if (found) return found;
  }
  return undefined;
}

// NetworkManager's terse escaping makes a colon in an SSID or profile unambiguous.
function nmFields(line: string): string[] {
  return (line.match(/(?:\\.|[^:\\])+|(?<=^|:)(?=:|$)/g) ?? [])
    .map((field) => field.replace(/\\(.)/g, "$1"));
}

async function linuxWifi(): Promise<Wifi> {
  const devices = await run("nmcli", ["-t", "-f", "DEVICE,TYPE,STATE", "device"]);
  const rows = devices.split("\n").map(nmFields).filter((row) => row[1] === "wifi");
  const iface = (rows.find((row) => row[2] === "connected") ?? rows[0])?.[0];
  if (!iface) throw new ConfigError("NetworkManager has no Wi-Fi adapter.");
  const profile = `WiZ setup ${process.pid}`;
  let attempted = false;
  return {
    addressFor: (host) => addressFor(host, iface),
    async current() {
      const active = await run("nmcli", ["-t", "-f", "ACTIVE,SSID", "device", "wifi", "list",
        "ifname", iface, "--rescan", "no"], true);
      const saved = await run("nmcli", ["-g", "GENERAL.CONNECTION", "device", "show", iface], true);
      const ssid = active.split("\n").map(nmFields).find((row) => row[0] === "yes")?.[1];
      return ssid && saved.trim() ? { ssid, profile: saved.trim() } : undefined;
    },
    async join(ssid) {
      attempted = true;
      await run("nmcli", ["--wait", "5", "device", "wifi", "connect", ssid, "ifname", iface, "name", profile], true);
    },
    async restore(original) {
      await run("nmcli", ["--wait", "6", "connection", "up", "id", original.profile, "ifname", iface], true);
    },
    async dispose() {
      if (attempted) await run("nmcli", ["connection", "delete", "id", profile], true);
    },
  };
}

async function windowsWifi(): Promise<Wifi> {
  const wlan = (args: string[], optional = false) => run("netsh.exe", ["wlan", ...args], optional);
  const initial = await wlan(["show", "interfaces"]);
  const iface = initial.match(/^\s*Name\s*:\s*(.+)$/m)?.[1]?.trim();
  if (!iface) throw new ConfigError("No Windows Wi-Fi adapter could be selected.");
  const profile = `WiZ setup ${process.pid}`;
  let folder: string | undefined;
  return {
    addressFor: (host) => addressFor(host, iface),
    async current() {
      const state = await wlan(["show", "interfaces"], true);
      const ssid = state.match(/^\s*SSID\s*:\s*(.+)$/m)?.[1]?.trimEnd();
      const name = state.match(/^\s*Profile\s*:\s*(.+)$/m)?.[1]?.trimEnd();
      return ssid && name ? { ssid, profile: name } : undefined;
    },
    async join(ssid) {
      if (!folder) {
        folder = await mkdtemp(join(tmpdir(), "kasa-wifi-"));
        const file = join(folder, "setup.xml");
        const hex = Buffer.from(ssid).toString("hex");
        await writeFile(file, `<?xml version="1.0"?><WLANProfile xmlns="http://www.microsoft.com/networking/WLAN/profile/v1"><name>${profile}</name><SSIDConfig><SSID><hex>${hex}</hex></SSID></SSIDConfig><connectionType>ESS</connectionType><connectionMode>manual</connectionMode><MSM><security><authEncryption><authentication>open</authentication><encryption>none</encryption><useOneX>false</useOneX></authEncryption></security></MSM></WLANProfile>`);
        await wlan(["add", "profile", `filename=${file}`, `interface=${iface}`, "user=current"]);
      }
      await wlan(["connect", `name=${profile}`, `ssid=${ssid}`, `interface=${iface}`], true);
    },
    async restore(original) {
      await wlan(["connect", `name=${original.profile}`, `interface=${iface}`], true);
    },
    async dispose() {
      if (!folder) return;
      try {
        await wlan(["delete", "profile", `name=${profile}`, `interface=${iface}`], true);
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    },
  };
}

async function openWifi(): Promise<Wifi> {
  if (process.platform === "darwin") return macWifi();
  if (process.platform === "linux") return linuxWifi();
  if (process.platform === "win32") return windowsWifi();
  throw new ConfigError("Automatic Wi-Fi setup is unavailable on this platform.");
}

/** Read the OS neighbor table for one known bulb; this does not scan the subnet. */
export async function knownNeighbor(mac: string): Promise<string | null> {
  const [file, args] = process.platform === "win32" ? ["arp.exe", ["-a"]] as const
    : process.platform === "linux" ? ["ip", ["-4", "neigh", "show"]] as const
      : ["/usr/sbin/arp", ["-an"]] as const;
  try {
    const output = await run(file, [...args], true);
    for (const line of output.split("\n")) {
      const raw = line.match(/\b[0-9a-f]{1,2}(?:[:-][0-9a-f]{1,2}){5}\b/i)?.[0];
      const candidate = raw?.split(/[:-]/).map((pair) => pair.padStart(2, "0")).join(":").toLowerCase();
      if (candidate === mac) return line.match(/\b\d{1,3}(?:\.\d{1,3}){3}\b/)?.[0] ?? null;
    }
  } catch {
    // The normal discovery and last known address are still available.
  }
  return null;
}

export function addressFor(host: string, iface?: string): string | undefined {
  const links = networkInterfaces();
  const entries = iface ? links[iface] ?? [] : Object.values(links).flat();
  const target = host.split(".").map(Number);
  return entries.find((entry) => {
    if (!entry || entry.internal || entry.family !== "IPv4" || entry.address === host) return false;
    const address = entry.address.split(".").map(Number);
    return entry.netmask.split(".").every((value, index) =>
      (address[index]! & Number(value)) === (target[index]! & Number(value)));
  })?.address;
}

/** Use a bulb's setup connection, then restore the original Wi-Fi in all cases. */
export async function withSetupWifi<T>(
  hotspot: string,
  host: string,
  seconds: number,
  operation: (source: string, signal: AbortSignal, link?: SetupLink) => Promise<T>,
  dependencies: { open(): Promise<Wifi>; wait(ms: number): Promise<unknown>; now?(): number } = {
    open: openWifi, wait: delay,
  },
  progress?: (message: string) => void,
): Promise<T | null> {
  const wifi = await dependencies.open();
  const original = await wifi.current();
  const controller = new AbortController();
  const matches = (name?: string) => name?.toLowerCase() === hotspot.toLowerCase();
  const interrupt = () => controller.abort();
  const now = dependencies.now ?? Date.now;
  if (!original || matches(original.ssid)) {
    await wifi.dispose();
    throw new ConfigError("Start from your usual Wi-Fi so the CLI can restore it after bulb setup.");
  }
  process.on("SIGINT", interrupt);
  try {
    progress?.("Listening for the selected bulb’s setup Wi-Fi.");
    const end = now() + seconds * 1000;
    let attempt = 0;
    let sawNetwork = false;
    let joined = false;
    let scanned = false;
    let scanError: ConfigError | undefined;
    let identityError: SetupIdentityUnavailable | undefined;
    do {
      if (controller.signal.aborted) throw new InterruptedError();
      const current = await wifi.current();
      if (!matches(current?.ssid)) {
        const fallback = attempt % 2 ? hotspot.slice(0, -4) + hotspot.slice(-4).toUpperCase() : hotspot;
        let name: string | undefined = fallback;
        if (wifi.findSetupNetwork) {
          try {
            name = await wifi.findSetupNetwork(hotspot);
            scanned = true;
          } catch (error) {
            if (!(error instanceof ConfigError)) throw error;
            scanError = error;
            name = undefined;
          }
        }
        if (!name) {
          if (now() < end) await dependencies.wait(750);
          continue;
        }
        if (controller.signal.aborted) throw new InterruptedError();
        if (wifi.findSetupNetwork && !sawNetwork) {
          progress?.("Found the bulb’s setup Wi-Fi. Joining it now.");
          sawNetwork = true;
        }
        await wifi.join(name);
      }
      // A Wi-Fi name can appear before macOS assigns an IPv4 address. Keep
      // waiting on that association, even when it started near the deadline.
      for (let tick = 0; tick <= (wifi.findSetupNetwork ? 27 : 5); tick++) {
        if (controller.signal.aborted) throw new InterruptedError();
        const current = await wifi.current();
        if (matches(current?.ssid)) {
          if (!joined) progress?.("Joined the bulb’s setup Wi-Fi. Waiting for an address.");
          joined = true;
          const source = wifi.addressFor(host);
          if (source) {
            const gateway = await wifi.setupGateway?.();
            // Ignore the home router from a stale lease. The peer must be reachable
            // from the same setup address as the app's known endpoint.
            const setupPrefix = host.slice(0, host.lastIndexOf(".") + 1);
            const peers = gateway && gateway !== host && isIPv4(gateway)
              && gateway.startsWith(setupPrefix) && !/\.(0|255)$/.test(gateway)
              && wifi.addressFor(gateway) === source ? [host, gateway] : [host];
            try {
              return await operation(source, controller.signal, {
                peers,
                isCurrent: async (peer) => matches((await wifi.current())?.ssid) && wifi.addressFor(peer) === source,
              });
            } catch (error) {
              if (!(error instanceof SetupIdentityUnavailable)) throw error;
              identityError = error;
              progress?.("The bulb’s identity check did not finish. Listening for its setup Wi-Fi again.");
              break;
            }
          }
        } else if (tick >= (wifi.findSetupNetwork ? 10 : 1) && current?.ssid === original.ssid) break;
        await dependencies.wait(wifi.findSetupNetwork && tick < 8 ? 250 : 1000);
      }
      attempt++;
      if (now() < end) await dependencies.wait(750);
    } while (now() < end);
    if (identityError) throw identityError;
    if (joined) throw new ConfigError("The computer joined the bulb’s setup Wi-Fi but did not get an address on it.");
    if (sawNetwork) throw new ConfigError("The computer saw the bulb’s setup Wi-Fi but could not join it.");
    if (!scanned && scanError) throw scanError;
    return null;
  } finally {
    try {
      let restored = false;
      for (let attempt = 0; attempt < 3 && !restored; attempt++) {
        if ((await wifi.current())?.ssid !== original.ssid) await wifi.restore(original);
        for (let second = 0; second <= (wifi.lanReady ? 20 : 1); second++) {
          if ((await wifi.current())?.ssid === original.ssid && (wifi.lanReady?.(host) ?? true)) {
            restored = true;
            break;
          }
          await dependencies.wait(1000);
        }
      }
      if (!restored) throw new ConfigError("The computer could not return to its original Wi-Fi network.",
        "Reconnect your computer to its usual Wi-Fi network and check the bulb.");
    } finally {
      process.off("SIGINT", interrupt);
      await wifi.dispose();
    }
  }
}
