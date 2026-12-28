import { ApiClient, type RetryInfo } from "../client.js";
import { WIZ_CONSUMER_URL } from "../client-oauth.js";
import { resolveConfig } from "../config.js";
import { LoginError } from "../errors.js";
import { googleLogin, googleLoginConfigured } from "../login/google.js";
import { loadSession, needsRenewal } from "../session.js";
import { renewSession } from "../session-renewal.js";
import { isReadOnly, requireApiKey, type GuardOptions } from "./guardrails.js";
import { reporter, type Reporter } from "./output.js";

let signInStarted = false;

/** The cloud client a command uses. Local device commands need no cloud session. */
export function createClient(
  opts: GuardOptions & { account?: string; baseUrl?: string; verbose?: boolean; interactiveSignIn?: boolean } = {}
): ApiClient {
  const cfg = resolveConfig({ account: opts.account, baseUrl: opts.baseUrl });
  requireApiKey(cfg.apiKey);
  const r = reporter(opts);
  const trace = opts.verbose ? (message: string) => r.warn(message) : undefined;
  const saved = !process.env.WIZ_API_KEY;
  const managed = saved && cfg.baseUrl.replace(/\/+$/, "") === WIZ_CONSUMER_URL;
  const interactive = opts.interactiveSignIn !== false && !opts.json && !opts.dryRun && !isReadOnly(opts)
    && process.stdout.isTTY && process.stdin.isTTY && !process.env.WIZ_CLI_NO_BROWSER && googleLoginConfigured();
  let reportedReuse = false;
  const renewal = {
    account: cfg.account, baseUrl: cfg.baseUrl, trace,
    signIn: interactive ? async () => {
      if (signInStarted) throw new LoginError("WiZ sign-in already ran for this command.");
      signInStarted = true;
      return googleLogin((message) => r.warn(message));
    } : undefined,
  };
  return new ApiClient({
    baseUrl: cfg.baseUrl,
    apiKey: cfg.apiKey,
    timeoutMs: cfg.timeoutMs,
    onRetry: (info) => reportRetry(r, info),
    prepareAuth: saved ? async () => {
      const session = loadSession(cfg.account, cfg.baseUrl);
      if (!session) throw new LoginError("The saved WiZ session was cleared. Run `wiz login`.");
      if (managed && needsRenewal(session)) {
        const renewed = await renewSession(renewal);
        if (renewed) return renewed.accessToken;
        throw new LoginError("The WiZ session expired and could not be renewed.",
          "If the service is available, run `wiz login --force` to sign in again.");
      }
      if (!reportedReuse) trace?.("Using the saved WiZ session.");
      reportedReuse = true;
      return session.accessToken;
    } : undefined,
    refreshAuth: managed ? async (key) => (await renewSession(renewal, key))?.accessToken ?? null : undefined,
  });
}

function reportRetry(r: Reporter, info: RetryInfo): void {
  const seconds = Math.ceil(info.delayMs / 1000);
  r.note(
    `The service answered ${info.status} for ${info.operation}. Retrying in ${seconds}s (${info.attempt + 1}/${info.maxRetries}).`
  );
}
