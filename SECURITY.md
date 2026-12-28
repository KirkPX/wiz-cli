# Security policy

Report a vulnerability privately through
[GitHub's security advisory form](https://github.com/KirkPX/wiz-cli/security/advisories/new).
Do not open a public issue. Only the latest release is supported.

## How the CLI handles your session

- `wiz login` saves access and refresh tokens with their expiry times, when
  available, to the OS keychain under `wiz-cli`. It uses one entry for each
  account and service so that saving a rotated token pair is a single write.
- Where the keychain is closed, such as over SSH on macOS, the key goes to a
  credentials file in the settings folder. On macOS and Linux only you can read
  that file (mode 600, in a folder with mode 700). On Windows it relies on your
  profile folder's permissions.
- `WIZ_API_KEY` takes the key from the environment and stores nothing.
- Logs omit OAuth credentials. Verbose output reports session reuse and renewal.
- The sign-in page listens on `127.0.0.1` only, and accepts a token only with a
  one-time value that it issues itself.

The settings file never holds a key.

Wi-Fi passwords saved for bulb setup use the same credential store. The CLI sends
setup credentials only to the selected bulb after checking its MAC address on
its temporary Wi-Fi network. The local integration key signs requests and stays
out of local control results.
