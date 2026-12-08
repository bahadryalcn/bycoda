import { afterEach, expect, it } from "vitest";
import { createSocket, type Socket } from "node:dgram";
import type { DesktopAccessStatus } from "../security/desktop-tls";
import {
  discoveryOs,
  discoveryReply,
  isDiscoverySource,
  LAN_DISCOVERY_MAX_REPLY_BYTES,
  LAN_DISCOVERY_PROBE,
  LanDiscovery,
} from "./lan-discovery";

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const ready: DesktopAccessStatus = {
  enabled: true,
  state: "ready",
  caPin: "sha256/cert",
  caGeneration: 1,
  lan: { address: "192.168.1.20", port: 3778, endpoint: "https://192.168.1.20:3778" },
  tailscale: { address: "100.100.1.2", port: 3779, endpoint: "https://100.100.1.2:3779" },
};
const identity = { environmentId: "env-1", machineName: "Studio" };

it("replies with public desktop access facts only and never leaks pins or secrets", () => {
  const reply = JSON.parse(discoveryReply(ready, identity, "darwin")!.toString("utf8"));
  expect(reply).toEqual({
    v: 1,
    environmentId: "env-1",
    name: "Studio",
    os: "macos",
    lanIp: "192.168.1.20",
    lanPort: 3778,
    tailscaleIp: "100.100.1.2",
    tailscalePort: 3779,
  });
  expect(reply.caPin).toBeUndefined();
  expect(discoveryReply({ enabled: false, state: "disabled" }, identity)).toBeUndefined();
  expect(
    discoveryReply({ enabled: true, state: "unavailable", reason: "none" }, identity),
  ).toBeUndefined();
  const long = discoveryReply(ready, { environmentId: "env-1", machineName: "x".repeat(5000) })!;
  expect(long.length).toBeLessThanOrEqual(LAN_DISCOVERY_MAX_REPLY_BYTES);
});

it("answers only home-network and loopback senders", () => {
  expect(isDiscoverySource("192.168.1.5")).toBe(true);
  expect(isDiscoverySource("10.1.2.3")).toBe(true);
  expect(isDiscoverySource("172.20.0.1")).toBe(true);
  expect(isDiscoverySource("127.0.0.1")).toBe(true);
  expect(isDiscoverySource("100.64.1.1")).toBe(false);
  expect(isDiscoverySource("8.8.8.8")).toBe(false);
  expect(isDiscoverySource("172.32.0.1")).toBe(false);
  expect(discoveryOs("win32")).toBe("windows");
  expect(discoveryOs("linux")).toBe("linux");
});

async function responder(status: () => Promise<DesktopAccessStatus>) {
  const discovery = new LanDiscovery({
    ...identity,
    status,
    port: 0,
    bindAddress: "127.0.0.1",
    interfaceAddresses: () => [],
    now: () => 1_000,
  });
  cleanups.push(() => discovery.close());
  await discovery.start();
  return discovery;
}
async function client(): Promise<{ socket: Socket; replies: string[] }> {
  const socket = createSocket("udp4");
  const replies: string[] = [];
  socket.on("message", (message) => replies.push(message.toString("utf8")));
  await new Promise<void>((done) => socket.bind(0, "127.0.0.1", done));
  cleanups.push(() => new Promise<void>((done) => socket.close(() => done())));
  return { socket, replies };
}
const settle = () => new Promise((done) => setTimeout(done, 300));

it("answers a probe over UDP and rate-limits each sender", async () => {
  const discovery = await responder(async () => ready);
  const port = discovery.port()!;
  const { socket, replies } = await client();
  socket.send("not a probe", port, "127.0.0.1");
  for (let index = 0; index < 10; index++) socket.send(LAN_DISCOVERY_PROBE, port, "127.0.0.1");
  await settle();
  expect(replies).toHaveLength(5);
  const reply = JSON.parse(replies[0]);
  expect(reply).toMatchObject({
    v: 1,
    environmentId: "env-1",
    lanIp: "192.168.1.20",
    lanPort: 3778,
  });
  expect(reply.caPin).toBeUndefined();
  expect(replies[0]).not.toMatch(/token|ticket|secret|key|caPin/i);
});

it("stays silent while desktop access is off and closes its socket when turned off", async () => {
  let status: DesktopAccessStatus = { enabled: false, state: "disabled" };
  const discovery = await responder(async () => status);
  const port = discovery.port()!;
  const { socket, replies } = await client();
  socket.send(LAN_DISCOVERY_PROBE, port, "127.0.0.1");
  await settle();
  expect(replies).toEqual([]);
  status = ready;
  await discovery.setEnabled(false);
  expect(discovery.port()).toBeUndefined();
});

it("leaves discovery off without failing when the port cannot be bound", async () => {
  const discovery = new LanDiscovery({
    ...identity,
    status: async () => ready,
    port: 0,
    bindAddress: "203.0.113.1",
    interfaceAddresses: () => [],
  });
  cleanups.push(() => discovery.close());
  await expect(discovery.start()).resolves.toBeUndefined();
  expect(discovery.port()).toBeUndefined();
});
