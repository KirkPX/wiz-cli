import { z } from "zod";
import { getCredentialStore, type StoreKind } from "./auth.js";
import { WIZ_CONSUMER_URL, type TokenSet } from "./client-oauth.js";
import { ConfigError } from "./errors.js";

const sessionSchema = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1).nullable(),
  expiresAt: z.number().positive().finite().optional(),
  refreshExpiresAt: z.number().positive().finite().optional(),
  retryAt: z.number().positive().finite().optional(),
  retryReason: z.enum(["temporary", "rejected"]).optional(),
});
export type Session = z.infer<typeof sessionSchema>;

export function accessExpiry(token: string): number | undefined {
  // Read only the expiry hint. The service still verifies the bearer token.
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return undefined;
    const claims = JSON.parse(Buffer.from(parts[1]!, "base64url").toString());
    return typeof claims.exp === "number" && claims.exp > 0 && Number.isFinite(claims.exp * 1000)
      ? claims.exp * 1000 : undefined;
  } catch {
    return undefined;
  }
}

function sessionAccount(account: string, baseUrl: string): string {
  return `session:${Buffer.from(JSON.stringify([account, baseUrl.replace(/\/+$/, "")])).toString("base64url")}`;
}

export function loadSession(account: string, baseUrl: string): Session | null {
  const store = getCredentialStore();
  const saved = store.getApiKey(sessionAccount(account, baseUrl));
  if (saved) {
    try {
      return sessionSchema.parse(JSON.parse(saved));
    } catch {
      throw new ConfigError("The saved WiZ session has an invalid format.",
        "Clear the saved session with `wiz logout`, then sign in again.");
    }
  }
  // Old entries did not identify their service. Only reuse them on WiZ Connected.
  if (baseUrl.replace(/\/+$/, "") !== WIZ_CONSUMER_URL) return null;
  const accessToken = store.getApiKey(account);
  if (!accessToken) return null;
  const refreshToken = store.getRefreshToken(account);
  return {
    accessToken,
    refreshToken,
    expiresAt: accessExpiry(accessToken),
    refreshExpiresAt: refreshToken ? accessExpiry(refreshToken) : undefined,
  };
}

export function saveSession(account: string, baseUrl: string, session: Session): StoreKind {
  const store = getCredentialStore();
  const name = sessionAccount(account, baseUrl);
  const value = JSON.stringify(session);
  const kind = store.setApiKey(name, value) ?? store.kind;
  if (store.getApiKey(name) !== value) throw new ConfigError("Could not verify the saved WiZ session.");
  return kind;
}

export function lastSignInFailure(account: string, baseUrl: string): number {
  return Number(getCredentialStore().getApiKey(`${sessionAccount(account, baseUrl)}:failed-sign-in`) ?? 0);
}

export function recordSignInFailure(account: string, baseUrl: string): void {
  getCredentialStore().setApiKey(`${sessionAccount(account, baseUrl)}:failed-sign-in`, String(Date.now()));
}

export function clearSession(account: string, baseUrl: string): void {
  const store = getCredentialStore();
  const name = sessionAccount(account, baseUrl);
  store.deleteApiKey(name);
  store.deleteApiKey(`${name}:failed-sign-in`);
  if (baseUrl.replace(/\/+$/, "") === WIZ_CONSUMER_URL) {
    store.deleteApiKey(account);
    store.deleteRefreshToken(account);
  }
}

export function sessionFromTokens(tokens: TokenSet, prior?: Session): Session {
  const refreshToken = tokens.refreshToken ?? prior?.refreshToken ?? null;
  return {
    accessToken: tokens.accessToken,
    refreshToken,
    expiresAt: tokens.expiresAt ?? accessExpiry(tokens.accessToken),
    refreshExpiresAt: tokens.refreshExpiresAt
      ?? (refreshToken === prior?.refreshToken ? prior.refreshExpiresAt : undefined)
      ?? (refreshToken ? accessExpiry(refreshToken) : undefined),
  };
}

export function needsRenewal(session: Session): boolean {
  return session.expiresAt !== undefined && session.expiresAt <= Date.now();
}
