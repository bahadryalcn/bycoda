import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Set by a test to replace the adapters below; undefined keeps them. */
const net = vi.hoisted(() => ({
  value: undefined as Record<string, unknown[]> | undefined,
  /** Adapter reads the OS was asked for. */
  reads: 0,
  /** The address the default route leaves from. */
  route: undefined as string | undefined,
}));
vi.mock("node:dgram", async (original) => ({
  ...(await original<typeof import("node:dgram")>()),
  createSocket: () => ({
    on: () => {},
    connect: (_port: number, _host: string, done: () => void) => queueMicrotask(done),
    address: () => ({ address: net.route }),
    close: () => {},
  }),
}));
vi.mock("node:os", async (original) => ({
  ...(await original<typeof import("node:os")>()),
  networkInterfaces: () => {
    net.reads++;
    return (
      net.value ?? {
        Tailscale: [
          // Tailscale on Windows reports its address as a /32.
          { address: "100.97.82.0", netmask: "255.255.255.255", family: "IPv4", internal: false },
          { address: "fd7a:115c:a1e0::1", family: "IPv6", internal: false },
        ],
        Ethernet: [{ address: "192.168.2.145", family: "IPv4", internal: false }],
        "Ethernet 6": [
          { address: "10.216.60.21", netmask: "255.255.255.255", family: "IPv4", internal: false },
        ],
        "Ethernet 5": [
          { address: "192.168.95.2", netmask: "255.255.255.0", family: "IPv4", internal: false },
        ],
        Public: [{ address: "203.0.113.7", family: "IPv4", internal: false }],
        "Loopback Pseudo-Interface 1": [{ address: "127.0.0.1", family: "IPv4", internal: true }],
        Cgnat: [{ address: "100.128.0.1", family: "IPv4", internal: false }],
        "vEthernet (Default Switch)": [
          { address: "192.168.96.1", family: "IPv4", internal: false },
        ],
        "vEthernet (WSL)": [{ address: "172.20.1.1", family: "IPv4", internal: false }],
        "br-3f2a9c1b7d4e": [
          { address: "172.18.0.1", netmask: "255.255.0.0", family: "IPv4", internal: false },
        ],
        virbr0: [
          { address: "192.168.122.1", netmask: "255.255.255.0", family: "IPv4", internal: false },
        ],
        vmnet8: [
          { address: "172.16.12.1", netmask: "255.255.255.0", family: "IPv4", internal: false },
        ],
      }
    );
  },
}));

const { reachableAddresses, localMobileAddresses, tailnetMobileAddresses, MobileLanAccess } =
  await import("./mobile-lan");
const { createLanIdentity } = await import("./mobile-lan-crypto");
const { invalidateNetworkInterfaces } = await import("./mobile-network");
// oxlint-disable-next-line no-restricted-imports -- reads the mocked adapters this file defines
import { networkInterfaces } from "node:os";

describe("reachableAddresses", () => {
  it("reports home-network then Tailscale IPv4 addresses, never public or loopback ones", () => {
    expect(reachableAddresses()).toEqual(["192.168.2.145", "192.168.95.2", "100.97.82.0"]);
  });
  it("excludes point-to-point VPNs and orders the default-route interface first", () => {
    expect(localMobileAddresses(networkInterfaces(), "192.168.95.2")).toEqual([
      "192.168.95.2",
      "192.168.2.145",
    ]);
    expect(reachableAddresses(networkInterfaces(), "192.168.95.2")).toEqual([
      "192.168.95.2",
      "192.168.2.145",
      "100.97.82.0",
    ]);
  });
  it("keeps a named Linux bridge such as br-lan, dropping only Docker's br-<id> networks", () => {
    expect(
      localMobileAddresses(
        {
          "br-lan": [
            { address: "192.168.1.20", netmask: "255.255.255.0", family: "IPv4", internal: false },
          ],
          "br-3f2a9c1b7d4e": [
            { address: "172.18.0.1", netmask: "255.255.0.0", family: "IPv4", internal: false },
          ],
        } as unknown as ReturnType<typeof networkInterfaces>,
        undefined,
      ),
    ).toEqual(["192.168.1.20"]);
  });
  it("offers the tailnet listener only this machine's Tailscale addresses", async () => {
    expect(tailnetMobileAddresses()).toEqual(["100.97.82.0"]);
    const access = new MobileLanAccess(
      "missing-mobile-tailnet-fixture/state.json",
      "pc",
      () => 3776,
      tailnetMobileAddresses,
      undefined,
      undefined,
      "tailscale",
    );
    try {
      expect(await access.status()).toMatchObject({
        mode: "tailscale",
        state: "setup-required",
        addresses: ["100.97.82.0"],
      });
      // A home-network address is never bound by the tailnet listener.
      expect(await access.enable("192.168.2.145")).toMatchObject({ mode: "tailscale" });
      expect((await access.status()).endpoint).toBeUndefined();
    } finally {
      await access.close();
    }
  });
  it("includes interface labels in status without binding a listener", async () => {
    const access = new MobileLanAccess(
      "missing-mobile-address-fixture/state.json",
      "pc",
      () => 3776,
      () => localMobileAddresses(networkInterfaces(), "192.168.2.145"),
    );
    try {
      expect(await access.status()).toMatchObject({
        state: "setup-required",
        addressInterfaces: { "192.168.2.145": "Ethernet", "192.168.95.2": "Ethernet 5" },
      });
    } finally {
      await access.close();
    }
  });

  it("leaves out virtual adapters another computer cannot reach", () => {
    expect(reachableAddresses()).not.toContain("192.168.96.1");
    expect(reachableAddresses()).not.toContain("172.20.1.1");
    // #1852: Linux and macOS container and VM bridges.
    for (const bridge of ["172.18.0.1", "192.168.122.1", "172.16.12.1"])
      expect(reachableAddresses()).not.toContain(bridge);
  });
});

describe("listeners follow this computer's addresses", () => {
  const cleanups: Array<() => Promise<unknown>> = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
    net.value = undefined;
    net.route = undefined;
    invalidateNetworkInterfaces();
    vi.restoreAllMocks();
  });

  const entry = (address: string, netmask = "255.255.255.0") => [
    { address, netmask, family: "IPv4", internal: false },
  ];
  const tailnet = (address: string) => entry(address, "255.255.255.255");
  const adapters = (value: Record<string, unknown[]>) => {
    net.value = value;
    invalidateNetworkInterfaces();
  };
  /** Every bind the listener asked for, as `address:port`. */
  function fakeGateways() {
    const bindings: string[] = [];
    const make = () => {
      const server = createServer();
      let bound: { address: string; port: number; family: string } | null = null;
      vi.spyOn(server, "listen").mockImplementation((...args: unknown[]) => {
        bound = { address: args[1] as string, port: args[0] as number, family: "IPv4" };
        bindings.push(`${bound.address}:${bound.port}`);
        (args.at(-1) as () => void)();
        return server;
      });
      vi.spyOn(server, "address").mockImplementation(() => bound);
      vi.spyOn(server, "close").mockImplementation((done) => {
        bound = null;
        done?.();
        return server;
      });
      return server;
    };
    return { bindings, make };
  }
  async function listener(
    mode: "lan" | "tailscale",
    saved?: Record<string, unknown>,
    inUse?: () => Promise<boolean>,
    addresses = mode === "tailscale"
      ? () => tailnetMobileAddresses()
      : () => localMobileAddresses(),
  ) {
    const directory = await mkdtemp(join(tmpdir(), "mobile-lan-follow-"));
    const file = join(directory, "state.json");
    if (saved)
      await writeFile(file, JSON.stringify({ key: createLanIdentity().encoded, ...saved }));
    const gateways = fakeGateways();
    const access = new MobileLanAccess(
      file,
      "pc",
      () => 3776,
      addresses,
      gateways.make,
      undefined,
      mode,
      inUse,
    );
    cleanups.push(async () => {
      await access.close();
      await rm(directory, { recursive: true, force: true });
    });
    const status = () => access.status({ includeNetworkHint: false });
    /** `count` address polls, without waiting for the 5 s timer. */
    const poll = async (count = 1) => {
      for (let index = 0; index < count; index++) await access.refresh();
    };
    const read = async () => JSON.parse(await readFile(file, "utf8"));
    return { access, status, poll, read, bindings: gateways.bindings };
  }
  const savedTailnet = {
    enabled: true,
    address: "100.97.82.1",
    interfaceName: "utun4",
    port: 27854,
  };

  it("keeps the tailnet listener through a utun rename", async () => {
    adapters({ utun4: tailnet("100.97.82.1") });
    const f = await listener("tailscale", savedTailnet);
    await f.access.start();
    adapters({ utun6: tailnet("100.97.82.1") });
    await f.poll(4);
    expect(await f.status()).toMatchObject({
      state: "ready",
      endpoint: "http://100.97.82.1:27854",
    });
  });

  it("binds when Tailscale starts after the Host under another interface name", async () => {
    adapters({});
    const f = await listener("tailscale", savedTailnet);
    await f.access.start();
    adapters({ utun6: tailnet("100.97.82.1") });
    await f.poll();
    expect(await f.status()).toMatchObject({
      state: "ready",
      endpoint: "http://100.97.82.1:27854",
    });
  });

  it("moves from an unplugged cable to Wi-Fi on the same port, after a few polls", async () => {
    adapters({ Ethernet: entry("192.168.2.108") });
    const f = await listener("lan", {
      enabled: true,
      address: "192.168.2.108",
      interfaceName: "Ethernet",
      port: 27854,
    });
    await f.access.start();
    adapters({ "Wi-Fi": entry("192.168.2.77"), Public: entry("203.0.113.7") });
    await f.poll(2);
    expect(f.bindings).toEqual(["192.168.2.108:27854"]);
    await f.poll();
    expect(await f.status()).toMatchObject({
      state: "ready",
      endpoint: "http://192.168.2.77:27854",
    });
  });

  it("closes rather than bind a public address", async () => {
    adapters({ Ethernet: entry("192.168.2.108") });
    const f = await listener("lan", { enabled: true, address: "192.168.2.108", port: 27854 });
    await f.access.start();
    adapters({ Ethernet: entry("203.0.113.7") });
    await f.poll(4);
    expect(await f.status()).toMatchObject({ state: "unavailable" });
    expect(f.bindings).toEqual(["192.168.2.108:27854"]);
  });

  it("follows an account switch to another tailnet address and back on the same port", async () => {
    adapters({ Tailscale: tailnet("100.110.53.9") });
    const f = await listener("tailscale", {
      enabled: true,
      address: "100.110.53.9",
      interfaceName: "Tailscale",
      port: 27854,
    });
    await f.access.start();
    adapters({ Tailscale: tailnet("100.125.160.88") });
    await f.poll();
    adapters({ Tailscale: tailnet("100.110.53.9") });
    await f.poll();
    expect(f.bindings).toEqual([
      "100.110.53.9:27854",
      "100.125.160.88:27854",
      "100.110.53.9:27854",
    ]);
    expect(await f.status()).toMatchObject({ state: "ready" });
  });

  it("turns the tailnet listener on by itself once phone access is in use", async () => {
    adapters({});
    let used = false;
    const f = await listener("tailscale", undefined, async () => used);
    await f.access.start();
    adapters({ Tailscale: tailnet("100.97.82.1") });
    await f.poll();
    expect(f.bindings).toEqual([]);
    used = true;
    await f.poll();
    expect(await f.status()).toMatchObject({ state: "ready" });
    expect(await f.read()).toMatchObject({ enabled: true, automatic: true });
    // No longer in use: the listener the owner never asked for goes away again.
    used = false;
    await f.poll();
    expect((await f.status()).endpoint).toBeUndefined();
  });

  it("keeps a saved off closed although phone access is in use", async () => {
    adapters({ Tailscale: tailnet("100.97.82.1") });
    const f = await listener("tailscale", { enabled: false }, async () => true);
    await f.access.start();
    await f.poll(2);
    expect(f.bindings).toEqual([]);
  });

  it("records an off chosen before the listener ever ran", async () => {
    adapters({});
    const f = await listener("tailscale", undefined, async () => true);
    await f.access.disable();
    adapters({ Tailscale: tailnet("100.97.82.1") });
    await f.access.start();
    await f.poll(2);
    expect(f.bindings).toEqual([]);
    expect(await f.read()).toMatchObject({ enabled: false });
  });

  it("remembers an explicit on, chosen while automatic or while Tailscale is away", async () => {
    adapters({ Tailscale: tailnet("100.97.82.1") });
    let used = true;
    const running = await listener("tailscale", undefined, async () => used);
    await running.access.start();
    await running.access.enable();
    used = false;
    await running.poll();
    expect(await running.status()).toMatchObject({ state: "ready" });
    expect((await running.read()).automatic).toBeUndefined();

    adapters({});
    const away = await listener("tailscale", { enabled: false }, async () => false);
    await away.access.start();
    await away.access.enable();
    adapters({ Tailscale: tailnet("100.97.82.1") });
    await away.poll();
    expect(await away.status()).toMatchObject({ state: "ready" });
  });

  const home = { enabled: true, address: "192.168.2.108", interfaceName: "Wi-Fi", port: 27854 };
  const virtual = { "Ethernet 3": entry("192.168.56.1") };
  const both = { ...virtual, "Wi-Fi": entry("192.168.2.108") };

  it("waits for Wi-Fi at boot, keeps the saved address over a fallback and returns to it", async () => {
    adapters(virtual);
    const f = await listener("lan", home);
    await f.access.start();
    await f.poll();
    expect(f.bindings).toEqual([]);
    await f.poll();
    expect(f.bindings).toEqual(["192.168.56.1:27854"]);
    expect(await f.read()).toMatchObject({ address: "192.168.2.108", interfaceName: "Wi-Fi" });
    await f.access.enable();
    expect(await f.read()).toMatchObject({ address: "192.168.2.108", interfaceName: "Wi-Fi" });
    // A brief appearance does not drop the phones on the fallback.
    adapters(both);
    await f.poll(2);
    adapters(virtual);
    await f.poll();
    adapters(both);
    await f.poll(2);
    expect(f.bindings).toEqual(["192.168.56.1:27854"]);
    await f.poll();
    expect(f.bindings).toEqual(["192.168.56.1:27854", "192.168.2.108:27854"]);
    expect((await f.status()).reason).toBeUndefined();
  });

  it("takes an address the owner picked as the new preference", async () => {
    adapters(both);
    const f = await listener("lan", home);
    await f.access.start();
    await f.access.enable("192.168.56.1");
    await f.poll(4);
    expect(await f.read()).toMatchObject({
      address: "192.168.56.1",
      interfaceName: "Ethernet 3",
    });
    expect(f.bindings).toEqual(["192.168.2.108:27854", "192.168.56.1:27854"]);
  });

  it("falls back to the adapter holding the default route, not an earlier virtual one", async () => {
    net.route = "192.168.2.108";
    adapters(both);
    const f = await listener("lan", home, undefined, localMobileAddresses);
    await f.access.start();
    net.route = "192.168.7.7";
    adapters({ ...virtual, "Ethernet 9": entry("192.168.7.7") });
    await f.poll(3);
    expect(f.bindings.at(-1)).toBe("192.168.7.7:27854");
  });

  it("reads the adapters once, not on every poll, while Tailscale is away", async () => {
    adapters({});
    const f = await listener("tailscale", savedTailnet);
    await f.access.start();
    const before = net.reads;
    await f.poll(5);
    expect(net.reads).toBe(before);
  });

  it("keeps an off that a poll overlaps", async () => {
    adapters({ Tailscale: tailnet("100.110.53.9") });
    const f = await listener("tailscale", {
      enabled: true,
      address: "100.110.53.9",
      interfaceName: "Tailscale",
      port: 27854,
    });
    await f.access.start();
    adapters({ Tailscale: tailnet("100.125.160.88") });
    const off = f.access.disable();
    await Promise.all([off, f.access.refresh(), f.access.refresh()]);
    expect(await f.read()).toMatchObject({ enabled: false });
    expect((await f.status()).endpoint).toBeUndefined();
    expect(f.bindings).toEqual(["100.110.53.9:27854"]);
  });

  it("lets an off win over an on that was still queued", async () => {
    adapters(both);
    const f = await listener("lan", home);
    await Promise.all([f.access.enable(), f.access.enable("192.168.56.1"), f.access.disable()]);
    expect(await f.read()).toMatchObject({ enabled: false });
    expect((await f.status()).endpoint).toBeUndefined();
  });

  it("counts phone access as in use for LAN on, or a paired phone, never after a LAN off", async () => {
    adapters({});
    const paired = async () => true;
    const none = async () => false;
    expect(await (await listener("lan")).access.usedByPhones(none)).toBe(false);
    expect(await (await listener("lan")).access.usedByPhones(paired)).toBe(true);
    expect(await (await listener("lan", { enabled: true })).access.usedByPhones(none)).toBe(true);
    expect(await (await listener("lan", { enabled: false })).access.usedByPhones(paired)).toBe(
      false,
    );
  });
});
