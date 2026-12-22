import { createServer, type AddressInfo } from "node:net";
import { networkInterfaces } from "node:os";
import { expect, it, vi } from "vitest";
import { linkTarget } from "./link-target";
import { tailscaleDnsName } from "../tunnels/tailscale-funnel";

vi.mock("../mobile/mobile-network", () => ({
  currentHostname: () => "Desk",
  currentNetworkInterfaces: () => networkInterfaces(),
}));
vi.mock("../tunnels/tailscale-funnel", () => ({
  tailscaleDnsName: vi.fn(async () => "desk.network.ts.net."),
}));

const classify = (url: string) =>
  linkTarget(
    url,
    () => false,
    () => true,
  );

it("recognizes local names, wildcard, mapped loopback, interfaces and own tailnet without discovery", async () => {
  const local = Object.values(networkInterfaces())
    .flat()
    .find((entry) => entry && !entry.internal && entry.family === "IPv4")?.address;
  const server = createServer((socket) => socket.destroy());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    for (const name of [
      "localhost",
      "LOCALHOST.",
      "a.b.localhost.",
      "127.4.5.6",
      "[::1]",
      "[::ffff:127.0.0.1]",
      "0.0.0.0",
      "[::]",
      ...(local ? [local] : []),
      "desk",
      "Desk.local.",
      "desk.network.ts.net",
    ]) {
      expect(await classify("https://" + name + ":" + port), name).toEqual({
        kind: "tunnel",
        port,
        tls: true,
        listening: true,
      });
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  if (local) {
    const direct = createServer((socket) => socket.destroy());
    await new Promise<void>((resolve) => direct.listen(0, local, resolve));
    try {
      const directPort = (direct.address() as AddressInfo).port;
      expect(await classify("http://" + local + ":" + directPort)).toEqual({
        kind: "tunnel",
        port: directPort,
        address: local,
        tls: false,
        listening: true,
      });
    } finally {
      direct.close();
    }
  }
  expect(await classify("http://localhost:" + port)).toEqual({
    kind: "tunnel",
    port,
    tls: false,
    listening: false,
  });
});

it("distinguishes other computers, invalid URLs, own listeners and disabled access", async () => {
  for (const host of [
    "10.2.3.4",
    "other.local",
    "other.network.ts.net",
    "localhost.example",
    "example.org",
  ])
    expect(await classify("http://" + host)).toEqual({ kind: "external" });
  for (const url of [
    "invalid",
    "file:///test",
    "https://user:pass@localhost",
    "http://localhost:0",
  ])
    expect(await classify(url)).toEqual({ kind: "blocked", reason: "invalid" });
  expect(
    await linkTarget(
      "https://localhost",
      (port) => port === 443,
      () => true,
    ),
  ).toEqual({ kind: "blocked", reason: "own-port" });
  expect(
    await linkTarget(
      "http://localhost",
      () => false,
      () => false,
    ),
  ).toEqual({ kind: "blocked", reason: "disabled" });
  // Another computer's link never depends on this computer's setting.
  expect(
    await linkTarget(
      "http://10.2.3.4",
      () => false,
      () => false,
    ),
  ).toEqual({ kind: "external" });
});

it("bounds a stalled tailnet lookup", async () => {
  vi.mocked(tailscaleDnsName).mockImplementationOnce(() => new Promise(() => {}));
  vi.useFakeTimers();
  try {
    const answer = classify("http://other.ts.net");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await answer).toEqual({ kind: "external" });
  } finally {
    vi.useRealTimers();
  }
});
