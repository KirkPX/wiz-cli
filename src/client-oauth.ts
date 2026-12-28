import { z } from "zod";
import { LoginError, NetworkError, TimeoutError } from "./errors.js";
import { retryDelayMs } from "./client.js";
import { setTimeout as delay } from "node:timers/promises";

export const WIZ_CONSUMER_URL = "https://api.wiz.world";

const googleTokenUrl = "https://oauth2.googleapis.com/token";
const tokenResponse = z.object({
  access_token: z.string().min(1),
  // WiZ returns a refresh token on sign-in and on each refresh. Google's code
  // exchange here does not, so it is optional.
  refresh_token: z.string().min(1).optional(),
  expires_in: z.coerce.number().nonnegative().finite().optional(),
  refresh_expires_in: z.coerce.number().nonnegative().finite().optional(),
});
const timeoutMs = 15_000;

export type OAuthClient = { id: string; secret: string };
export type GoogleCode = { code: string; verifier: string; redirectUri: string };

/** A WiZ sign-in result. The refresh token renews the access token later. */
export type TokenSet = {
  accessToken: string;
  refreshToken: string | null;
  expiresAt?: number;
  refreshExpiresAt?: number;
};

export class TokenRequestError extends LoginError {
  constructor(operation: string, readonly status: number, readonly rejectedGrant: boolean, readonly retryAt?: number) {
    super(`${operation} was refused (HTTP ${status}).`,
      "Check that both app registrations are authorized for this flow, or use `wiz login --paste` with an existing WiZ token.");
  }
}

function tokenSet(result: z.infer<typeof tokenResponse>): TokenSet {
  const now = Date.now();
  return {
    accessToken: result.access_token,
    refreshToken: result.refresh_token ?? null,
    ...(result.expires_in !== undefined ? { expiresAt: now + result.expires_in * 1000 } : {}),
    ...(result.refresh_expires_in !== undefined ? { refreshExpiresAt: now + result.refresh_expires_in * 1000 } : {}),
  };
}

/** The WiZ OAuth app credentials, from the environment. null when either is unset. */
export function readWiZOAuthClient(env: NodeJS.ProcessEnv = process.env): OAuthClient | null {
  const id = env.WIZ_OAUTH_CLIENT_ID?.trim();
  const secret = env.WIZ_OAUTH_CLIENT_SECRET?.trim();
  return id && secret ? { id, secret } : null;
}

export async function exchangeGoogleCode(client: OAuthClient, result: GoogleCode): Promise<string> {
  const { access_token } = await requestToken("Google sign-in", googleTokenUrl, {
    grant_type: "authorization_code",
    client_id: client.id,
    client_secret: client.secret,
    code: result.code,
    redirect_uri: result.redirectUri,
    code_verifier: result.verifier,
  });
  return access_token;
}

export async function exchangeWiZToken(client: OAuthClient, scope: string, googleToken: string): Promise<TokenSet> {
  const credentials = [client.id, client.secret].map((value) =>
    new URLSearchParams([["", value]]).toString().slice(1)
  );
  const authorization = "Basic " + Buffer.from(credentials.join(":")).toString("base64");
  const result = await requestToken("WiZ Connected sign-in", new URL("/oauth/v2/token", WIZ_CONSUMER_URL).href, {
    grant_type: "google_v2",
    scope,
    token: googleToken,
  }, authorization);
  return tokenSet(result);
}

/**
 * Renew the access token with the refresh token. WiZ takes the app credentials
 * as body fields (not Basic auth) here, and rotates the refresh token: the reply
 * carries a new one, and the old one stops working. The caller must save it.
 */
export async function refreshWiZToken(client: OAuthClient, refreshToken: string): Promise<TokenSet> {
  const result = await requestToken("WiZ Connected token refresh", new URL("/oauth/v2/token", WIZ_CONSUMER_URL).href, {
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: client.id,
    client_secret: client.secret,
  });
  return tokenSet(result);
}

async function requestToken(
  operation: string,
  url: string,
  fields: Record<string, string>,
  authorization?: string
): Promise<z.infer<typeof tokenResponse>> {
  for (let attempt = 1; ; attempt++) {
    const result = await tokenAttempt(operation, url, fields, authorization, attempt);
    if (typeof result !== "number") return result;
    await delay(result);
  }
}

async function tokenAttempt(
  operation: string, url: string, fields: Record<string, string>, authorization: string | undefined, attempt: number
): Promise<z.infer<typeof tokenResponse> | number> {
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const response = await fetch(url, {
      method: "POST",
      body: new URLSearchParams(fields),
      headers: {
        Accept: "application/json",
        ...(authorization ? { Authorization: authorization } : {}),
      },
      redirect: "manual",
      signal,
    });
    if (!response.ok) {
      if (response.status === 429) {
        const wait = retryDelayMs(response, attempt, 1_000);
        await response.body?.cancel();
        if (attempt < 3 && wait <= 30_000) return wait;
        throw new TokenRequestError(operation, 429, false, Date.now() + wait);
      }
      // A token endpoint can echo credentials. Only inspect the error code.
      const body = await response.json().catch(() => null);
      const rejected = response.status === 401 || response.status === 403
        || (response.status === 400 && body?.error === "invalid_grant");
      throw new TokenRequestError(operation, response.status, rejected);
    }
    const result = tokenResponse.safeParse(await response.json());
    if (!result.success) {
      throw new LoginError(`${operation} did not return an access token.`);
    }
    return result.data;
  } catch (error) {
    if (signal.aborted) throw new TimeoutError({ operation, timeoutMs });
    if (error instanceof LoginError) throw error;
    if (error instanceof SyntaxError) {
      throw new LoginError(`${operation} returned an unreadable response.`);
    }
    // Keep the request and response out of diagnostics.
    throw new NetworkError({ operation, host: new URL(url).host });
  }
}
