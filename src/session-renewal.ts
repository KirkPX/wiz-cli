import { readWiZOAuthClient, refreshWiZToken, TokenRequestError, WIZ_CONSUMER_URL, type TokenSet } from "./client-oauth.js";
import { loadSession, needsRenewal, saveSession, sessionFromTokens, type Session } from "./session.js";
import { withSessionLock } from "./session-lock.js";

type Renewal = {
  account: string;
  baseUrl: string;
  signIn?: () => Promise<TokenSet>;
  trace?: (message: string) => void;
};

export async function renewSession(options: Renewal, rejectedKey?: string): Promise<Session | null> {
  const { account, baseUrl } = options;
  return withSessionLock(async () => {
    const current = loadSession(account, baseUrl);
    if (!current) return null;
    if (rejectedKey ? current.accessToken !== rejectedKey && !needsRenewal(current)
      : !needsRenewal(current)) return current;
    return renewLocked(options, current);
  });
}

// Login already holds the same lock while it checks for a reusable session.
export async function renewLocked(
  { account, baseUrl, signIn, trace }: Renewal, current: Session
): Promise<Session | null> {
  if (baseUrl.replace(/\/+$/, "") !== WIZ_CONSUMER_URL || (current.retryAt ?? 0) > Date.now()) return null;

  const client = readWiZOAuthClient();
  const canRefresh = current.refreshToken && client && (current.refreshExpiresAt ?? Infinity) > Date.now();
  if (canRefresh) {
    let tokens: TokenSet | undefined;
    try {
      trace?.("Requested a WiZ token refresh.");
      tokens = await refreshWiZToken(client, current.refreshToken!);
    } catch (error) {
      if (!(error instanceof TokenRequestError && error.rejectedGrant)) {
        const retryAt = Math.max(Date.now() + 30_000, error instanceof TokenRequestError ? error.retryAt ?? 0 : 0);
        saveSession(account, baseUrl, { ...current, retryAt, retryReason: "temporary" });
        return null;
      }
    }
    if (tokens) {
      const renewed = sessionFromTokens(tokens, current);
      saveSession(account, baseUrl, renewed);
      return renewed;
    }
  } else if (current.refreshToken && !client) {
    return null;
  }

  // Keep the saved session on a rejection. A simultaneous caller must not start
  // another refresh or open a second browser, even if this sign-in is cancelled.
  saveSession(account, baseUrl, { ...current, retryAt: Date.now() + 30_000, retryReason: "rejected" });
  if (!signIn) return null;
  let replacement: TokenSet;
  try {
    trace?.("Started WiZ sign-in after session renewal failed.");
    replacement = await signIn();
  } catch (error) {
    saveSession(account, baseUrl, { ...current, retryAt: Date.now() + 30_000, retryReason: "rejected" });
    throw error;
  }
  const renewed = sessionFromTokens(replacement);
  saveSession(account, baseUrl, renewed);
  return renewed;
}
