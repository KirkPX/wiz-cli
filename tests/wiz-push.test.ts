import { createSocket } from "node:dgram";
import { expect, it, vi } from "vitest";
import { collectUpdates } from "../src/client-push.js";
import { watchCommand } from "../src/cli/commands/watch.js";

const host = "127.0.0.1";
const mac = "00:11:22:33:44:55";
const listenerMac = "02:11:22:33:44:55";

it("registers, accepts only the selected bulb, acknowledges its state, and unregisters", async () => {
  const socket = createSocket("udp4");
  const abort = new AbortController();
  const sent: unknown[] = [];
  let finish!: () => void;
  const stopped = new Promise<void>((resolve) => { finish = resolve; });
  socket.on("message", (packet, sender) => {
    const data = JSON.parse(packet.toString());
    sent.push(data);
    if (data.method === "registration" && data.params.register) {
      const send = (method: string, params: object) =>
        socket.send(JSON.stringify({ method, params, id: 7 }), sender.port, sender.address);
      send("syncPilot", { mac: "00:11:22:33:44:66", state: false });
      send("spaceSenseTelemetryReport", { mac, counter: 12, report: "0123" });
      send("syncPilot", { mac, state: true, dimming: 50, secret: "ignore" });
    } else if (data.method === "syncPilot") {
      abort.abort();
    } else if (data.method === "registration") {
      finish();
    }
  });
  await new Promise<void>((resolve) => socket.bind(0, host, resolve));
  try {
    const updates = await collectUpdates({
      address: host, source: host, mac, listenerMac,
      waitMs: 500, listenerPort: 0, devicePort: socket.address().port,
    }, abort.signal);
    await stopped;
    expect(updates).toHaveLength(2);
    expect(updates[0]).toMatchObject({ telemetry: { counter: 12, report: "0123" } });
    expect(updates[1]).toMatchObject({ method: "syncPilot", pilot: { mac, state: true, dimming: 50 } });
    expect(JSON.stringify(updates)).not.toContain("ignore");
    expect(sent).toEqual([
      { method: "registration", params: { register: true, phoneMac: "021122334455", phoneIp: host, id: "1" } },
      { method: "syncPilot", env: "pro", id: 7, result: { mac: "021122334455" } },
      { method: "registration", params: { register: false, phoneMac: "021122334455", phoneIp: host, id: "1" } },
    ]);
  } finally {
    socket.close();
  }
});

it("previews a watch and refuses it in read-only mode", async () => {
  const output = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    const opts = { mac, listenerMac, source: host, yes: true, json: true };
    await watchCommand(host, { ...opts, dryRun: true });
    await expect(watchCommand(host, { ...opts, readOnly: true })).rejects.toThrow("Read-only");
    expect(JSON.parse(output.mock.calls[0]![0])).toMatchObject({ dryRun: true, changed: false });
  } finally {
    output.mockRestore();
  }
});
