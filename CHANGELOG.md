# Changelog

## 0.1.3

- Update the library that keeps your sign-in in the system keychain.

## 0.1.2

- Install and update with one line, with no Git and no build. See the README.
- Error messages hide sign-in tokens and keys, as well as a password inside an address.
- `wiz auth --login --api-key -` reads the key from standard input, so it stays out of shell history.

## 0.1.1

- A service that asks for a wait of more than a minute no longer makes the command sit silent. It stops
  and says the service is limiting requests.
- Stop loading `.env` automatically from the current working directory; use `node --env-file=<path>` explicitly for local development.
- Rewrite the README and package description to cover local bulb control, cloud management, diagnostics, and setup.

## 0.1.0

First release.

- List WiZ bulbs, read their state, and switch them on or off.
- Check local and cloud connections with doctor and set up bulbs that have lost Wi-Fi.
- Manage bulbs, homes, rooms, groups, and saved controls through WiZ cloud.
- Read and change model settings, check and update firmware, restart or reset
  bulbs, receive status reports, and manage the local security key.

- `wiz login --google` opens Google in your browser when you configure the registered OAuth clients.
- `wiz login --paste` checks an existing WiZ token before saving it.
- `wiz doctor` checks the install, the settings file and the credential store.
- A settings file sets the base URL, the account, read-only mode and the request timeout.
