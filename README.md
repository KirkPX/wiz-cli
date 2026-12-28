# wiz-cli

[![CI](https://github.com/KirkPX/wiz-cli/actions/workflows/ci.yml/badge.svg)](https://github.com/KirkPX/wiz-cli/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Control, diagnose, and set up WiZ smart bulbs over your local network or the WiZ cloud.

```bash
wiz discover                  # find bulbs on your network
wiz devices                   # every bulb you have
wiz on "Desk bulb" --dry-run  # preview a change, send nothing
wiz doctor --json             # what is wrong, and why
```

Runs on macOS, Windows and Linux. Output is readable at a terminal and JSON in a pipe,
every write can be previewed or blocked, and your credentials stay in the OS keychain.

Unofficial: this project is not affiliated with WiZ or Signify. Automated tests run on macOS, Windows and Linux, but nobody has tried it on a real Windows computer yet.

## Install

You need **Node.js 22.18, 24.11 or newer**.

```bash
npm install -g https://github.com/KirkPX/wiz-cli/releases/latest/download/wiz-cli.tgz
```

To update, run the same install line again. `wiz doctor` checks the install and prints the fix
for anything wrong.

On Windows, install Node with `winget install OpenJS.NodeJS.LTS`, then use a **new** PowerShell
window, because an open window keeps the old PATH. You need no compiler.

### Install from source

To read or change the code, clone it. This also needs Git (`winget install Git.Git` on Windows).

```bash
cd ~
git clone https://github.com/KirkPX/wiz-cli.git
cd wiz-cli
npm run setup
```

To update it, run `git pull` and `npm run setup` in that folder.

## Sign in

Local commands such as `wiz discover`, `wiz get-pilot`, and `wiz set-pilot` work on your LAN
without cloud sign-in. Cloud commands and full `wiz doctor` checks use your WiZ Connected account.

### Google

`wiz login --google` opens Google's account chooser in your browser. It verifies
the WiZ session against the consumer account endpoint before saving it. It uses
a one-time callback on this computer and asks Google for the email scope.

This route requires a Google Desktop OAuth client and a WiZ Connected consumer
OAuth client authorized by WiZ for the Google exchange. Supply the values
through your private environment or a secret manager.

| Variable | Value |
|---|---|
| `WIZ_GOOGLE_CLIENT_ID` | Google Desktop OAuth client ID |
| `WIZ_GOOGLE_CLIENT_SECRET` | Google Desktop OAuth client secret |
| `WIZ_OAUTH_CLIENT_ID` | WiZ Connected consumer OAuth client ID (also used to refresh the token) |
| `WIZ_OAUTH_CLIENT_SECRET` | WiZ Connected consumer OAuth client secret |
| `WIZ_OAUTH_SCOPE` | Scope assigned to that WiZ client |

A normal Google or WiZ account does not supply these registrations. This
project ships without any client credentials. The Google route passed tests
with simulated services. Live WiZ acceptance still needs verification with
registered clients. [Google Desktop OAuth setup](https://developers.google.com/identity/protocols/oauth2/native-app)

### Existing WiZ access token

```bash
wiz login --paste
wiz whoami
wiz logout
```

Without Google configuration, `wiz login` opens a local page for the token.
On a machine that cannot open a browser it prompts at the terminal with typing
hidden. Paste a WiZ Connected access token. When it expires, sign in again.
Apple and Facebook can use the existing-token route.

### Staying signed in

WiZ Connected sign-in saves the access token, the refresh token when WiZ
provides one, and the expiry times WiZ supplies. The session is saved under
`wiz-cli` in your system keychain for the account and service that issued it.
When the keychain is unavailable, the CLI uses its private credentials file.

Commands reuse the saved session. The CLI refreshes a token at expiry or
after WiZ rejects it, then saves both tokens together. Separate commands share
one refresh. After a 401 response, the CLI retries the request once if renewal
succeeds. Rate limits delay the retry for the time WiZ requests. Temporary
failures leave the saved session in place.

Refresh needs `WIZ_OAUTH_CLIENT_ID` and `WIZ_OAUTH_CLIENT_SECRET`. If WiZ refuses
refresh, an interactive command can start Google sign-in once when configured.
`wiz doctor --json` and other headless commands never open a browser for sign-in.
A pasted token has no refresh token. Run `wiz login --force` when a replacement
needs to be entered by hand. Run `wiz logout` to clear the saved session.

For CI and agents, where no keychain exists, set the key in the environment:

```bash
export WIZ_API_KEY=<your-key>
```

```powershell
$env:WIZ_API_KEY = "<your-key>"
```

## Configure

Highest wins:

1. Command flags (for example `--base-url`)
2. Environment variables (`WIZ_API_KEY`, `WIZ_BASE_URL`, `WIZ_ACCOUNT`)
3. The settings file, and the keychain for the key
4. Built-in defaults (base URL `https://api.wiz.world`)

```bash
wiz config path                  # where the settings file lives
wiz config show                  # check the file and print it
wiz config set readOnly true     # change one setting
wiz config unset readOnly        # remove it
```

See [docs/configuration.md](docs/configuration.md) and [examples/config.json](examples/config.json).

## First command

```bash
wiz discover                     # find bulbs on your local network
wiz devices                      # list local, configured, and cloud bulbs
wiz devices --json               # machine-readable
wiz devices > devices.json       # JSON when sent to a file or another program, with no flag
```

## Commands

### Local bulbs and power

```bash
wiz devices --json
wiz status "Desk bulb"
wiz on "Desk bulb" --dry-run
wiz off "Desk bulb" --yes
wiz discover
wiz get-system-config 192.168.1.25
wiz get-pilot 192.168.1.25
wiz set-pilot 192.168.1.25 --state on --brightness 60 --dry-run
```

`devices` combines Wi-Fi discovery, configured bulbs, and the signed-in cloud
list. `status`, `on`, and `off` accept a name, MAC address, or private IPv4
address. Power changes use the local network when the bulb answers there. If
the bulb is only in the signed-in cloud list, the command uses WiZ cloud.

Use `wiz get-model-config <address>` and `wiz get-user-config <address>` to check
which settings the bulb reports. `wiz set-user-config` can set startup behavior
(`startupMode`), default brightness (`dftDim`), and white ranges (`whiteRange`).
`wiz set-pilot-fields` accepts model-specific fields such as `c`, `w`,
`fanSpeed`, and `fanState`. Both take the bulb's address, `--mac`, and a
JSON object from a file or standard input. Use the field values for your model.

Use `wiz get-pilot <address> --head 1` to read one output on a lamp with two
separately controlled outputs. To change one output, include `devices` set to
1 or 2 in the JSON body for `wiz set-pilot-fields`.

Read network details with `wiz get-wifi-config <address>`. If the bulb lacks that
read, the CLI checks its identity and reports the address, network name, and signal
strength where available. Wi-Fi passwords stay out of the output. The local write
commands below take the bulb address, its `--mac`, and `--data @file.json` or
`--data -`. Preview with `--dry-run`. Use `--yes` to confirm a write from a script.

| Command | Settings |
|---|---|
| `set-state` | Model-specific pilot fields. Supported bulbs can accept changes without turning on. |
| `pulse` | `delta` from -100 to 100, excluding zero, and a positive `duration` in milliseconds. |
| `set-system-config` | System settings such as `homeId`, `rgn`, and `systemConfigTs`. These can affect which home controls the bulb. |
| `set-model-config` | Hardware settings for the exact model. |
| `set-effect` | Effect data such as `preview` on supported models. |
| `sync-ambience` | One brightness and color update for a compatible ambience area. |

Use `wiz firmware status <address>` to read the version and update status. Use
`wiz firmware update <address> --mac <mac> --dry-run` to preview a local request.
The bulb downloads the update itself. A reply confirms receipt of the request.
Check the version again after the bulb restarts. WiZ cloud also has
`firmware cloud-request` and `firmware cloud-apply` commands for a bulb's cloud ID.

Use `wiz reboot <address> --mac <mac> --dry-run` to preview a restart.
`wiz factory-reset` takes the same arguments. A factory reset can require
Wi-Fi setup again. A bulb may stop responding before it confirms either
command. Check its state before repeating the command.

Use `wiz watch <bulb-address> --mac <bulb-mac> --source <your-ip> --wait 60 --yes`
to receive status, startup, firmware progress, and SpaceSense reports. It asks the bulb
to send updates to UDP port 38900 on this computer, then cancels the registration
when the watch ends. Use `--listener-mac` if the CLI cannot find the adapter's
MAC address. In JSON mode, the command returns the collected events in a single
result when the watch ends (up to 1,000 events).

Where the WiZ home requires verified local control, supply its exported local
security key as `WIZ_LOCAL_KEY`. The CLI uses the key only to sign local requests.
The WiZ home owner exports the key from [Local Integrations](https://faq.wizconnected.com/hc/sl/7-wiz-v2/faq/1178-local-integrations/?l=no).
With cloud access, `wiz local-key export <home-id> --yes` saves the key directly
to the credential store. Set `WIZ_LOCAL_HOME_ID` to select that key for local
commands. `wiz local-key rotate <home-id> --dry-run` previews replacing the key.
Every integration that uses the old key will need the new one after rotation.

### Cloud bulbs, rooms, scenes, and schedules

Use the WiZ cloud to register an already connected bulb, rename it, or remove
it from its home. Use `wiz bulb list` to find the cloud ID and MAC address.

```bash
wiz bulb register 00:11:22:33:44:55 --home-id 123 --room-id 45 --address 192.168.1.25 --name "Desk bulb" --dry-run
wiz bulb rename 67 "Desk light" --mac 00:11:22:33:44:55 --dry-run
wiz bulb remove 67 --mac 00:11:22:33:44:55 --dry-run
```

Use `wiz home list`, `wiz room list <home-id>`, and `wiz group list <home-id>`
to see the WiZ cloud IDs. Each supports `create`, `update`, and `delete`.
Pass the WiZ fields for a create or update as JSON from a file. For example,
save a room's `home_id` and `name` in `room.json`, then run
`wiz room create --data @room.json --dry-run`. Use `wiz bulb move` to change a
bulb's room or group.

Use `wiz cloud bulb`, `wiz cloud room`, `wiz cloud group`, or `wiz cloud home`
to send settings through WiZ cloud. Give the command a cloud ID and a JSON
object with the settings. For a bulb, also pass its MAC address with `--mac`.
For example, save a JSON object with `state` set to true in `power.json`, then
run `wiz cloud room 45 --data @power.json --dry-run`.

Use `wiz scene list <home-id>` to find named scenes. Preview an application with
`wiz scene apply "Daylight" --home-id 123 --dry-run`. The `scene`,
`quick-action`, `schedule`, `schedule-group`, and `rhythm` commands also list
and manage their cloud records. Create schedules with `schedule-group create`.
Use a JSON file with the WiZ fields for create and update commands.

### Doctor and Wi-Fi repair

Doctor reads the local network and WiZ cloud. It checks known addresses directly
when bulbs ignore broadcasts. It reports the last cloud report and the Wi-Fi name
only when the bulb or cloud supplies them. A failed check exits with code 1 and
still writes a single JSON report. `--install` checks the install without using
the network.

```bash
wiz doctor --device 00:11:22:33:44:55 --address 192.168.1.25
wiz wifi-password "Example Wi-Fi"
wiz doctor --repair --device 00:11:22:33:44:55 --ssid "Example Wi-Fi" --home-id 123 --dry-run
wiz doctor --repair --device 00:11:22:33:44:55 --ssid "Example Wi-Fi" --home-id 123 --region eu --wait 120 --yes
```

Start on the usual Wi-Fi network. Use the original WiZ home ID. The CLI can read
it from the signed-in device list or the device settings. The CLI uses the region
reported by the WiZ home when available. Supply the home's region with
`--region` if WiZ does not report it. Save the destination
Wi-Fi password before setup. The command waits for the bulb's hotspot, then
rejoins the computer's original Wi-Fi and checks that the bulb answers. On macOS,
the CLI uses the network name from the Wi-Fi scan and waits for an IP address
after joining. If that connection drops during the identity check, the CLI
rejoins the setup network while the timer is active. It sends settings only
after the bulb confirms its identity on the current connection. On Linux, automatic switching uses NetworkManager.

When the CLI says it is listening, turn power to the bulb off and on five times,
ending with power on. Some bulbs pulse blue before opening their setup network.
Leave the power on while the CLI waits. Its progress messages show when it finds
the network, joins it, and confirms the bulb's identity before sending settings.
Use a longer `--wait` if the bulb takes longer to open its setup network.

### Smart Pairing

Use `wiz smart-pair <bulb-mac> --ssid <network> --bssid <access-point-mac>
--source <your-ip> --dry-run` to preview Wi-Fi setup with the ESP-Touch
broadcast used by the WiZ Android app. Save the network password with
`wiz wifi-password`, put the selected bulb into Smart Pairing mode, and
use `--yes` to confirm. The broadcast can reach any device in pairing mode
on that network, so use it on a network set aside for device setup. The CLI
confirms the selected bulb's MAC address before reporting success. Register a
newly connected bulb in the cloud separately with `wiz bulb register`.
[Espressif ESP-Touch guide](https://github.com/EspressifApp/EsptouchForAndroid/blob/master/docs/esptouch-user-guide-en.md)

### Named app operations and public catalogs

Use `wiz app operations --json` to see the supported WiZ app operations, the
arguments they take in order, and whether they need a body or MAC address.
[Coverage and routes](docs/coverage.md) lists the operation names.

```bash
wiz app call getHome 123
wiz app call getHomeEnergyConsumption 123 last-7-days
wiz app call pulse 45 --data @pulse.json --dry-run
```

The input file uses the WiZ fields for the named operation. For a pulse, use
a JSON object with `delta` and `duration`. Standard input and
`--data-file` work too. Writes need confirmation. Use `--yes` in scripts.

Some operations return private data, such as a pairing result. Give the
reply a name with `--save-as` to store it privately. Where another operation
accepts that object as its entire body, use `--data-key` with the same name.
The CLI omits known secret fields and signed links from ordinary replies.

Use `wiz public-data status`, `wiz public-data videos`, or
`wiz public-data light-modes en` to read public WiZ catalogs without signing in.
Use `wiz public-data sports` to find a sport and season, then pass their IDs to
`wiz public-data games` or `wiz public-data teams` when WiZ publishes those catalogs.

For the Sync Box calibration camera, save the WiZ cloud calibration reply
using `wiz app call initCalibration <sync-box-id> --save-as calibration --yes`.
`wiz camera-calibration key-exchange` sends a Base64 X25519 public key in
the `publicKey` field. Pass the camera's address, its `--port`,
`--auth-key calibration`, and `--save-as <name>` for the reply.
`wiz camera-calibration capture` takes the same camera and authorization
arguments and saves the encrypted frame to a new file with `--output`.
Use `--dry-run` before confirming either command.

For operations with a JSON body, the `fields` entry from `wiz app operations
--json` lists names used by the Android app's request serializers. Some fields
hold nested settings. Keep the vendor's structure and use a test account for
the first write.

## Output

Every command prints **human-readable** output in a terminal and **JSON** when the output
is piped or redirected, or when you pass `--json`. A command that fails leaves stdout
empty and prints the reason on stderr.

## Safety

Commands that change data:

- refuse to run in read-only mode (`--read-only`, `WIZ_READ_ONLY=1`, or `"readOnly": true` in the settings file)
- ask for confirmation, or take `--yes` to skip the question
- never ask in `--json` or non-interactive mode: pass `--yes`
- support `--dry-run` to preview without changing anything

## Troubleshooting

```bash
wiz doctor            # install, settings file, credential store, bulbs, cloud
npm run doctor        # from source: the same check, when the command is not found
```

- **"Not signed in"**: run `wiz login`, or set `WIZ_API_KEY`.
- **"Invalid settings"**: the settings file has a typo or an unknown key. The message names it.
- **`wiz on PATH: shadowed`**: another program of the same name comes first on your PATH.
- **"running scripts is disabled on this system"** (PowerShell): the execution policy blocks npm's `.ps1` launcher. Run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.

## Uninstall

```bash
wiz logout            # removes the stored key; run this first
npm uninstall -g wiz-cli
```

If you installed from source, delete the `~/wiz-cli` folder too. The settings file stays.
`wiz config path` shows where it is, before you uninstall.

## Develop

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT. See [LICENSE](LICENSE). To report a security problem, see [SECURITY.md](SECURITY.md).
