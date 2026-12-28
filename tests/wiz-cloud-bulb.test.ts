import { afterEach, expect, it, vi } from "vitest";
import { registerBulb, removeBulb, updateBulb } from "../src/cli/commands/bulb.js";
import { powerCommand } from "../src/cli/commands/devices.js";
import { WiZLocalClient } from "../src/client-local.js";

const mac = "00:11:22:33:44:55";
const target = { id: 55, mac };
const registration = { homeId: 8, roomId: 9, address: "192.168.2.2", name: "Desk bulb" };
const opts = { baseUrl: "http://127.0.0.1:9", json: true };

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("previews registration, rename and removal without contacting WiZ", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  vi.spyOn(console, "log").mockImplementation(() => {});
  const preview = { ...opts, dryRun: true, yes: true };
  await registerBulb(mac, { ...preview, ...registration });
  await updateBulb(target, { name: "New name" }, preview);
  await removeBulb(target, preview);
  await expect(removeBulb(target, { ...opts, readOnly: true, yes: true })).rejects.toThrow("Read-only");
  expect(fetch).not.toHaveBeenCalled();
});

it("sends the WiZ device paths, payloads and MAC header only after confirmation", async () => {
  vi.stubEnv("WIZ_API_KEY", "fixture-token");
  vi.spyOn(console, "log").mockImplementation(() => {});
  const fetch = vi.fn(async (_url: string, request: RequestInit) => Response.json({
    success: true, data: request.method === "DELETE" ? true : { id: 55, name: "Desk bulb", secret: "ignored" },
  }));
  vi.stubGlobal("fetch", fetch);
  const confirmed = { ...opts, yes: true };

  await registerBulb(mac, { ...confirmed, ...registration });
  await updateBulb(target, { name: "New name" }, confirmed);
  await removeBulb(target, confirmed);

  const requests = fetch.mock.calls.map(([url, req]) => ({
    path: new URL(url).pathname, method: req.method, mac: new Headers(req.headers).get("WiZ-mac-address"),
    data: req.body ? JSON.parse(String(req.body)) : null,
  }));
  expect(requests).toEqual([
    { path: "/api/v2/light", method: "POST", mac: null,
      data: { mac_address: "001122334455", ip: registration.address, name: registration.name, home_id: 8, room_id: 9 } },
    { path: "/api/v2/light/55", method: "PUT", mac: "001122334455", data: { name: "New name" } },
    { path: "/api/v2/light/55", method: "DELETE", mac: "001122334455", data: null },
  ]);
});

it("uses the cloud for a named bulb with no local reply and previews without a cloud write", async () => {
  vi.stubEnv("WIZ_API_KEY", "fixture-token");
  vi.spyOn(console, "log").mockImplementation(() => {});
  const fetch = vi.fn(async (url: string, req: RequestInit) => {
    if (new URL(url).pathname === "/api/v2/user/me") {
      return Response.json({ success: true, data: { id: 1, homes: [{ id: 8, lights: [
        { id: target.id, mac_address: mac, name: "Desk bulb", connection_status: true },
      ] }] } });
    }
    return Response.json({ success: true, data: req.method === "POST" });
  });
  vi.stubGlobal("fetch", fetch);
  const local = new WiZLocalClient({ interfaces: () => [] });
  await powerCommand("Desk bulb", "on", { ...opts, dryRun: true, yes: true }, local);
  expect(fetch.mock.calls.map(([, request]) => request.method)).toEqual(["GET"]);
  await powerCommand("Desk bulb", "off", { ...opts, yes: true }, local);
  expect(fetch.mock.calls.map(([url, req]) => [new URL(url).pathname, req.method, req.body])).toEqual([
    ["/api/v2/user/me", "GET", undefined], ["/api/v2/user/me", "GET", undefined],
    ["/api/v2/light/55/pilot", "POST", '{"state":false}'],
  ]);
});
