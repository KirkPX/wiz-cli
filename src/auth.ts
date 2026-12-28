import { configDir } from "./paths.js";
import { ConfigError, fileErrorReason } from "./errors.js";
import { createRequire } from "node:module";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

const SERVICE = "wiz-cli";
const require = createRequire(import.meta.url);

export type StoreKind = "keyring" | "file" | "memory";

export interface CredentialStore {
  readonly kind: StoreKind;
  readonly persistent: boolean;
  getApiKey(account: string): string | null;
  /** Returns where the key went, which can differ from `kind` for the chained store. */
  setApiKey(account: string, apiKey: string): StoreKind | void;
  deleteApiKey(account: string): void;
  /**
   * The refresh token renews the access token. It rotates on every refresh, so
   * the store is written each time. Paste sign-in saves no refresh token.
   */
  getRefreshToken(account: string): string | null;
  setRefreshToken(account: string, refreshToken: string): StoreKind | void;
  deleteRefreshToken(account: string): void;
}

/** The part of a store the chained store needs. Tests pass a fake keychain here. */
export type KeyStore = Pick<
  CredentialStore,
  "getApiKey" | "setApiKey" | "deleteApiKey" | "getRefreshToken" | "setRefreshToken" | "deleteRefreshToken"
>;

function accountKey(account: string): string {
  return `apiKey:${account}`;
}

function refreshKey(account: string): string {
  return `refreshToken:${account}`;
}

class KeyringCredentialStore implements KeyStore {
  private Entry: typeof import("@napi-rs/keyring").Entry;

  constructor() {
    this.Entry = require("@napi-rs/keyring").Entry;
  }

  private entry(key: string) {
    return new this.Entry(SERVICE, key);
  }

  getApiKey(account: string): string | null {
    return this.entry(accountKey(account)).getPassword();
  }

  setApiKey(account: string, apiKey: string): void {
    this.entry(accountKey(account)).setPassword(apiKey);
  }

  deleteApiKey(account: string): void {
    this.entry(accountKey(account)).deletePassword();
  }

  getRefreshToken(account: string): string | null {
    return this.entry(refreshKey(account)).getPassword();
  }

  setRefreshToken(account: string, refreshToken: string): void {
    this.entry(refreshKey(account)).setPassword(refreshToken);
  }

  deleteRefreshToken(account: string): void {
    this.entry(refreshKey(account)).deletePassword();
  }
}

export function credentialsFilePath(): string {
  return (
    process.env.WIZ_CLI_CREDENTIALS_FILE ||
    join(configDir(), "credentials.json")
  );
}

/**
 * A private file for the key, readable only by its owner.
 *
 * The keychain is closed to SSH sessions on macOS: reads come back empty and
 * writes fail with "User interaction is not allowed". Linux servers often have
 * no keychain service at all. Without this file, those sessions could not sign in.
 *
 * On Windows the mode bits below have no effect. There the file relies on the
 * permissions of the user's profile folder, and Credential Manager is normally
 * available, so the file is rarely used.
 */
export class FileCredentialStore implements CredentialStore {
  readonly kind = "file" as const;
  readonly persistent = true;

  get path(): string {
    return credentialsFilePath();
  }

  exists(): boolean {
    return existsSync(this.path);
  }

  /**
   * A read for a lookup treats a damaged file as empty. A read before a write
   * is strict: writing over a damaged file would drop the keys for other accounts.
   */
  private read(strict = false): Record<string, string> {
    if (!this.exists()) return {};
    try {
      const data = JSON.parse(readFileSync(this.path, "utf-8"));
      if (data && typeof data === "object" && !Array.isArray(data)) return data;
    } catch (error) {
      if (strict && !(error instanceof SyntaxError)) {
        throw new ConfigError(`Cannot read the credentials file: ${fileErrorReason(error)}.`, `Credentials file: ${this.path}`);
      }
    }
    if (!strict) return {};
    throw new ConfigError(
      "The credentials file is damaged, so the CLI will not write over the keys in it.",
      `Move or delete ${this.path}, then run \`wiz login\`.`
    );
  }

  private write(data: Record<string, string>): void {
    const dir = dirname(this.path);
    const tmp = `${this.path}.${process.pid}.tmp`;
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      // Saving settings can create this CLI's folder first, with the default mode.
      // Tighten that folder only. A folder someone named through the environment
      // variable is theirs, and may hold other files.
      if (dir === configDir()) chmodSync(dir, 0o700);
      writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
      chmodSync(tmp, 0o600);
      renameSync(tmp, this.path);
    } catch (error) {
      rmSync(tmp, { force: true });
      throw new ConfigError(
        `Cannot save the credentials file: ${fileErrorReason(error)}.`,
        `Credentials file: ${this.path}. Check you can write to that folder, or set WIZ_API_KEY instead.`
      );
    }
  }

  private getValue(key: string): string | null {
    const val = this.read()[key];
    return typeof val === "string" && val.length > 0 ? val : null;
  }

  private setValue(key: string, value: string): "file" {
    this.write({ ...this.read(true), [key]: value });
    return "file";
  }

  private deleteValue(key: string): void {
    const data = this.read(true);
    delete data[key];
    if (Object.keys(data).length === 0) rmSync(this.path, { force: true });
    else this.write(data);
  }

  getApiKey(account: string): string | null {
    return this.getValue(accountKey(account));
  }

  setApiKey(account: string, apiKey: string): "file" {
    return this.setValue(accountKey(account), apiKey);
  }

  deleteApiKey(account: string): void {
    this.deleteValue(accountKey(account));
  }

  getRefreshToken(account: string): string | null {
    return this.getValue(refreshKey(account));
  }

  setRefreshToken(account: string, refreshToken: string): "file" {
    return this.setValue(refreshKey(account), refreshToken);
  }

  deleteRefreshToken(account: string): void {
    this.deleteValue(refreshKey(account));
  }
}

/**
 * The keychain first, the private file when the keychain cannot be used.
 *
 * A write goes to the keychain and is read back, because a blocked keychain
 * can accept a write silently and then return nothing. When that fails, the
 * key goes to the file. When a file already exists, it is updated too, so a
 * new key saved from the desktop does not leave SSH sessions on the old one.
 */
export class KeyringWithFileFallback implements CredentialStore {
  readonly kind = "keyring" as const;
  readonly persistent = true;

  constructor(
    private readonly keyring: KeyStore,
    private readonly file: FileCredentialStore
  ) {}

  private get(keyringGet: () => string | null, fileGet: () => string | null): string | null {
    let fromKeyring: string | null = null;
    try {
      fromKeyring = keyringGet();
    } catch {
      fromKeyring = null;
    }
    return fromKeyring ?? fileGet();
  }

  private set(
    keyringSet: () => void,
    keyringGet: () => string | null,
    fileSet: () => void,
    secret: string
  ): "keyring" | "file" {
    let inKeyring = false;
    try {
      keyringSet();
      inKeyring = keyringGet() === secret;
    } catch {
      inKeyring = false;
    }
    if (!inKeyring || this.file.exists()) fileSet();
    return inKeyring ? "keyring" : "file";
  }

  private del(keyringDelete: () => void, fileDelete: () => void): void {
    try {
      keyringDelete();
    } catch {
      // A blocked keychain cannot be cleared from here. The file still can be.
    }
    fileDelete();
  }

  getApiKey(account: string): string | null {
    return this.get(() => this.keyring.getApiKey(account), () => this.file.getApiKey(account));
  }

  setApiKey(account: string, apiKey: string): "keyring" | "file" {
    return this.set(
      () => this.keyring.setApiKey(account, apiKey),
      () => this.keyring.getApiKey(account),
      () => this.file.setApiKey(account, apiKey),
      apiKey
    );
  }

  deleteApiKey(account: string): void {
    this.del(() => this.keyring.deleteApiKey(account), () => this.file.deleteApiKey(account));
  }

  getRefreshToken(account: string): string | null {
    return this.get(() => this.keyring.getRefreshToken(account), () => this.file.getRefreshToken(account));
  }

  setRefreshToken(account: string, refreshToken: string): "keyring" | "file" {
    return this.set(
      () => this.keyring.setRefreshToken(account, refreshToken),
      () => this.keyring.getRefreshToken(account),
      () => this.file.setRefreshToken(account, refreshToken),
      refreshToken
    );
  }

  deleteRefreshToken(account: string): void {
    this.del(() => this.keyring.deleteRefreshToken(account), () => this.file.deleteRefreshToken(account));
  }
}

class MemoryCredentialStore implements CredentialStore {
  readonly kind = "memory" as const;
  readonly persistent = false;
  private store = new Map<string, string>();

  getApiKey(account: string): string | null {
    return this.store.get(accountKey(account)) ?? null;
  }

  setApiKey(account: string, apiKey: string): void {
    this.store.set(accountKey(account), apiKey);
  }

  deleteApiKey(account: string): void {
    this.store.delete(accountKey(account));
  }

  getRefreshToken(account: string): string | null {
    return this.store.get(refreshKey(account)) ?? null;
  }

  setRefreshToken(account: string, refreshToken: string): void {
    this.store.set(refreshKey(account), refreshToken);
  }

  deleteRefreshToken(account: string): void {
    this.store.delete(refreshKey(account));
  }
}

let cachedStore: CredentialStore | null = null;

export function getCredentialStore(): CredentialStore {
  if (cachedStore) return cachedStore;

  if (process.env.WIZ_CLI_CREDENTIAL_STORE === "memory") {
    cachedStore = new MemoryCredentialStore();
    return cachedStore;
  }

  if (process.env.WIZ_CLI_CREDENTIAL_STORE === "file") {
    cachedStore = new FileCredentialStore();
    return cachedStore;
  }

  try {
    require.resolve("@napi-rs/keyring");
    const keyring = new KeyringCredentialStore();
    keyring.getApiKey("__cli_probe__"); // a real keychain read, to confirm it works
    cachedStore = new KeyringWithFileFallback(keyring, new FileCredentialStore());
  } catch {
    cachedStore = new FileCredentialStore();
  }

  return cachedStore;
}

export function getCredentialStoreInfo(): { kind: StoreKind; persistent: boolean } {
  const store = getCredentialStore();
  return { kind: store.kind, persistent: store.persistent };
}

/** A plain name for where a key went, for messages to the user. */
export function storeLabel(kind: StoreKind): string {
  if (kind === "file") return `private credentials file (${credentialsFilePath()})`;
  if (kind !== "keyring") return "session (not saved)";
  if (process.platform === "darwin") return "macOS Keychain";
  if (process.platform === "win32") return "Windows Credential Manager";
  return "OS keyring";
}

/** Test seam: drop the cached store so a test can resolve it again. */
export function resetCredentialStore(): void {
  cachedStore = null;
}

function wifiAccount(network: string): string {
  return `wifi:${Buffer.from(network).toString("base64url")}`;
}

export function getWifiPassword(network: string): string | null {
  return process.env.WIZ_WIFI_PASSWORD || getCredentialStore().getApiKey(wifiAccount(network));
}

export function saveWifiPassword(network: string, password: string): StoreKind {
  const store = getCredentialStore();
  const account = wifiAccount(network);
  const savedTo = store.setApiKey(account, password) ?? store.kind;
  if (store.getApiKey(account) !== password) throw new ConfigError("Could not verify the saved Wi-Fi password.");
  return savedTo;
}

export function removeWifiPassword(network: string): void {
  getCredentialStore().deleteApiKey(wifiAccount(network));
}

export function getLocalKey(homeId: number): string | null {
  return getCredentialStore().getApiKey(`localKey:${homeId}`);
}

export function saveLocalKey(homeId: number, key: string): StoreKind {
  const store = getCredentialStore();
  const account = `localKey:${homeId}`;
  const savedTo = store.setApiKey(account, key) ?? store.kind;
  if (store.getApiKey(account) !== key) throw new ConfigError("Could not verify the saved local security key.");
  return savedTo;
}
