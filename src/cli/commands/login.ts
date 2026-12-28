// `wiz login` is the single-call sign-in. It serves a page on loopback,
// opens the browser, receives a credential, verifies it and stores it.
//
// The user types one word and pastes one value. Anything the CLI can work out
// from the credential it should work out, so this command asks for no site or
// tenant. `--account` only names a second saved key.
import pc from "picocolors";
import { getCredentialStore, storeLabel, type StoreKind } from "../../auth.js";
import { resolveConfig } from "../../config.js";
import { ApiClient } from "../../client.js";
import { WIZ_CONSUMER_URL, type TokenSet } from "../../client-oauth.js";
import { googleLogin, googleLoginConfigured } from "../../login/google.js";
import { ApiError, LoginError, UsageError } from "../../errors.js";
import { runBrowserLogin } from "../../login/server.js";
import { promptSecret } from "../../login/prompt.js";
import { reporter } from "../output.js";
import { clearSession, lastSignInFailure, loadSession, needsRenewal, recordSignInFailure, saveSession, sessionFromTokens } from "../../session.js";
import { withSessionLock } from "../../session-lock.js";
import { renewLocked } from "../../session-renewal.js";

export type LoginOpts = {
  json?: boolean;
  paste?: boolean;
  google?: boolean;
  force?: boolean;
  account?: string;
};

type Verified = { account: string; identity: string | null; credentialStore: StoreKind };

export async function loginCommand(opts: LoginOpts = {}): Promise<void> {
  const r = reporter(opts);
  const { account, baseUrl } = resolveConfig({ account: opts.account });

  if (opts.paste && opts.google) throw new UsageError("Choose either --google or --paste.");
  const useGoogle = !opts.paste && (opts.google || googleLoginConfigured());
  if (useGoogle && baseUrl.replace(/\/+$/, "") !== WIZ_CONSUMER_URL) {
    throw new LoginError("Google sign-in uses the WiZ Connected consumer service.",
      "Set the base URL to https://api.wiz.world.");
  }

  const startedAt = Date.now();
  const initial = loadSession(account, baseUrl);
  const verified = await withSessionLock(async () => {
    const current = loadSession(account, baseUrl);
    if (!opts.force && (process.env.WIZ_API_KEY || (current && !needsRenewal(current)))) return null;
    if (current && current.accessToken !== initial?.accessToken && !needsRenewal(current)) return null;
    if (!opts.force && current) {
      if (await renewLocked({ account, baseUrl }, current)) return null;
      const updated = loadSession(account, baseUrl);
      if (updated?.retryReason === "temporary" && (updated.retryAt ?? 0) > Date.now()) {
        throw new LoginError("WiZ could not renew the saved session. Try again later.");
      }
    }

    if (lastSignInFailure(account, baseUrl) >= startedAt) {
      throw new LoginError("The sign-in shared with another WiZ command did not complete.");
    }
    try {
      if (useGoogle) return await verify(await googleLogin((message) => r.warn(message)), account, baseUrl);
      if (opts.paste || !canUseBrowser()) return await pasteLogin(account, baseUrl);
      return await runBrowserLogin<Verified>({ accept: (token) => verify(token, account, baseUrl) });
    } catch (error) {
      recordSignInFailure(account, baseUrl);
      throw error;
    }
  });

  if (!verified) {
    r.result(
      { loggedIn: true, account, changed: false },
      `Already signed in (${account}).\n` +
        pc.dim("Run `wiz login --force` to sign in again.")
    );
    return;
  }

  const { persistent } = getCredentialStore();
  if (!persistent) {
    r.warn(
      pc.yellow(
        "Warning: this key will not persist after the process exits. Use WIZ_API_KEY for automation."
      )
    );
  }
  r.result(
    { loggedIn: true, ...verified, persistent },
    `${pc.green("Signed in")}${verified.identity ? ` as ${verified.identity}` : ""}.\n` +
      pc.dim(`Key saved to your ${storeLabel(verified.credentialStore)}.`) +
      "\n\nTry it: " +
      pc.cyan("wiz whoami")
  );
}

export async function logoutCommand(opts: LoginOpts = {}): Promise<void> {
  const { account, baseUrl } = resolveConfig({ account: opts.account, apiKey: "logout" });
  await withSessionLock(() => clearSession(account, baseUrl));
  reporter(opts).result({ cleared: true, account }, pc.green(`Signed out (${account}).`));
}

/** True when a usable key is already on hand. */
export function isConfigured(): boolean {
  return Boolean(resolveConfig().apiKey);
}

async function pasteLogin(account: string, baseUrl: string): Promise<Verified> {
  const credential = await promptSecret("Paste your WiZ Connected access token: ");
  if (!credential) throw new LoginError("Nothing entered.");
  return await verify(credential, account, baseUrl);
}

async function verify(credential: string | TokenSet, account: string, baseUrl: string): Promise<Verified> {
  const tokens: TokenSet =
    typeof credential === "string" ? { accessToken: credential.trim(), refreshToken: null } : credential;
  const key = tokens.accessToken.trim();
  if (!key) throw new LoginError("Nothing entered.");

  let identity: string;
  try {
    const user = await new ApiClient({ baseUrl, apiKey: key }).whoami();
    identity = String(user.id);
  } catch (error) {
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
      throw new LoginError("WiZ Connected refused that access token.",
        "Use a current access token from the everyday WiZ Connected account.");
    }
    throw error;
  }

  const credentialStore = saveSession(account, baseUrl, sessionFromTokens({ ...tokens, accessToken: key }));
  return { account, identity, credentialStore };
}

function canUseBrowser(): boolean {
  // No terminal to return to, or an explicitly headless environment: the
  // browser has nowhere to open.
  if (process.env.WIZ_CLI_NO_BROWSER) return false;
  return process.stdout.isTTY === true;
}
