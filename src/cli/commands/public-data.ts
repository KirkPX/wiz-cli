import { z } from "zod";
import { ConfigError, NetworkError, TimeoutError, UsageError } from "../../errors.js";
import { reporter } from "../output.js";

const statusOrigin = "https://status.wiz.world";
const sportsOrigin = "https://sportssync.wiz.world";
const deadline = 10_000;
const status = z.object({ appv2: z.record(z.string(), z.unknown()) }).passthrough();
const videos = z.object({ sections: z.array(z.unknown()), videos: z.array(z.unknown()) }).passthrough();
const modes = z.object({ light_modes: z.array(z.unknown()) }).passthrough();
const id = z.union([z.string(), z.number()]).nullish();
const season = z.object({ id, teams_url: z.string().nullish(), schedules_url: z.string().nullish() }).passthrough();
const sport = z.object({ id, seasons: z.array(season).nullish() }).passthrough();
const sports = z.object({ sports: z.array(sport) }).passthrough();
const language = z.enum(["en","zh_Hans","zh_Hant_HK","zh_Hant","fr","de","nl","it","id","pt_BR","pt","cs","ru","pl","es","ua","ko","ja","tr"]);
type Resource = "status" | "videos" | "light-modes" | "sports" | "games" | "teams";

async function getCatalog(url: URL): Promise<unknown> {
  const signal = AbortSignal.timeout(deadline);
  try {
    const response = await fetch(url, { headers: { Accept: "application/json" }, signal, redirect: "manual" });
    if (!response.ok) throw new ConfigError(`WiZ public data returned HTTP ${response.status}.`);
    return await response.json();
  } catch (cause) {
    if (signal.aborted) throw new TimeoutError({ operation: "WiZ public data", timeoutMs: deadline });
    if (cause instanceof ConfigError) throw cause;
    if (cause instanceof SyntaxError) throw new ConfigError("WiZ returned invalid JSON.");
    throw new NetworkError({ operation: "WiZ public data", host: url.host });
  }
}

function checked<T>(data: unknown, schema: z.ZodType<T>): T {
  const tested = schema.safeParse(data);
  if (!tested.success) throw new ConfigError("WiZ returned an unexpected public catalog.");
  return tested.data;
}

export async function publicData(kind: Resource, args: string[], opts: { json?: boolean }): Promise<void> {
  const r = reporter(opts);
  if (kind === "status" || kind === "videos" || kind === "light-modes") {
    const lang = language.safeParse(args[0] ?? "en");
    if (!lang.success) throw new UsageError("Choose a language supported by the WiZ light mode catalog.");
    const path = kind === "status" ? "info.json" : kind === "videos" ? "video_tutorial.json" : `library_light_modes/library_light_modes_${lang.data}.json`;
    const value = await getCatalog(new URL(`/pro/appv2/${path}`, statusOrigin));
    r.result(checked<unknown>(value, kind === "status" ? status : kind === "videos" ? videos : modes));
    return;
  }
  const catalog = checked(await getCatalog(new URL("/sports-sync/metadata.json", sportsOrigin)), sports);
  if (kind === "sports") {
    r.result(catalog);
    return;
  }
  const matches = catalog.sports.filter((entry) => entry.id != null && String(entry.id) === args[0])
    .flatMap((entry) => entry.seasons ?? []).filter((entry) => entry.id != null && String(entry.id) === args[1]);
  const listed = kind === "games" ? matches[0]?.schedules_url : matches[0]?.teams_url;
  if (matches.length !== 1 || !listed) throw new UsageError("WiZ has no unique catalog for that sport and season. Run wiz public-data sports.");
  const url = new URL(listed, sportsOrigin);
  if (url.origin !== sportsOrigin || url.search || url.hash || url.username || url.password || !url.pathname.startsWith("/sports-sync/")) {
    throw new ConfigError("WiZ returned an unexpected sports catalog address.");
  }
  const schema = kind === "games" ? z.object({ schedules: z.array(z.unknown()) }).passthrough()
    : z.object({ teams: z.array(z.unknown()) }).passthrough();
  r.result(checked<unknown>(await getCatalog(url), schema));
}
