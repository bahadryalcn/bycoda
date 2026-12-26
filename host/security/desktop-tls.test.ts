import { afterEach, expect, it, vi } from "vitest";
import { createHash, X509Certificate } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createConnection, createServer, type AddressInfo, type Server } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { connect, type PeerCertificate } from "node:tls";
import {
  createDesktopTlsRelay,
  DESKTOP_TLS_DEFAULT_PORT,
  DesktopTlsAccess,
  type DesktopTlsRelay,
  type DesktopTlsRelayOptions,
} from "./desktop-tls";
import { MobileTlsAuthority, type MobileTlsMaterial } from "./mobile-tls";

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.restoreAllMocks();
});

async function directory() {
  const created = await mkdtemp(join(tmpdir(), "bycoda-desktop-tls-"));
  cleanups.push(async () => {
    const target = resolve(created);
    if (
      dirname(target) !== resolve(tmpdir()) ||
      !basename(target).startsWith("bycoda-desktop-tls-")
    )
      throw new Error("Unsafe fixture cleanup path.");
    await rm(target, { recursive: true, force: true });
  });
  return created;
}

async function echoUpstream(): Promise<number> {
  const server: Server = createServer((socket) => {
    socket.on("error", () => socket.destroy());
    socket.pipe(socket);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  cleanups.push(() => new Promise((done) => server.close(done)));
  return (server.address() as AddressInfo).port;
}

async function relay(options: Partial<DesktopTlsRelayOptions> & { upstream?: number }) {
  const authority = new MobileTlsAuthority(join(await directory(), "ca.json"), "fixture-env");
  const material = await authority.issue(["127.0.0.1"]);
  const instance = createDesktopTlsRelay({
    address: "127.0.0.1",
    material,
    tunnelIngressPort: () => options.upstream,
    ...options,
  });
  await instance.listen(0);
  cleanups.push(() => instance.close());
  return { instance, material, port: instance.address()!.port };
}

/** Opens a pinned TLS session and returns what the relay sent back before it closed or timed out. */
function exchange(
  port: number,
  material: MobileTlsMaterial,
  payload: string,
  servername?: string,
): Promise<{ received: string; issuer?: PeerCertificate }> {
  return new Promise((done) => {
    let received = "";
    let issuer: PeerCertificate | undefined;
    const socket = connect({
      host: "127.0.0.1",
      port,
      ca: material.caCertificatePem,
      ...(servername ? { servername, checkServerIdentity: () => undefined } : {}),
    });
    const finish = () => {
      clearTimeout(timer);
      socket.destroy();
      done({ received, issuer });
    };
    const timer = setTimeout(finish, 1500);
    socket.on("secureConnect", () => {
      issuer = socket.getPeerCertificate(true).issuerCertificate;
      socket.write(payload);
    });
    socket.on("data", (chunk: Buffer) => {
      received += chunk.toString("utf8");
      if (received === payload) finish();
    });
    socket.on("error", finish);
    socket.on("close", finish);
  });
}

it("relays a pinned TLS session to the tunnel ingress and serves the CA in its chain", async () => {
  const upstream = await echoUpstream();
  const { port, material } = await relay({ upstream });
  const result = await exchange(port, material, "GET /.well-known/bycoda-host HTTP/1.1\r\n\r\n");
  expect(result.received).toBe("GET /.well-known/bycoda-host HTTP/1.1\r\n\r\n");
  const caDer = new X509Certificate(material.caCertificatePem).raw;
  expect(result.issuer?.raw.equals(caDer)).toBe(true);
  expect(`sha256/${createHash("sha256").update(result.issuer!.raw).digest("base64")}`).toBe(
    material.caCertPin,
  );
});

it("names the private peer behind a relayed request, and nobody behind a direct connection", async () => {
  let ask: (port: number | undefined) => string = () => "";
  const server = createServer((socket) => {
    socket.on("error", () => socket.destroy());
    socket.once("data", () => socket.end(ask(socket.remotePort)));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  cleanups.push(() => new Promise((done) => server.close(done)));
  const upstream = (server.address() as AddressInfo).port;
  const { instance, port, material } = await relay({ upstream });
  let seen: number | undefined;
  ask = (from) => {
    seen = from;
    return instance.peerOf(from!) ?? "unknown";
  };
  expect((await exchange(port, material, "ping")).received).toBe("127.0.0.1");
  await vi.waitFor(() => expect(instance.peerOf(seen!)).toBeUndefined());
  // What a public tunnel looks like: a loopback connection this relay did not open.
  const direct = await new Promise<string>((done) => {
    const socket = createConnection({ host: "127.0.0.1", port: upstream }, () =>
      socket.write("ping"),
    );
    socket.once("data", (chunk) => done(String(chunk)));
  });
  expect(direct).toBe("unknown");
});

it("drops a session that names another host and answers 503 while the Host is not listening", async () => {
  const upstream = await echoUpstream();
  const named = await relay({ upstream });
  expect((await exchange(named.port, named.material, "ping", "attacker.example")).received).toBe(
    "",
  );
  const idle = await relay({ upstream: undefined });
  expect((await exchange(idle.port, idle.material, "ping")).received).toContain(
    "HTTP/1.1 503 Service Unavailable",
  );
});

it("answers sessions past its cap with 429 instead of relaying them", async () => {
  const upstream = await echoUpstream();
  const { port, material } = await relay({ upstream, limits: { maxConnections: 1 } });
  const first = connect({ host: "127.0.0.1", port, ca: material.caCertificatePem });
  first.on("error", () => undefined);
  cleanups.push(async () => first.destroy());
  await new Promise((done) => first.once("secureConnect", done));
  // The echo proves the server admitted the session before the second one arrives.
  first.write("a");
  await new Promise((done) => first.once("data", done));
  expect((await exchange(port, material, "ping")).received).toContain("429 Too Many Requests");
});

it("refuses a relay on anything but an exact IP address", () => {
  expect(() =>
    createDesktopTlsRelay({
      address: "localhost",
      material: {} as MobileTlsMaterial,
      tunnelIngressPort: () => 1,
    }),
  ).toThrow(/exact local IP/);
});

type FakeRelay = DesktopTlsRelay & { options: DesktopTlsRelayOptions; closed: boolean };
function fakeAccess(
  file: string,
  overrides: {
    busy?: Set<number>;
    lan?: string[];
    tailnet?: string[];
    defaultEnabled?: boolean;
  } = {},
) {
  const material: MobileTlsMaterial = {
    caCertificatePem: "fixture-ca",
    caSpkiPin: "sha256/spki",
    caCertPin: "sha256/cert",
    caGeneration: 3,
    certificatePem: "fixture-leaf",
    privateKeyPem: "fixture-key",
    expiresAt: Date.now() + 86_400_000 * 10,
  };
  const relays: FakeRelay[] = [];
  let ephemeral = 40_000;
  const makeRelay = vi.fn((options: DesktopTlsRelayOptions): DesktopTlsRelay => {
    let bound: AddressInfo | undefined;
    const fake: FakeRelay = {
      options,
      closed: false,
      async listen(port) {
        if (overrides.busy?.has(port))
          throw Object.assign(new Error("in use"), { code: "EADDRINUSE" });
        bound = { address: options.address, family: "IPv4", port: port || ++ephemeral };
      },
      address: () => bound,
      peerOf: () => undefined,
      setSecureContext: vi.fn(),
      async close() {
        fake.closed = true;
        bound = undefined;
      },
    };
    relays.push(fake);
    return fake;
  });
  const access = new DesktopTlsAccess({
    stateFile: file,
    environmentId: "env",
    machineName: "Studio",
    tlsAuthority: { environmentId: "env", issue: vi.fn(async () => material) } as never,
    tunnelIngressPort: () => 1234,
    lanAddresses: () => overrides.lan ?? ["192.168.1.20"],
    tailnetAddresses: () => overrides.tailnet ?? ["100.100.1.2"],
    makeRelay,
    pollMs: 0,
    ...(overrides.defaultEnabled === undefined ? {} : { defaultEnabled: overrides.defaultEnabled }),
  });
  cleanups.push(() => access.close());
  return { access, relays, makeRelay };
}

it("is on by default and binds the preferred port on each private address", async () => {
  const file = join(await directory(), "desktop-access.json");
  const { access, relays } = fakeAccess(file);
  await access.start();
  expect(relays.map((relay) => relay.options.address)).toEqual(["192.168.1.20", "100.100.1.2"]);
  expect(relays.every((relay) => relay.options.tunnelIngressPort() === 1234)).toBe(true);
  expect(await access.status()).toEqual({
    enabled: true,
    state: "ready",
    caPin: "sha256/cert",
    caGeneration: 3,
    lan: { address: "192.168.1.20", port: 3778, endpoint: "https://192.168.1.20:3778" },
    tailscale: { address: "100.100.1.2", port: 3778, endpoint: "https://100.100.1.2:3778" },
  });
  expect(access.proofOrigins()).toEqual(["https://192.168.1.20:3778", "https://100.100.1.2:3778"]);
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
    version: 1,
    enabled: true,
    lanPort: DESKTOP_TLS_DEFAULT_PORT,
    tailscalePort: DESKTOP_TLS_DEFAULT_PORT,
  });
});

it("falls back to the saved port, then an OS port, when the preferred one is taken", async () => {
  const folder = await directory();
  const file = join(folder, "desktop-access.json");
  await writeFile(file, JSON.stringify({ version: 1, enabled: true, lanPort: 41_000 }));
  const { access } = fakeAccess(file, { busy: new Set([3778]), tailnet: [] });
  await access.start();
  expect((await access.status()).lan?.port).toBe(41_000);
  const second = fakeAccess(join(folder, "other.json"), {
    busy: new Set([3778]),
    tailnet: [],
  });
  await second.access.start();
  const port = (await second.access.status()).lan?.port;
  expect(port).toBeGreaterThan(40_000);
  expect(JSON.parse(await readFile(join(folder, "other.json"), "utf8")).lanPort).toBe(port);
});

it("never binds a wildcard, loopback or public address", async () => {
  const file = join(await directory(), "desktop-access.json");
  const { access, makeRelay } = fakeAccess(file, {
    lan: ["0.0.0.0", "127.0.0.1", "8.8.8.8", "100.100.1.2"],
    tailnet: ["192.168.1.20", "8.8.4.4"],
  });
  await access.start();
  expect(makeRelay).not.toHaveBeenCalled();
  expect(await access.status()).toMatchObject({ enabled: true, state: "unavailable" });
  expect(access.proofOrigins()).toEqual([]);
});

it("turns off, closes its listeners and stays off across restarts", async () => {
  const file = join(await directory(), "desktop-access.json");
  const { access, relays } = fakeAccess(file);
  await access.start();
  expect(await access.setEnabled(false)).toEqual({ enabled: false, state: "disabled" });
  expect(relays.every((relay) => relay.closed)).toBe(true);
  expect(access.proofOrigins()).toEqual([]);
  const restarted = fakeAccess(file);
  await restarted.access.start();
  expect(restarted.makeRelay).not.toHaveBeenCalled();
  expect((await restarted.access.setEnabled(true)).state).toBe("ready");
});

it("keeps desktop access off for corrupt state or a disabled default", async () => {
  const folder = await directory();
  const corrupt = join(folder, "desktop-access.json");
  await writeFile(corrupt, "{not json");
  const first = fakeAccess(corrupt);
  await first.access.start();
  expect(await first.access.status()).toEqual({ enabled: false, state: "disabled" });
  const second = fakeAccess(join(folder, "fresh.json"), { defaultEnabled: false });
  await second.access.start();
  expect(second.makeRelay).not.toHaveBeenCalled();
});

it("rebinds when the private address changes", async () => {
  const file = join(await directory(), "desktop-access.json");
  const lan = ["192.168.1.20"];
  const { access, relays } = fakeAccess(file, { lan, tailnet: [] });
  await access.start();
  lan[0] = "10.0.0.7";
  const status = await access.refresh();
  expect(relays[0].closed).toBe(true);
  expect(status.lan).toEqual({
    address: "10.0.0.7",
    port: 3778,
    endpoint: "https://10.0.0.7:3778",
  });
});
