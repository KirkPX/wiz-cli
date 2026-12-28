# Configuration

The settings file is for behavior you want every time. For sign-in, see the [README](../README.md#sign-in).

## Where it lives

Run `wiz config path` to see it.

| Platform | Location |
|---|---|
| macOS, Linux | `$XDG_CONFIG_HOME/wiz-cli/config.json`, or `~/.config/wiz-cli/config.json` |
| Windows | `%APPDATA%\wiz-cli\config.json` |

`WIZ_CLI_CONFIG_FILE` points the CLI at another file. Use it to keep one
file per environment, or to commit a shared file to a team's own repo.

## Precedence

Highest first: command flags, environment variables, the settings file (and the
keychain for the key), defaults.

The CLI never loads a `.env` file from the working directory on its own. For local
development with a `.env` file, pass it to Node explicitly:

```bash
node --env-file=.env dist/index.js doctor
```

## Settings

See [examples/config.json](../examples/config.json) for a full file.

| Key | Type | Default | What it does |
|---|---|---|---|
| `baseUrl` | URL | `https://api.wiz.world` | The API to call. |
| `account` | string | `default` | Which saved key to use. |
| `readOnly` | boolean | `false` | Refuse every command that changes data. |
| `timeoutMs` | integer, up to 600000 | `30000` | How long to wait for each request. |

The file never holds your API key.

Change a setting with a command, so you never edit or copy the file by hand:

```bash
wiz config set readOnly true
wiz config unset readOnly
```

## Validation

`wiz config show` checks the file and prints it. Every command that reads the
file checks it first, and stops with the reason if it is wrong. It stops on an
unknown key too: if `readonly` were ignored as a typo, commands would write when you
meant to block them. `wiz doctor` reports a bad file without stopping.

A missing file is fine. It means no settings.

## Read-only mode

The `--read-only` flag always turns it on. `WIZ_READ_ONLY` beats the settings
file in both directions, so `WIZ_READ_ONLY=0` lets one run write when the file
says `"readOnly": true`.

## Where the key is stored

`wiz login` tries the OS keychain first, and reads the key back to confirm it
was saved. When the keychain is closed, the key goes to `credentials.json` in the same
folder as the settings file. Only you can read that file on macOS and Linux. When that
file already exists and a new key goes to the keychain, the file is updated too, so
sessions that cannot reach the keychain do not keep using the old key.

| Variable | What it does |
|---|---|
| `WIZ_API_KEY` | Use this key and store nothing. |
| `WIZ_CLI_CREDENTIALS_FILE` | Keep the credentials file somewhere else. |
| `WIZ_CLI_CREDENTIAL_STORE` | `file` always uses the file. `memory` keeps the key for one process only. |

## Devices and Wi-Fi setup

Add a bulb to the device list if it does not appear through local broadcast or in
the WiZ cloud. The last known address lets doctor ask it directly.

```sh
wiz config set devices.desk.mac 00:11:22:33:44:55
wiz config set devices.desk.name "Desk bulb"
wiz config set devices.desk.address 192.168.1.25
wiz config set devices.desk.network "Example Wi-Fi"
wiz config set devices.desk.homeId 123
```

Supply these details for one bulb with `doctor --device`, `--address`, `--ssid`,
and `--home-id`. Save the Wi-Fi password with `wiz wifi-password "Example Wi-Fi"`
or supply it via `WIZ_WIFI_PASSWORD` for one run. Remove a saved password with
`wiz wifi-password "Example Wi-Fi" --remove`.

`WIZ_LOCAL_INTERFACE` selects a local IPv4 address for broadcast discovery. Use it
when the computer has more than one network connection. Set `WIZ_LOCAL_KEY`
to the exported WiZ home key if verified local commands are required.
