#!/usr/bin/env node
import { Command, Option } from "commander";
import { parseCount, parseId, parsePercent } from "./cli/parse.js";

function cloudOptions(command: Command): Command {
  return command
    .option("--account <name>", "Named WiZ cloud account")
    .option("--base-url <url>", "WiZ cloud base URL");
}

function writeOptions(command: Command): Command {
  return command
    .option("--dry-run", "Show the change without sending it")
    .option("--yes", "Confirm the change without a prompt");
}

function bodyOptions(command: Command): Command {
  return command
    .option("--data <json>", "JSON fields, @file, or - for standard input")
    .option("--data-file <path>", "Read JSON fields from a file");
}

// Load a local .env if one sits in the working directory, so the OAuth app
// credentials and other WIZ_* settings can live there for development and
// automation. Node reads it; no dependency is added. A missing file is normal.
try {
  process.loadEnvFile();
} catch {
  // No .env here, or it could not be read: fall back to the real environment.
}

// Exit cleanly when the reader closes the pipe early (`wiz doctor | head -1`).
// Without this, the next write raises an uncaught EPIPE, and the CLI dies with a
// stack trace and a non-zero exit. Any other stream error still propagates.
for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EPIPE") process.exit(0);
    throw err;
  });
}

const program = new Command();

// Commander's own errors (a missing option, an unknown command) follow the output
// contract too: one JSON object on stderr when the output is JSON. This is set
// before any subcommand is added, because each subcommand copies it when created.
program.configureOutput({
  outputError: (text, write) => {
    const json = process.argv.includes("--json") || !process.stdout.isTTY;
    if (!json) return write(text);
    const message = text.replace(/^error: /, "").trim();
    write(JSON.stringify({ error: true, message, hint: "Run the command with --help to see its options." }) + "\n");
  },
});

// --json is declared once, here on the root. Commander still accepts it after a
// subcommand (`wiz whoami --json`), and each action merges
// `program.opts()` so the value reaches the handler. Declaring it again on a
// subcommand would bind each copy to its own command, and the handler would read
// whichever object is empty.
program
  .name("wiz")
  .description("Check, control, and set up WiZ bulbs")
  .version("0.1.0")
  .option("--json", "emit machine-readable JSON")
  .option("--read-only", "refuse any command that would change remote data")
  .option("--verbose", "emit diagnostic details");

// Running `wiz` bare should do the obvious thing: sign you in if you
// never have, and otherwise show what you can do.
program.action(async () => {
  const { isConfigured, loginCommand } = await import("./cli/commands/login.js");
  if (isConfigured()) {
    program.help();
    return;
  }
  const { reporter } = await import("./cli/output.js");
  reporter(program.opts()).note("Welcome to wiz. Let's connect your account.\n");
  await loginCommand(program.opts());
});

program
  .command("login")
  .description("Sign in to WiZ Connected")
  .option("--google", "Sign in with Google using registered OAuth clients")
  .option("--paste", "Enter the credential in the terminal instead of a browser")
  .option("--force", "Sign in again, even if already signed in")
  .option("--account <name>", "Named account (default: default)")
  .action(async (opts) => {
    const { loginCommand } = await import("./cli/commands/login.js");
    await loginCommand({ ...program.opts(), ...opts });
  });

program
  .command("logout")
  .description("Sign out and clear the stored credential")
  .option("--account <name>", "Named account (default: default)")
  .action(async (opts) => {
    const { logoutCommand } = await import("./cli/commands/login.js");
    await logoutCommand({ ...program.opts(), ...opts });
  });

program
  .command("doctor")
  .description("Check the install, cloud, and bulbs (destructive with --repair)")
  .option("--install", "Check the install only")
  .option("--repair", "Set up bulbs that have lost their Wi-Fi connection")
  .option("--wait <seconds>", "Wait for the selected bulb’s setup hotspot", parseId)
  .option("--dry-run", "Show repairs without changing a bulb or joining its setup network")
  .option("--yes", "Confirm setup without a prompt")
  .option("--device <id>", "Limit to one bulb by name, MAC, or address")
  .option("--address <address>", "Last known IPv4 address for the selected device")
  .option("--ssid <network>", "Destination Wi-Fi network for the selected device")
  .option("--home-id <id>", "WiZ home ID for the selected device", parseId)
  .option("--region <region>", "WiZ home region for Wi-Fi setup")
  .option("--account <name>", "Named WiZ cloud account (default: default)")
  .option("--base-url <url>", "WiZ cloud base URL")
  .action(async (opts) => {
    const { doctorCommand } = await import("./cli/commands/doctor.js");
    process.exitCode = await doctorCommand({ ...program.opts(), ...opts });
  });

const configCmd = program
  .command("config")
  .description("Inspect and change the settings file");

configCmd
  .command("path")
  .description("Print where the settings file lives")
  .action(async (opts) => {
    const { configPath } = await import("./cli/commands/config.js");
    await configPath({ ...program.opts(), ...opts });
  });

configCmd
  .command("show")
  .description("Validate the settings file and print it")
  .action(async (opts) => {
    const { configShow } = await import("./cli/commands/config.js");
    await configShow({ ...program.opts(), ...opts });
  });

configCmd
  .command("set <name> <value>")
  .description("Set one setting, for example `config set readOnly true`")
  .action(async (name: string, value: string, opts) => {
    const { configSet } = await import("./cli/commands/config.js");
    await configSet(name, value, { ...program.opts(), ...opts });
  });

configCmd
  .command("unset <name>")
  .description("Remove one setting")
  .action(async (name: string, opts) => {
    const { configUnset } = await import("./cli/commands/config.js");
    await configUnset(name, { ...program.opts(), ...opts });
  });

program
  .command("auth")
  .description("Manage the stored API key from a script")
  .option("--status", "Show current auth status (default)")
  .option("--login", "Store an API key")
  .option("--logout", "Clear the stored API key")
  .option("--api-key <key>", "API key to store")
  .option("--account <name>", "Named account (default: default)")
  .action(async (opts) => {
    const { authCommand } = await import("./cli/commands/auth.js");
    await authCommand({ ...program.opts(), ...opts });
  });

program
  .command("whoami")
  .description("Check your WiZ Connected account")
  .option("--account <name>", "Named account (default: default)")
  .option("--base-url <url>", "API base URL")
  .action(async (opts) => {
    const { whoamiCommand } = await import("./cli/commands/whoami.js");
    await whoamiCommand({ ...program.opts(), ...opts });
  });

program
  .command("devices")
  .description("List known WiZ bulbs")
  .option("--account <name>", "Named WiZ cloud account")
  .option("--base-url <url>", "WiZ cloud base URL")
  .action(async (opts) => {
    const { devicesCommand } = await import("./cli/commands/devices.js");
    await devicesCommand({ ...program.opts(), ...opts });
  });

program
  .command("status <device>")
  .description("Read a bulb by name, MAC, or address")
  .option("--account <name>", "Named WiZ cloud account")
  .option("--base-url <url>", "WiZ cloud base URL")
  .action(async (device: string, opts) => {
    const { statusCommand } = await import("./cli/commands/devices.js");
    await statusCommand(device, { ...program.opts(), ...opts });
  });

for (const state of ["on", "off"] as const) {
  program.command(`${state} <device>`)
    .description(`Turn a bulb ${state} by name, MAC, or address`)
    .option("--account <name>", "Named WiZ cloud account")
    .option("--base-url <url>", "WiZ cloud base URL")
    .option("--dry-run", "Show the change without sending it")
    .option("--yes", "Confirm the change without a prompt")
    .action(async (device: string, opts) => {
      const { powerCommand } = await import("./cli/commands/devices.js");
      await powerCommand(device, state, { ...program.opts(), ...opts });
    });
}

program
  .command("discover")
  .description("Find WiZ bulbs with an IPv4 broadcast")
  .action(async () => {
    const { discoverCommand } = await import("./cli/commands/local.js");
    await discoverCommand(program.opts());
  });

const bulb = program.command("bulb").description("Register, rename, or remove a bulb in WiZ cloud");

writeOptions(cloudOptions(bulb.command("register <mac>").description("Register a bulb in a WiZ room")))
  .requiredOption("--home-id <id>", "WiZ home ID", parseId)
  .requiredOption("--room-id <id>", "WiZ room ID", parseId)
  .requiredOption("--address <address>", "The bulb’s private IPv4 address")
  .requiredOption("--name <name>", "The bulb’s name")
  .action(async (mac: string, opts) => {
    const { registerBulb } = await import("./cli/commands/bulb.js");
    await registerBulb(mac, { ...program.opts(), ...opts });
  });

cloudOptions(bulb.command("list").description("List cloud bulb IDs and MAC addresses"))
  .action(async (opts) => {
    const { listBulbs } = await import("./cli/commands/bulb.js");
    await listBulbs({ ...program.opts(), ...opts });
  });

writeOptions(cloudOptions(bulb.command("rename").description("Rename a bulb in WiZ cloud")))
  .argument("<id>", "WiZ bulb ID", parseId)
  .argument("<name>", "New bulb name")
  .requiredOption("--mac <mac>", "The bulb’s MAC address")
  .action(async (id: number, name: string, opts) => {
    const { updateBulb } = await import("./cli/commands/bulb.js");
    await updateBulb({ id, mac: opts.mac }, { name }, { ...program.opts(), ...opts });
  });

writeOptions(cloudOptions(bulb.command("remove").description("Remove a bulb from its WiZ home")))
  .argument("<id>", "WiZ bulb ID", parseId)
  .requiredOption("--mac <mac>", "The bulb’s MAC address")
  .action(async (id: number, opts) => {
    const { removeBulb } = await import("./cli/commands/bulb.js");
    await removeBulb({ id, mac: opts.mac }, { ...program.opts(), ...opts });
  });

writeOptions(cloudOptions(bulb.command("move").description("Move a WiZ bulb to a room or group")))
  .argument("<id>", "WiZ bulb ID", parseId)
  .requiredOption("--mac <mac>", "The bulb’s MAC address")
  .option("--room-id <id>", "Destination room ID", parseId)
  .option("--group-id <id>", "Destination group ID", parseId)
  .option("--ungroup", "Remove the bulb from its group")
  .action(async (id: number, opts) => {
    const { moveBulb } = await import("./cli/commands/bulb.js");
    await moveBulb(id, { ...program.opts(), ...opts });
  });

for (const kind of ["home", "room", "group", "scene", "quick-action", "schedule", "schedule-group", "rhythm"] as const) {
  const resource = program.command(kind).description(`List and manage WiZ ${kind}s`);
  const list = cloudOptions(resource.command("list").description(`List WiZ ${kind}s`));
  if (kind !== "home") list.argument("<home-id>", "WiZ home ID", parseId);
  list.action(async (...args: unknown[]) => {
    const [homeId, opts] = kind === "home" ? [undefined, args[0]] : args;
    const { listResources } = await import("./cli/commands/cloud.js");
    await listResources(kind, homeId as number | undefined, { ...program.opts(), ...(opts as object) });
  });
  if (kind !== "schedule") {
    bodyOptions(writeOptions(cloudOptions(resource.command("create").description(`Create a WiZ ${kind}`))))
      .action(async (opts) => {
        const { changeResource } = await import("./cli/commands/cloud.js");
        await changeResource(kind, "create", undefined, { ...program.opts(), ...opts });
      });
  }
  bodyOptions(writeOptions(cloudOptions(resource.command("update").description(`Update a WiZ ${kind}`))))
    .argument("<id>", `WiZ ${kind} ID`, parseId)
    .action(async (id: number, opts) => {
      const { changeResource } = await import("./cli/commands/cloud.js");
      await changeResource(kind, "update", id, { ...program.opts(), ...opts });
    });
  if (kind !== "schedule-group") {
    writeOptions(cloudOptions(resource.command("delete").description(`Delete a WiZ ${kind}`)))
      .argument("<id>", `WiZ ${kind} ID`, parseId)
      .action(async (id: number, opts) => {
        const { changeResource } = await import("./cli/commands/cloud.js");
        await changeResource(kind, "delete", id, { ...program.opts(), ...opts });
      });
  }
  if (kind === "scene") {
    writeOptions(cloudOptions(resource.command("apply <scene>").description("Apply a saved scene by name or ID")))
      .option("--home-id <id>", "WiZ home ID for a named scene", parseId)
      .action(async (name: string, opts) => {
        const { applyScene } = await import("./cli/commands/cloud.js");
        await applyScene(name, { ...program.opts(), ...opts });
      });
  }
}

writeOptions(program.command("smart-pair <mac>").description("Connect a bulb to Wi-Fi with the WiZ Smart Pairing broadcast"))
  .requiredOption("--ssid <name>", "Destination Wi-Fi name")
  .requiredOption("--bssid <mac>", "MAC address of the 2.4 GHz access point")
  .requiredOption("--source <address>", "This computer’s IPv4 address on that network")
  .option("--wait <seconds>", "Wait for the selected bulb (default: 60 seconds)", parseId)
  .action(async (mac: string, opts) => {
    const { smartPairCommand } = await import("./cli/commands/smart-pair.js");
    await smartPairCommand(mac, { ...program.opts(), ...opts });
  });

const calibration = program.command("camera-calibration").description("Use the WiZ Sync Box camera calibration service");
for (const action of ["capture", "key-exchange"] as const) {
  const cmd = writeOptions(calibration.command(action + " <address>").description(
    action === "capture" ? "Save an encrypted calibration frame" : "Send an X25519 public key to the calibration camera",
  )).requiredOption("--port <number>", "Camera’s calibration port", parseId)
    .requiredOption("--auth-key <name>", "Saved WiZ initCalibration reply");
  if (action === "capture") cmd.requiredOption("--output <path>", "New file for the encrypted frame");
  else bodyOptions(cmd).requiredOption("--save-as <name>", "Credential-store name for the reply");
  cmd.action(async (address: string, opts) => {
    const { calibrationCommand } = await import("./cli/commands/calibration.js");
    await calibrationCommand(action, address, { ...program.opts(), ...opts });
  });
}

const lookup = program.command("public-data").description("Read public WiZ catalogs");
for (const [name, args, description] of [
  ["status", "", "Read the WiZ app status catalog"],
  ["videos", "", "List instructional videos"],
  ["light-modes", " [language]", "List light modes and their names"],
  ["sports", "", "List sports and seasons"],
  ["games", " <sport> <season>", "List games in a season"],
  ["teams", " <sport> <season>", "List teams in a season"],
] as const) {
  lookup.command(name + args).description(description).action(async (...values: unknown[]) => {
    const inputs = values.slice(0, -2).filter((value): value is string => typeof value === "string");
    const { publicData } = await import("./cli/commands/public-data.js");
    await publicData(name, inputs, program.opts());
  });
}

const app = program.command("app").description("Use a named WiZ app API operation");
app.command("operations").description("List WiZ app operations and their inputs").action(async () => {
  const { cloudOperations } = await import("./cloud-operations.js");
  const { reporter } = await import("./cli/output.js");
  reporter(program.opts()).result(Object.entries(cloudOperations).map(([name, route]) => ({ name, ...route })));
});
bodyOptions(writeOptions(cloudOptions(app.command("call <operation> [args...]").description("Call a known WiZ app operation"))))
  .option("--mac <mac>", "MAC address when the operation requires it")
  .option("--braze-device <id>", "Registered app device ID for account removal")
  .option("--save-as <name>", "Save a private reply in the credential store")
  .option("--data-key <name>", "Use a saved private reply as the request body")
  .action(async (operation: string, args: string[], opts) => {
    const { appOperation } = await import("./cli/commands/app.js");
    await appOperation(operation, args, { ...program.opts(), ...opts });
  });

const cloud = program.command("cloud").description("Control WiZ devices through the cloud");
for (const kind of ["bulb", "room", "group", "home"] as const) {
  const pilot = bodyOptions(writeOptions(cloudOptions(cloud.command(kind).description(`Control a WiZ ${kind}`))))
    .argument("<id>", `WiZ ${kind} ID`, parseId);
  if (kind === "bulb") pilot.requiredOption("--mac <mac>", "The bulb’s MAC address");
  pilot.action(async (id: number, opts) => {
    const { cloudPilot } = await import("./cli/commands/cloud.js");
    await cloudPilot(kind, id, { ...program.opts(), ...opts });
  });
}

for (const [name, method, description] of [
  ["get-model-config", "getModelConfig", "Read bulb model features and ranges"],
  ["get-user-config", "getUserConfig", "Read bulb defaults and limits"],
  ["get-power", "getPower", "Read power in milliwatts on metering devices"],
  ["get-wifi-config", "getWifiConfig", "Read reported network settings without passwords"],
] as const) {
  program.command(`${name} <address>`).description(description).action(async (address: string) => {
    const { readLocalSettings } = await import("./cli/commands/local-settings.js");
    await readLocalSettings(address, method, program.opts());
  });
}

for (const [name, method, description] of [
  ["set-user-config", "setUserConfig", "Set power-on behavior, default brightness and ranges"],
  ["set-pilot-fields", "setPilot", "Change model-specific light and fan fields"],
  ["set-state", "setState", "Change settings without turning on supported devices"],
  ["pulse", "pulse", "Temporarily change brightness"],
  ["set-system-config", "setSystemConfig", "Change the bulb’s system configuration"],
  ["set-model-config", "setModelConfig", "Change the bulb’s model configuration"],
  ["set-effect", "setEffect", "Apply a supported local effect"],
  ["sync-ambience", "syncAmbience", "Send an ambience frame to one bulb"],
] as const) {
  bodyOptions(writeOptions(program.command(`${name} <address>`).description(description)))
    .requiredOption("--mac <mac>", "The bulb’s MAC address")
    .action(async (address: string, opts) => {
      const { writeLocalSettings } = await import("./cli/commands/local-settings.js");
      await writeLocalSettings(address, method, { ...program.opts(), ...opts });
    });
}

const firmware = program.command("firmware").description("Read and update WiZ bulb firmware");
firmware.command("status <address>").description("Read the bulb’s firmware version and update status")
  .action(async (address: string) => {
    const { firmwareStatus } = await import("./cli/commands/local-settings.js");
    await firmwareStatus(address, program.opts());
  });
writeOptions(firmware.command("update <address>").description("Ask a bulb to download and install WiZ firmware"))
  .requiredOption("--mac <mac>", "The bulb’s MAC address")
  .option("--firmware <version>", "Firmware version, or default for the vendor’s version")
  .option("--force", "Request the vendor's forced update mode")
  .action(async (address: string, opts) => {
    const { writeLocalSettings } = await import("./cli/commands/local-settings.js");
    await writeLocalSettings(address, "updateOta", { ...program.opts(), ...opts });
  });
for (const [name, stage] of [["cloud-request", "ota"], ["cloud-apply", "apply-update"]] as const) {
  const command = writeOptions(cloudOptions(firmware.command(name).description("Change bulb firmware through WiZ cloud")))
    .argument("<id>", "WiZ bulb ID", parseId);
  if (stage === "ota") command.requiredOption("--mac <mac>", "The bulb’s MAC address");
  command.action(async (id: number, opts) => {
    const { firmwareCloud } = await import("./cli/commands/cloud.js");
    await firmwareCloud(id, stage, { ...program.opts(), ...opts });
  });
}

for (const [name, method, description] of [
  ["reboot", "reboot", "Restart a WiZ bulb"],
  ["factory-reset", "reset", "Reset a WiZ bulb to factory settings"],
] as const) {
  writeOptions(program.command(`${name} <address>`).description(description))
    .requiredOption("--mac <mac>", "The bulb’s MAC address")
    .action(async (address: string, opts) => {
      const { writeLocalSettings } = await import("./cli/commands/local-settings.js");
      await writeLocalSettings(address, method, { ...program.opts(), ...opts });
    });
}

writeOptions(program.command("watch <address>").description("Receive live updates from a WiZ bulb"))
  .requiredOption("--mac <mac>", "The bulb’s MAC address")
  .requiredOption("--source <address>", "This computer’s local IPv4 address")
  .option("--listener-mac <mac>", "This computer’s MAC address if it cannot be detected")
  .option("--wait <seconds>", "How long to receive updates (default: 30 seconds)", parseId)
  .action(async (address: string, opts) => {
    const { watchCommand } = await import("./cli/commands/watch.js");
    await watchCommand(address, { ...program.opts(), ...opts });
  });

const localKey = program.command("local-key").description("Save or rotate a home's WiZ local security key");
for (const action of ["export", "rotate"] as const) {
  writeOptions(cloudOptions(localKey.command(action).description(
    action === "export" ? "Save a home’s local key to the credential store" : "Replace a home’s local key and save it",
  )))
    .argument("<home-id>", "WiZ home ID", parseId)
    .action(async (homeId: number, opts) => {
      const { localKeyCommand } = await import("./cli/commands/local-key.js");
      await localKeyCommand(homeId, action === "rotate", { ...program.opts(), ...opts });
    });
}

for (const [name, method, description] of [
  ["get-pilot", "getPilot", "Read bulb power, brightness, and color"],
  ["get-system-config", "getSystemConfig", "Read bulb MAC, model, and firmware"],
] as const) {
  const command = program.command(`${name} <address>`).description(description);
  if (method === "getPilot") command.option("--head <number>", "Read output 1 or 2 on a two-output lamp", parseId);
  command.action(async (address: string, opts) => {
    const { localReadCommand } = await import("./cli/commands/local.js");
    await localReadCommand(address, method, { ...program.opts(), ...opts });
  });
}

program
  .command("set-pilot <address>")
  .description("Change local bulb settings (destructive)")
  .addOption(new Option("--state <state>", "Set power").choices(["on", "off"]))
  .option("--brightness <percent>", "Set brightness", parsePercent)
  .option("--temperature <kelvin>", "Set white temperature", parseId)
  .option("--scene <id>", "Set the built-in scene", parseCount)
  .option("--red <number>", "Red channel, 0 to 255", parseCount)
  .option("--green <number>", "Green channel, 0 to 255", parseCount)
  .option("--blue <number>", "Blue channel, 0 to 255", parseCount)
  .option("--dry-run", "Show settings without sending a message")
  .option("--yes", "Confirm changes without a prompt")
  .action(async (address: string, opts) => {
    const { setPilotCommand } = await import("./cli/commands/local.js");
    await setPilotCommand(address, { ...program.opts(), ...opts });
  });

program
  .command("wifi-password <ssid>")
  .description("Save a Wi-Fi password for bulb setup")
  .option("--remove", "Remove the saved password")
  .action(async (ssid: string, opts) => {
    const { wifiPasswordCommand } = await import("./cli/commands/local.js");
    await wifiPasswordCommand(ssid, { ...program.opts(), ...opts });
  });

program.parseAsync(process.argv).catch(async (error: unknown) => {
  const { resolveFormat } = await import("./cli/output.js");
  const { InterruptedError, safeErrorMessage } = await import("./errors.js");

  // Ctrl-C at a prompt: a person is at the terminal and knows why it stopped.
  if (error instanceof InterruptedError) {
    console.error(error.message);
    process.exitCode = 130;
    return;
  }

  const raw = error instanceof Error ? error.message : String(error);
  const message = safeErrorMessage(raw);
  // Login and config failures carry a next step. Printing the cause without it
  // leaves the user guessing.
  const rawHint = (error as { hint?: unknown })?.hint;
  const hint = typeof rawHint === "string" && rawHint ? rawHint : undefined;

  // --verbose adds the stack. In json it goes INSIDE the envelope, not as a
  // second stderr write, so stderr stays parseable as one object.
  const verbose = Boolean(program.opts().verbose);
  const stack = verbose && error instanceof Error ? error.stack : undefined;

  if (resolveFormat(program.opts()) === "json") {
    console.error(
      JSON.stringify({
        error: true,
        message,
        ...(hint ? { hint } : {}),
        ...(stack ? { stack: safeErrorMessage(stack) } : {}),
      })
    );
  } else {
    console.error(`Error: ${message}`);
    if (hint) console.error(hint);
    if (stack) console.error(safeErrorMessage(stack));
  }

  // exitCode, not process.exit: exit() can cut off output still buffered for a pipe.
  process.exitCode = 1;
});
