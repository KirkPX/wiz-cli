import { getWifiPassword } from "../../auth.js";
import { cloudInventory, type CloudLight } from "../../client-cloud.js";
import { localAddress, normalizeMac, WiZLocalClient, type Pilot, type SystemConfig } from "../../client-local.js";
import { setupBulb, validPairingRegion } from "../../client-pairing.js";
import { type ResolvedConfig } from "../../config.js";
import { ApiError, ConfigError, InterruptedError, safeErrorMessage, UsageError } from "../../errors.js";
import { type Settings } from "../../settings.js";
import { createClient } from "../client-helpers.js";
import { assertWritable, confirmDestructive, type GuardOptions } from "../guardrails.js";
import { type Reporter } from "../output.js";

export type DoctorCheck = { name: string; ok: boolean; value: string; fix?: string[] };
export type DoctorOptions = GuardOptions & {
  install?: boolean; repair?: boolean; wait?: number; device?: string; address?: string; ssid?: string;
  homeId?: number; region?: string; account?: string; baseUrl?: string;
};
export type Device = {
  id: string;
  name: string;
  model: string | null;
  mac: string;
  address: string | null;
  local: "ok" | "no-answer" | "unknown";
  cloud: CloudLight["cloud"];
  lastSeen: string | null;
  network: string | null;
  power?: "on" | "off";
};
type InventoryDevice = Device & {
  desiredNetwork: string | null; homeId: number | null; region: string | null; cloudId?: string | number;
};
type Repair = {
  attempted: boolean;
  result: "fixed" | "failed" | "skipped" | "waiting";
  detail: string;
};
type Finding = {
  id: string;
  target: string;
  status: "ok" | "warn" | "fail";
  summary: string;
  cause?: string;
  fix: { by: "cli" | "person" | "none"; action: string; step?: string; risk: "low" | "high" };
  repair: Repair;
};
type Probe = {
  devices: InventoryDevice[];
  checks: DoctorCheck[];
  findings: Finding[];
};
export type InventorySources = {
  local: Pick<WiZLocalClient, "discover" | "getSystemConfig" | "getPilot">;
  cloud(): Promise<{ lights: CloudLight[]; incomplete: boolean }>;
};
type Dependencies = InventorySources & {
  setup: typeof setupBulb;
  password: typeof getWifiPassword;
};

const buttonStep = (name: string) => `Turn power to ${name} off and on five times, ending with power on. Wait for two purple or white pulses.`;
const none = { by: "none", action: "", risk: "low" } as const;
const skipped = (detail = ""): Repair => ({ attempted: false, result: "skipped", detail });
const deviceWithoutMeta = (mac: string): InventoryDevice => ({
  id: mac, mac, name: mac, model: null, address: null, local: "unknown", cloud: "unknown", lastSeen: null,
  network: null, desiredNetwork: null, homeId: null, region: null,
});

function makeFinding(
  kind: string,
  target: string,
  status: Finding["status"],
  summary: string,
  fix: Finding["fix"] = none,
  cause?: string,
): Finding {
  return { id: `wiz.${kind}`, target, status, summary, ...(cause ? { cause } : {}), fix, repair: skipped() };
}

function analyze(devices: InventoryDevice[]): Finding[] {
  return devices.flatMap((device) => {
    const findings: Finding[] = [];
    const wrongNetwork = device.desiredNetwork && device.network && device.desiredNetwork !== device.network;
    if (wrongNetwork || (device.local === "no-answer" && device.cloud !== "online")) {
      const canPlan = !!device.desiredNetwork;
      findings.push(makeFinding(wrongNetwork ? "network-mismatch" : "device-offline", device.mac, "fail",
        wrongNetwork ? `${device.name} reports a different Wi-Fi network.`
          : `${device.name} did not answer on the local network.`,
        canPlan ? { by: "person", action: "wiz.setup", step: buttonStep(device.name), risk: "low" } : none,
        wrongNetwork ? `The bulb reports ${device.network}; the intended network is ${device.desiredNetwork}.`
          : device.cloud === "offline" ? "The WiZ cloud also shows the bulb offline."
            : "The WiZ cloud could not confirm the bulb’s state."));
    } else if (device.local !== "ok") {
      findings.push(makeFinding("local-unreachable", device.mac, "warn", `${device.name} did not answer locally.`,
        none, device.cloud === "online" ? "The WiZ cloud still shows the bulb online." : undefined));
    }
    if (device.cloud === "offline" && device.local === "ok") {
      findings.push(makeFinding("cloud-offline", device.mac, "fail", `${device.name} answers locally but appears offline in WiZ cloud.`));
    } else if (device.cloud === "unknown" && device.local === "ok") {
      findings.push(makeFinding("cloud-unknown", device.mac, "warn", `WiZ cloud did not report the state of ${device.name}.`));
    }
    if (!findings.length) findings.push(makeFinding("device-online", device.mac, "ok", `${device.name} answers locally and in WiZ cloud.`));
    return findings;
  });
}

export async function probe(
  opts: DoctorOptions, settings: Settings, cfg: ResolvedConfig, deps: InventorySources, includeMissingMac = true,
): Promise<Probe> {
  const [discovery, cloud] = await Promise.allSettled([
    deps.local.discover(),
    cfg.apiKey ? deps.cloud() : Promise.resolve(null),
  ]);
  const discovered = discovery.status === "fulfilled" ? discovery.value : [];
  const remote = cloud.status === "fulfilled" ? cloud.value : null;
  const devices = new Map<string, InventoryDevice>();
  const identities = new Map<string, string>();
  const put = (mac: string, patch: Partial<InventoryDevice>) =>
    devices.set(mac, { ...(devices.get(mac) ?? deviceWithoutMeta(mac)), ...patch });

  for (const item of remote?.lights ?? []) put(item.mac, {
    name: item.name ?? item.mac, address: item.address, model: item.model,
    cloud: item.cloud, lastSeen: item.lastSeen, homeId: item.homeId, region: item.region,
    cloudId: item.id, ...(item.power ? { power: item.power } : {}),
  });
  for (const [key, configured] of Object.entries(settings.devices ?? {})) {
    const mac = normalizeMac(configured.mac);
    if (!mac) continue;
    const known = devices.get(mac);
    identities.set(key.toLowerCase(), mac);
    put(mac, {
      ...(configured.name ? { name: configured.name } : {}),
      ...(configured.model ? { model: configured.model } : {}),
      ...(configured.address ? { address: configured.address } : {}),
      ...(configured.network ? { desiredNetwork: configured.network } : {}),
      ...(configured.homeId && configured.homeId !== known?.homeId ? { homeId: configured.homeId, region: null } : {}),
    });
  }
  for (const item of discovered) {
    const known = devices.get(item.mac);
    put(item.mac, {
      address: item.address, model: item.model ?? known?.model ?? null,
      homeId: item.homeId || known?.homeId || null, network: item.network, local: "ok",
      ...(item.homeId && item.homeId !== known?.homeId ? { region: null } : {}),
    });
  }

  const selection = opts.device?.trim().toLowerCase();
  const explicitMac = normalizeMac(selection);
  if (includeMissingMac && explicitMac && !devices.has(explicitMac)) put(explicitMac, {});
  if (selection && localAddress(selection) && ![...devices.values()].some((d) => d.address === selection)) {
    const item = await deps.local.getSystemConfig(selection).catch(() => null);
    if (item) put(item.mac, {
      address: item.address, model: item.model, homeId: item.homeId, network: item.network, local: "ok",
    });
    else {
      const pilot = await deps.local.getPilot(selection).catch(() => null);
      if (pilot?.mac) put(pilot.mac, { address: selection, local: "ok" });
    }
  }
  let selected = [...devices.values()].filter((d) => !selection || d.mac === explicitMac ||
    d.mac === identities.get(selection) || d.name.toLowerCase() === selection || d.address === selection);
  const checks: DoctorCheck[] = [];
  const findings: Finding[] = [];
  if (opts.address || opts.ssid || opts.homeId || opts.region) {
    if (selected.length === 1) {
      selected = [{
        ...selected[0]!,
        ...(opts.address ? { address: opts.address } : {}),
        ...(opts.ssid ? { desiredNetwork: opts.ssid } : {}),
        ...(opts.homeId && opts.homeId !== selected[0]!.homeId ? { homeId: opts.homeId, region: null } : {}),
        ...(opts.region ? { region: opts.region } : {}),
      }];
    } else if (selected.length > 1) {
      selected = [];
      findings.push(makeFinding("device-ambiguous", "install", "fail", "More than one device matched. Pass the exact MAC address."));
    }
  }
  if (selection && selected.length === 0 && !findings.length) {
    findings.push(makeFinding("device-not-found", "install", "fail", "No WiZ bulb matched the selected device. Try its full MAC address."));
  }

  // A named address can be old or have a new owner. Only match replies by the full MAC.
  selected = await Promise.all(selected.map(async (device): Promise<InventoryDevice> => {
    const exactDiscovery = discovered.find((entry) => entry.mac === device.mac);
    if (exactDiscovery) return { ...device, local: "ok", address: exactDiscovery.address };
    if (!device.address) return { ...device, local: discovery.status === "fulfilled" ? "no-answer" : "unknown" };
    const info = await deps.local.getSystemConfig(device.address).catch(() => null);
    if (info?.mac === device.mac) {
      const homeId = opts.homeId ?? (info.homeId || device.homeId);
      return {
        ...device, local: "ok", model: info.model ?? device.model, network: info.network, homeId,
        region: opts.region ?? (homeId === device.homeId ? device.region : null),
      };
    }
    // Models that refuse getSystemConfig may still return a MAC in getPilot.
    const pilot: Pilot | null = info ? null : await deps.local.getPilot(device.address).catch(() => null);
    return { ...device, local: pilot?.mac === device.mac ? "ok" : "no-answer" };
  }));
  selected.sort((a, b) => a.mac.localeCompare(b.mac));
  checks.push({ name: "Local WiZ discovery", ok: discovery.status === "fulfilled",
    value: discovery.status === "fulfilled" ? `${discovered.length} replied to broadcast` : "no usable discovery connection" });
  if (discovery.status === "rejected") {
    findings.push(makeFinding("local-discovery", "install", "warn", "The local broadcast check could not run."));
  }
  const signIn = !cfg.apiKey ? "Sign in with `wiz login` to check WiZ cloud."
    : cloud.status === "rejected" && cloud.reason instanceof ApiError && cloud.reason.status === 401
      ? "WiZ rejected the sign-in. Run `wiz login --force`."
      : "WiZ cloud device status could not be read.";
  checks.push({ name: "WiZ cloud", ok: remote !== null && !remote.incomplete,
    value: remote ? (remote.incomplete ? "some home data is unavailable" : "answered") : signIn });
  if (!remote || remote.incomplete) findings.push(makeFinding("cloud-service", "install", "fail",
    remote ? "WiZ cloud answered, but some home data was unavailable." : signIn,
    !cfg.apiKey ? { by: "person", action: "wiz.login", step: "Run wiz login to sign in to WiZ Connected.", risk: "low" } : none));
  return { devices: selected, checks, findings: [...findings, ...analyze(selected)] };
}

export function publicDevice({
  desiredNetwork: _network, homeId: _home, region: _region, cloudId: _cloudId, ...device
}: InventoryDevice): Device {
  return device;
}

function validate(opts: DoctorOptions): void {
  if ((opts.wait !== undefined || opts.dryRun || opts.yes) && !opts.repair) {
    throw new UsageError("Use --repair with --wait, --dry-run or --yes.");
  }
  if (opts.address && !localAddress(opts.address)) throw new UsageError("Use a private IPv4 address with --address.");
  if (opts.region && !validPairingRegion(opts.region)) throw new UsageError("Enter a valid WiZ home region.");
  if ((opts.address || opts.ssid || opts.homeId || opts.region) && !opts.device) {
    throw new UsageError("Use --device with --address, --ssid, --home-id or --region.");
  }
  if (opts.wait !== undefined && (opts.wait < 1 || opts.wait > 3600)) {
    throw new UsageError("Use a wait from 1 to 3600 seconds.");
  }
}

export async function reportDevices(
  opts: DoctorOptions, settings: Settings, config: ResolvedConfig, r: Reporter,
  deps: Dependencies = {
    local: new WiZLocalClient({ timeoutMs: settings.timeoutMs }),
    cloud: () => cloudInventory(createClient({ ...opts, interactiveSignIn: false })),
    setup: setupBulb, password: getWifiPassword,
  },
): Promise<{ checks: DoctorCheck[]; findings: Finding[]; devices: Device[] }> {
  validate(opts);
  let current = await probe(opts, settings, config, deps);
  const changed = new Map<string, Finding>();
  const repairedSettings: Settings = structuredClone(settings);
  for (const finding of current.findings) {
    if (finding.fix.action !== "wiz.setup" || finding.fix.risk === "high" || !opts.repair) continue;
    const device = current.devices.find((device) => device.mac === finding.target)!;
    try {
      assertWritable(opts);
    } catch (error) {
      finding.repair = skipped(safeErrorMessage((error as Error).message));
      continue;
    }
    if (opts.dryRun) {
      finding.repair = skipped("Dry run. Would set up this bulb when its hotspot becomes available.");
      continue;
    }
    if (!device.homeId) {
      finding.repair = skipped("The WiZ home ID is missing. Sign in to WiZ or supply --home-id.");
      continue;
    }
    if (!device.region || !validPairingRegion(device.region)) {
      finding.repair = skipped("The WiZ home region is missing or invalid. Sign in to WiZ or supply --region.");
      continue;
    }
    const password = deps.password(device.desiredNetwork!);
    if (!password) {
      finding.repair = skipped("Save the destination Wi-Fi password with wiz wifi-password before setup.");
      continue;
    }
    const confirmation = await confirmDestructive(`Set up ${device.name} on ${device.desiredNetwork}?`, opts);
    if (!confirmation.confirmed) {
      finding.repair = skipped(confirmation.reason === "needs-yes" ? "Pass --yes to confirm setup without a prompt." : "Setup declined.");
      continue;
    }
    if (opts.wait) r.warn(finding.fix.step!);
    try {
      const result = await deps.setup({
        ...(opts.wait ? { progress: (message: string) => r.warn(message) } : {}),
        mac: device.mac, ssid: device.desiredNetwork!, homeId: device.homeId, region: device.region, password,
        wait: opts.wait ?? 0, knownAddress: device.address,
      });
      if (result.result === "waiting") {
        finding.repair = { attempted: false, result: "waiting", detail: "The computer could not connect to the bulb’s setup network." };
      } else {
        finding.repair = { attempted: true, result: "fixed", detail: "The bulb accepted setup and answered locally." };
        finding.fix.by = "cli";
        delete finding.fix.step;
        finding.status = "ok";
        finding.summary = `${device.name} answers after setup.`;
        repairedSettings.devices = { ...repairedSettings.devices, [device.mac]: {
          mac: device.mac, address: result.address, name: device.name, network: device.desiredNetwork!,
        } };
        if (opts.device && opts.address) opts = { ...opts, address: result.address };
      }
    } catch (error) {
      if (error instanceof InterruptedError) throw error;
      finding.repair = { attempted: true, result: "failed", detail: error instanceof ConfigError
        ? safeErrorMessage(error.message) : "The bulb did not complete setup. Read its state before retrying." };
    }
    if (finding.repair.attempted) changed.set(`${finding.id}:${finding.target}`, finding);
  }
  if (changed.size) {
    current = await probe(opts, repairedSettings, config, deps);
    for (const old of changed.values()) {
      const idx = current.findings.findIndex((entry) => entry.id === old.id && entry.target === old.target);
      if (idx >= 0) {
        const repair: Repair = old.repair.result === "fixed"
          ? { attempted: true, result: "failed", detail: "The bulb answered during setup but did not pass the re-check." }
          : old.repair;
        current.findings[idx] = { ...current.findings[idx]!, repair };
      } else if (old.repair.result === "failed") {
        current.findings.push({ ...old, status: "warn",
          summary: "The original connection problem cleared, but Wi-Fi setup could not be confirmed." });
      } else current.findings.push(old);
    }
  }
  return {
    checks: current.checks, findings: current.findings,
    devices: current.devices.map(publicDevice),
  };
}
