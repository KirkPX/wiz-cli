import { afterEach, expect, it, vi } from "vitest";
import { applyScene, changeResource, cloudPilot, firmwareCloud, listResources } from "../src/cli/commands/cloud.js";
import { moveBulb } from "../src/cli/commands/bulb.js";

const opts = { baseUrl: "http://127.0.0.1:9", json: true, yes: true };
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("lists the requested home's rooms without printing its private key", async () => {
  vi.stubEnv("WIZ_API_KEY", "fixture-token");
  const output = vi.spyOn(console, "log").mockImplementation(() => {});
  const fetch = vi.fn(async () => Response.json({ success: true, data: {
    id: 8, udp_signing_key: "private-fixture", rooms: [{ id: 1, name: "Desk", home_id: 8 }],
  } }));
  vi.stubGlobal("fetch", fetch);
  await listResources("room", 8, opts);
  expect(output).toHaveBeenCalledWith(expect.stringContaining("Desk"));
  expect(output).not.toHaveBeenCalledWith(expect.stringContaining("private-fixture"));
});

it("guards home, room, group and move writes and sends the correct methods", async () => {
  vi.stubEnv("WIZ_API_KEY", "fixture-token");
  vi.spyOn(console, "log").mockImplementation(() => {});
  const fetch = vi.fn(async (_url: string, req: RequestInit) => Response.json({
    success: true, data: req.method === "DELETE" ? true : { id: 55, name: "Desk" },
  }));
  vi.stubGlobal("fetch", fetch);
  const mac = "00:11:22:33:44:55";
  await changeResource("home", "create", undefined, { ...opts, dryRun: true, data: '{"name":"Example"}' });
  await expect(changeResource("group", "delete", 12, { ...opts, readOnly: true })).rejects.toThrow("Read-only");
  await expect(moveBulb(55, { ...opts, mac })).rejects.toThrow("--room-id");
  expect(fetch).not.toHaveBeenCalled();

  await changeResource("home", "create", undefined, { ...opts, data: '{"name":"Example"}' });
  await changeResource("room", "update", 8, { ...opts, data: '{"name":"Study"}' });
  await changeResource("group", "delete", 12, opts);
  await moveBulb(55, { ...opts, mac, roomId: 8, groupId: 12 });
  expect(fetch.mock.calls.map(([url, req]) => [new URL(url).pathname, req.method, req.body])).toEqual([
    ["/api/v2/home", "POST", '{"name":"Example"}'],
    ["/api/v2/room/8", "PUT", '{"name":"Study"}'],
    ["/api/v2/group/12", "DELETE", undefined],
    ["/api/v2/light/55", "PUT", '{"room_id":8,"group_id":12}'],
  ]);
});

it("sends the vendor pilot fields to each cloud scope only after confirmation", async () => {
  vi.stubEnv("WIZ_API_KEY", "fixture-token");
  vi.spyOn(console, "log").mockImplementation(() => {});
  const fetch = vi.fn(async (_url: string, _req: RequestInit) => Response.json({ success: true, data: true }));
  vi.stubGlobal("fetch", fetch);
  const data = '{"state":true,"scene_id":4,"dimming":25}';
  await cloudPilot("home", 12, { ...opts, data, dryRun: true });
  await expect(cloudPilot("bulb", 12, { ...opts, data })).rejects.toThrow("--mac");
  expect(fetch).not.toHaveBeenCalled();
  for (const kind of ["bulb", "room", "group", "home"] as const) {
    await cloudPilot(kind, 12, { ...opts, data, ...(kind === "bulb" ? { mac: "00:11:22:33:44:55" } : {}) });
  }
  expect(fetch.mock.calls.map(([url, req]) => [new URL(url).pathname, req.method, req.body])).toEqual(
    ["light", "room", "group", "home"].map((kind) => [`/api/v2/${kind}/12/pilot`, "POST", data]),
  );
  expect(new Headers(fetch.mock.calls[0]?.[1].headers).get("WiZ-mac-address")).toBe("001122334455");
});

it("finds a named scene with a read and applies it only after confirmation", async () => {
  vi.stubEnv("WIZ_API_KEY", "fixture-token");
  vi.spyOn(console, "log").mockImplementation(() => {});
  const fetch = vi.fn(async (url: string, req: RequestInit) => Response.json({
    success: true, data: url.endsWith("/moments") ? [{ id: 5, name: "Daylight" }] : req.method === "POST",
  }));
  vi.stubGlobal("fetch", fetch);
  await applyScene("Daylight", { ...opts, homeId: 8, dryRun: true });
  await applyScene("Daylight", { ...opts, homeId: 8 });
  expect(fetch.mock.calls.map(([url, req]) => [new URL(url).pathname, req.method])).toEqual([
    ["/api/v2/home/8/moments", "GET"], ["/api/v2/home/8/moments", "GET"], ["/api/v2/moment/5", "POST"],
  ]);
});

it("uses the app's quick action, schedule and rhythm endpoints", async () => {
  vi.stubEnv("WIZ_API_KEY", "fixture-token");
  vi.spyOn(console, "log").mockImplementation(() => {});
  const fetch = vi.fn(async (_url: string, _req: RequestInit) => Response.json({ success: true, data: { id: 5 } }));
  vi.stubGlobal("fetch", fetch);
  const payload = { ...opts, data: '{"name":"Example","home_id":1}' };
  await changeResource("quick-action", "create", undefined, payload);
  await changeResource("schedule-group", "create", undefined, payload);
  await changeResource("schedule", "update", 2, payload);
  await changeResource("rhythm", "update", 3, payload);
  expect(fetch.mock.calls.map(([url, req]) => [new URL(url).pathname, req.method])).toEqual([
    ["/api/v2/room-quick-control", "POST"], ["/api/v2/schedule/group", "POST"],
    ["/api/v2/schedule/2", "PUT"], ["/api/v2/scheduled-preset/3", "PUT"],
  ]);
});

it("previews and sends the two WiZ cloud firmware operations", async () => {
  vi.stubEnv("WIZ_API_KEY", "fixture-token");
  vi.spyOn(console, "log").mockImplementation(() => {});
  const fetch = vi.fn(async (url: string, _req: RequestInit) => Response.json({
    success: true, data: url.endsWith("/ota") ? { id: 7 } : true,
  }));
  vi.stubGlobal("fetch", fetch);
  const mac = "00:11:22:33:44:55";
  await firmwareCloud(7, "ota", { ...opts, mac, dryRun: true });
  expect(fetch).not.toHaveBeenCalled();
  await firmwareCloud(7, "ota", { ...opts, mac });
  await firmwareCloud(7, "apply-update", opts);
  expect(fetch.mock.calls.map(([url, req]) => [new URL(url).pathname, req.method])).toEqual([
    ["/api/v2/light/7/ota", "POST"], ["/api/v2/light/7/apply-update", "POST"],
  ]);
});
