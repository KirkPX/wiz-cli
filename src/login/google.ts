import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { exchangeGoogleCode, exchangeWiZToken, type GoogleCode, type OAuthClient, type TokenSet } from "../client-oauth.js";
import { InterruptedError, LoginError } from "../errors.js";
import { openBrowser } from "./browser.js";

const address = "127.0.0.1";
const callbackPath = "/oauth/google";
const timeoutMs = 5 * 60_000;

type GoogleLoginConfig = { google: OAuthClient; wiz: OAuthClient; scope: string };

const requiredSettings = [
  "WIZ_GOOGLE_CLIENT_ID", "WIZ_GOOGLE_CLIENT_SECRET", "WIZ_OAUTH_CLIENT_ID",
  "WIZ_OAUTH_CLIENT_SECRET", "WIZ_OAUTH_SCOPE",
] as const;

export function googleLoginConfigured(): boolean {
  return requiredSettings.every((name) => Boolean(process.env[name]?.trim()));
}

function readGoogleLoginConfig(): GoogleLoginConfig {
  function required(name: typeof requiredSettings[number]): string {
    const value = process.env[name]?.trim();
    if (!value) {
      throw new LoginError(`Google sign-in needs ${name}.`,
        "See the Google setup in the README, or run `wiz login --paste` with an existing WiZ Connected token.");
    }
    return value;
  }

  return {
    google: { id: required("WIZ_GOOGLE_CLIENT_ID"), secret: required("WIZ_GOOGLE_CLIENT_SECRET") },
    wiz: { id: required("WIZ_OAUTH_CLIENT_ID"), secret: required("WIZ_OAUTH_CLIENT_SECRET") },
    scope: required("WIZ_OAUTH_SCOPE"),
  };
}

export async function googleLogin(notify: (message: string) => void): Promise<TokenSet> {
  const { google, wiz, scope } = readGoogleLoginConfig();
  const result = await receiveGoogleCode(google.id, notify);
  const googleToken = await exchangeGoogleCode(google, result);
  return await exchangeWiZToken(wiz, scope, googleToken);
}

export async function receiveGoogleCode(
  clientId: string,
  notify: (message: string) => void,
  waitMs = timeoutMs
): Promise<GoogleCode> {
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");

  return await new Promise<GoogleCode>((resolve, reject) => {
    let redirectUri: string;
    let settled = false;
    const timer = setTimeout(() => finish(new LoginError("Google sign-in timed out.")), waitMs);

    function cancel(): void {
      finish(new InterruptedError());
    }

    function finish(outcome: GoogleCode | Error): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      process.removeListener("SIGINT", cancel);
      server.close();
      server.closeIdleConnections();
      const drain = setTimeout(() => server.closeAllConnections(), 300);
      drain.unref();
      if (outcome instanceof Error) reject(outcome);
      else resolve(outcome);
    }

    const server = createServer((request, response) => {
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("Referrer-Policy", "no-referrer");
      response.setHeader("Content-Type", "text/plain; charset=utf-8");
      const local = server.address();
      const host = typeof local === "object" && local ? `${address}:${local.port}` : "";
      if (request.method !== "GET" || request.headers.host !== host || !request.url?.startsWith("/")) {
        response.writeHead(400).end("Invalid sign-in request.");
        return;
      }

      const url = new URL(`http://${host}${request.url}`);
      if (url.pathname === "/") {
        const googleUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
        googleUrl.search = new URLSearchParams({
          client_id: clientId,
          redirect_uri: redirectUri,
          response_type: "code",
          scope: "email",
          state,
          code_challenge: challenge,
          code_challenge_method: "S256",
          prompt: "select_account",
        }).toString();
        response.writeHead(302, { Location: googleUrl.href }).end();
        return;
      }

      if (url.pathname !== callbackPath) {
        response.writeHead(404).end("Page not found.");
        return;
      }

      const states = url.searchParams.getAll("state");
      if (settled || states.length !== 1 || states[0] !== state) {
        response.writeHead(403).end("This response did not match the sign-in request.");
        return;
      }

      if (url.searchParams.has("error")) {
        response.writeHead(400).end("Google sign-in did not complete. Check your terminal.");
        finish(new LoginError("Google sign-in did not complete.", "Run `wiz login --google` to try again."));
        return;
      }

      const codes = url.searchParams.getAll("code");
      if (codes.length !== 1 || !codes[0]) {
        response.writeHead(400).end("Google did not return an authorization code.");
        return;
      }

      response.writeHead(200).end("Google authorization received. See your terminal for the WiZ sign-in result.");
      finish({ code: codes[0], verifier, redirectUri });
    });

    server.once("error", () => finish(new LoginError("Could not start the local Google sign-in listener.",
      "Try again, or run `wiz login --paste` with an existing WiZ Connected token.")));
    process.once("SIGINT", cancel);
    server.listen(0, address, () => {
      const local = server.address();
      if (!local || typeof local === "string") {
        finish(new LoginError("Could not start the local Google sign-in listener."));
        return;
      }
      const localUrl = `http://${address}:${local.port}`;
      redirectUri = `${localUrl}${callbackPath}`;
      notify(openBrowser(localUrl) ? "Opened Google sign-in in your browser."
        : `Open ${localUrl} in a browser on this computer to sign in with Google.`);
    });
  });
}
