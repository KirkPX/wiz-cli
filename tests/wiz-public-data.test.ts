import { afterEach, expect, it, vi } from "vitest";
import { publicData } from "../src/cli/commands/public-data.js";

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it.each([
  ["status", [], "/pro/appv2/info.json", { appv2: {} }],
  ["videos", [], "/pro/appv2/video_tutorial.json", { sections: [], videos: [] }],
  ["light-modes", ["fr"], "/pro/appv2/library_light_modes/library_light_modes_fr.json", { light_modes: [] }],
  ["sports", [], "/sports-sync/metadata.json", { sports: [{ id: 1 }] }],
] as const)("checks the public %s schema without sending account credentials", async (kind, args, path, result) => {
  const http = vi.fn(async (_url: URL, _opts: RequestInit) => Response.json(result));
  vi.stubGlobal("fetch", http);
  const output = vi.spyOn(console, "log").mockImplementation(() => {});
  await publicData(kind, [...args], { json: true });
  expect(http.mock.calls[0]![0].pathname).toBe(path);
  expect(http.mock.calls[0]![1].headers).toEqual({ Accept: "application/json" });
  expect(JSON.parse(output.mock.calls[0]![0])).toEqual(result);
});

it.each([
  ["games", "schedules_url", "schedules"],
  ["teams", "teams_url", "teams"],
] as const)("reads %s from the selected season on the WiZ public host", async (kind, field, key) => {
  const http = vi.fn(async (url: URL) => Response.json(url.pathname.endsWith("metadata.json")
    ? { sports: [{ id: 1, seasons: [{ id: 2, [field]: "/sports-sync/season.json" }] }] }
    : { [key]: [] }));
  vi.stubGlobal("fetch", http);
  vi.spyOn(console, "log").mockImplementation(() => {});
  await publicData(kind, ["1", "2"], { json: true });
  expect(http.mock.calls.map(([url]) => url.href)).toEqual([
    "https://sportssync.wiz.world/sports-sync/metadata.json",
    "https://sportssync.wiz.world/sports-sync/season.json",
  ]);
});

it("refuses an unexpected catalog host before it can send a request", async () => {
  const http = vi.fn(async () => Response.json({
    sports: [{ id: 1, seasons: [{ id: 2, schedules_url: "https://example.invalid/sports-sync/season.json" }] }],
  }));
  vi.stubGlobal("fetch", http);
  await expect(publicData("games", ["1", "2"], { json: true })).rejects.toThrow("unexpected sports catalog address");
  expect(http).toHaveBeenCalledOnce();
});
