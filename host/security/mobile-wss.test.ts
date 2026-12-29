import { afterEach, expect, it, vi } from "vitest";
import { createServer as createHttpServer } from "node:http";
import { request as httpsRequest } from "node:https";
import { once } from "node:events";
import { gunzipSync } from "node:zlib";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import type { AddressInfo } from "node:net";
import { connect as connectTcp, createServer as createNetServer } from "node:net";
import { attachDevServerTunnel, TUNNEL_SUBPROTOCOL } from "../dev-servers/dev-server-tunnel";
import { WebSocket, type ClientOptions } from "ws";
import { MobileTlsAuthority } from "./mobile-tls";
import { createMobileWssGateway, type MobileWssOptions } from "./mobile-wss";
import { createLanGateway, MobileLanAccess, stablePortCandidates } from "../mobile/mobile-lan";
import { attachHostWebSocketTransport } from "../transport/ws/server";
import { createHostBulkHandler, HostBulkTransfers } from "../transport/http/bulk";
import { WS_SUBPROTOCOL } from "../../src/shared/model/host-contracts";

const TOKEN = "A".repeat(43);
const ENVIRONMENT = "mobile-wss.fixture";
const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function directory() {
  const folder = await mkdtemp(join(tmpdir(), "bycoda-mobile-wss-"));
  cleanups.push(async () => {
    const target = resolve(folder);
    if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith("bycoda-mobile-wss-"))
      throw new Error("Unsafe fixture cleanup path.");
    await rm(target, { recursive: true, force: true });
  });
  return folder;
}

async function fixture(maxSocketsPerDevice = 4, limits?: MobileWssOptions["limits"]) {
  const folder = await directory();
  const authority = new MobileTlsAuthority(join(folder, "mobile-ca.json"), ENVIRONMENT);
  const material = await authority.issue(["127.0.0.1"]);
  const revoked = { value: false };
  const projects: unknown[] = [];
  const transfers = new HostBulkTransfers({ environmentId: ENVIRONMENT });
  cleanups.push(async () => transfers.close());
  const requests: Array<{
    url?: string;
    host?: string;
    origin?: string;
    authorization?: string;
    cookie?: string;
    dpop?: string;
  }> = [];
  const bulk = createHostBulkHandler({
    transfers,
    authenticate: async (token) => (token === TOKEN && !revoked.value ? "paired.device" : null),
  });
  const core = createHttpServer((request, response) => {
    requests.push({
      url: request.url,
      host: request.headers.host,
      origin: request.headers.origin,
      authorization: request.headers.authorization,
      cookie: request.headers.cookie,
      dpop: request.headers.dpop as string | undefined,
    });
    void bulk(request, response).then((handled) => {
      if (!handled) response.writeHead(404).end();
    });
  });
  core.on("upgrade", (request) =>
    requests.push({
      url: request.url,
      host: request.headers.host,
      origin: request.headers.origin,
      authorization: request.headers.authorization,
      cookie: request.headers.cookie,
      dpop: request.headers.dpop as string | undefined,
    }),
  );
  const transport = attachHostWebSocketTransport({
    server: core,
    environmentId: ENVIRONMENT,
    authenticate: async (token) =>
      token === TOKEN && !revoked.value
        ? { id: "paired.device", authorized: () => !revoked.value }
        : null,
    // projects.list results are schema-validated by the transport: an array, not an object.
    dispatch: async () => projects,
    limits: { maxSocketsPerDevice },
  });
  // A raw HTTP dev server stub behind the tunnel route.
  const dev = createNetServer((socket) => {
    socket.on("error", () => {});
    socket.once("data", () => socket.end("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok"));
  });
  await new Promise<void>((done) => dev.listen(0, "127.0.0.1", done));
  const devPort = (dev.address() as AddressInfo).port;
  const tunnel = attachDevServerTunnel({
    portAccess: {
      allowsPortTunnels: () => true,
      portAccessReady: async () => true,
      onPortAccessDisabled: () => () => false,
    },
    server: core,
    authenticate: async (token) =>
      token === TOKEN && !revoked.value
        ? { id: "paired.device", authorized: async () => !revoked.value }
        : null,
    endpoint: async (params) => {
      if (params.port !== devPort) throw new Error("unavailable");
      return { connectAddress: "127.0.0.1", port: devPort };
    },
  });
  await new Promise<void>((done) => core.listen(0, "127.0.0.1", done));
  const internalPort = (core.address() as AddressInfo).port;
  cleanups.push(async () => {
    await tunnel.close();
    await new Promise<void>((done) => dev.close(() => done()));
    await transport.close();
    core.closeAllConnections();
    await new Promise<void>((done) => core.close(() => done()));
  });
  const gateway = createMobileWssGateway({
    address: "127.0.0.1",
    getPort: () => internalPort,
    material,
    limits,
  });
  await new Promise<void>((done) => gateway.listen(0, "127.0.0.1", done));
  cleanups.push(async () => {
    gateway.closeAllConnections();
    await new Promise<void>((done) => gateway.close(() => done()));
  });
  const port = (gateway.address() as AddressInfo).port;
  const socket = async (extra: ClientOptions = {}, direct = false) => {
    const client = new WebSocket(
      `${direct ? "ws" : "wss"}://127.0.0.1:${direct ? internalPort : port}/ws`,
      WS_SUBPROTOCOL,
      {
        ca: material.caCertificatePem,
        rejectUnauthorized: true,
        headers: { Authorization: `Bearer ${TOKEN}` },
        ...extra,
      },
    );
    client.on("error", () => {});
    cleanups.push(async () => {
      if (client.readyState !== WebSocket.CLOSED) {
        const closed = once(client, "close");
        client.terminate();
        await closed;
      }
    });
    await once(client, "open");
    return client;
  };
  const request = (
    path: string,
    options: { method?: string; headers?: Record<string, string>; ca?: string } = {},
  ) =>
    new Promise<{ status: number; bytes: Buffer; encoding?: string }>((done, reject) => {
      const call = httpsRequest(
        {
          hostname: "127.0.0.1",
          port,
          path,
          method: options.method ?? "GET",
          ca: options.ca ?? material.caCertificatePem,
          rejectUnauthorized: true,
          servername: "",
          agent: false,
          headers: { Authorization: `Bearer ${TOKEN}`, ...options.headers },
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer) => chunks.push(chunk));
          response.on("error", reject);
          response.on("end", () =>
            done({
              status: response.statusCode!,
              bytes: Buffer.concat(chunks),
              encoding: response.headers["content-encoding"],
            }),
          );
        },
      );
      call.on("error", reject);
      call.end();
    });
  const tunnelSocket = (
    port: number,
    extra: ClientOptions = {},
    protocol = TUNNEL_SUBPROTOCOL,
    portMode = false,
  ) => {
    const query = new URLSearchParams({
      projectId: "p",
      id: "dev",
      pid: "42",
      startedAt: "birth",
      port: String(port),
      address: "127.0.0.1",
      alias: "b0123456789abcdef0123456789abcdef.test",
    });
    if (portMode) {
      for (const key of ["projectId", "id", "pid", "startedAt"]) query.delete(key);
      query.set("mode", "port");
      query.set("tls", "0");
    }
    const client = new WebSocket(`wss://127.0.0.1:${gatewayPort()}/ws-tunnel?${query}`, protocol, {
      ca: material.caCertificatePem,
      rejectUnauthorized: true,
      headers: { Authorization: `Bearer ${TOKEN}` },
      ...extra,
    });
    client.on("error", () => {});
    cleanups.push(async () => {
      client.terminate();
    });
    return client;
  };
  const gatewayPort = () => port;
  return {
    tunnelSocket,
    devPort,
    authority,
    material,
    gateway,
    internalPort,
    port,
    socket,
    request,
    transfers,
    requests,
    revoked,
    projects,
  };
}
async function rpc(socket: WebSocket, id: string, method: string, params: unknown) {
  const response = once(socket, "message");
  socket.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
  const [data] = await response;
  return JSON.parse(String(data));
}
async function hello(socket: WebSocket) {
  return rpc(socket, "hello.1", "connection.hello", {
    environmentId: ENVIRONMENT,
    clientId: "mobile.fixture",
    clientKind: "mobile",
    supportedWireVersions: [2],
    supportedSchemaVersions: [1],
  });
}

it("proxies real verified TLS WS through the existing authenticated Host and rewrites only the native route", async () => {
  const input = await fixture();
  const socket = await input.socket({
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      Cookie: "discard-me",
      "X-Forwarded-Host": "evil.invalid",
    },
  });
  expect((await hello(socket)).result.environmentId).toBe(ENVIRONMENT);
  expect((await rpc(socket, "projects.1", "projects.list", {})).result).toEqual([]);
  expect(input.requests).toContainEqual({
    url: "/ws",
    host: `127.0.0.1:${input.internalPort}`,
    authorization: `Bearer ${TOKEN}`,
    origin: undefined,
    cookie: undefined,
  });
});

it("relays the client's DPoP proof to the Host on upgrades and bulk reads and refuses a malformed one", async () => {
  const input = await fixture();
  const proof = "eyJhIjoxfQ.eyJiIjoyfQ.c2ln";
  const socket = await input.socket({ headers: { Authorization: `Bearer ${TOKEN}`, DPoP: proof } });
  expect(input.requests).toContainEqual(expect.objectContaining({ url: "/ws", dpop: proof }));
  socket.close();
  const lease = input.transfers.begin("paired.device", "fixture.resource");
  const result = input.transfers.encode(lease, { payload: "x".repeat(100) }, 100) as {
    $bulk: { transferId: string };
  };
  const path = `/ws-bulk/${result.$bulk.transferId}?offset=0`;
  expect((await input.request(path, { headers: { DPoP: proof } })).status).toBe(200);
  expect(input.requests).toContainEqual(expect.objectContaining({ url: path, dpop: proof }));
  expect((await input.request(path, { headers: { DPoP: "not a proof" } })).status).toBe(403);
  // The span a newer desktop asks for passes the ingress; unknown query keys still do not.
  expect((await input.request(`${path}&span=1048576`)).status).toBe(200);
  expect((await input.request(`${path}&span=1048576&x=1`)).status).toBe(403);
  await expect(
    input.socket({ headers: { Authorization: `Bearer ${TOKEN}`, DPoP: "not a proof" } }),
  ).rejects.toThrow(/403/);
});

it.each([
  ["okhttp/4.12.0", false, true],
  ["bycoda/1 CFNetwork/1568.100.1 Darwin/24.0.0", false, true],
  ["okhttp/4.12.0", true, true],
  ["Mozilla/5.0 Chrome/140.0", false, false],
  ["Mozilla/5.0 Chrome/140.0", true, false],
])("compresses frames for a phone app only (%s, direct %s)", async (agent, direct, compressed) => {
  const input = await fixture();
  for (let index = 0; index < 200; index++)
    input.projects.push({ id: `project-${index}`, name: "Fixture", cwd: "C:/Fixture" });
  const socket = await input.socket(
    { headers: { Authorization: `Bearer ${TOKEN}`, "User-Agent": agent } },
    direct,
  );
  expect(socket.extensions.includes("permessage-deflate")).toBe(compressed);
  await hello(socket);
  const raw = (socket as unknown as { _socket: { bytesRead: number } })._socket;
  const before = raw.bytesRead;
  const answer = once(socket, "message");
  socket.send(JSON.stringify({ jsonrpc: "2.0", id: "list", method: "projects.list", params: {} }));
  const text = String((await answer)[0]);
  expect(JSON.parse(text).result).toEqual(input.projects);
  const wire = raw.bytesRead - before;
  if (compressed) expect(wire).toBeLessThan(text.length / 3);
  else expect(wire).toBeGreaterThanOrEqual(text.length);
});

it.each([false, true])(
  "forwards /ws-tunnel and propagates errors (port mode %s)",
  async (portMode) => {
    const input = await fixture();
    const client = input.tunnelSocket(input.devPort, {}, TUNNEL_SUBPROTOCOL, portMode);
    await once(client, "open");
    expect(client.protocol).toBe(TUNNEL_SUBPROTOCOL);
    const alias = "b0123456789abcdef0123456789abcdef.test";
    const reply = new Promise<string>((done) => {
      const chunks: Buffer[] = [];
      client.on("message", (data) => chunks.push(data as Buffer));
      client.once("close", () => done(Buffer.concat(chunks).toString("latin1")));
    });
    client.send(Buffer.from(`GET / HTTP/1.1\r\nHost: ${alias}:${input.devPort}\r\n\r\n`));
    expect(await reply).toContain("200 OK");
    expect(input.requests.some((entry) => entry.url?.startsWith("/ws-tunnel?"))).toBe(true);

    const refused = input.tunnelSocket(input.devPort + 1);
    const failure = await new Promise<{ status: number; code?: string }>((done) =>
      refused.once("unexpected-response", (_request, response) => {
        response.resume();
        done({
          status: response.statusCode!,
          code: response.headers["x-bycoda-tunnel-error"] as string | undefined,
        });
      }),
    );
    expect(failure).toEqual({ status: 403, code: "identity" });
  },
);

it("refuses /ws-tunnel with the RPC subprotocol, an Origin or a malformed query", async () => {
  const input = await fixture();
  const status = (client: WebSocket) =>
    new Promise<number>((done) => {
      client.once("unexpected-response", (_request, response) => {
        response.resume();
        done(response.statusCode!);
      });
      client.once("error", () => done(0));
    });
  expect(await status(input.tunnelSocket(input.devPort, {}, WS_SUBPROTOCOL))).toBe(403);
  expect(await status(input.tunnelSocket(input.devPort, { origin: "https://evil.invalid" }))).toBe(
    403,
  );
  const bare = new WebSocket(`wss://127.0.0.1:${input.port}/ws-tunnel?x=%00`, TUNNEL_SUBPROTOCOL, {
    ca: input.material.caCertificatePem,
    headers: { Authorization: `Bearer ${TOKEN}` },
  });
  bare.on("error", () => {});
  expect(await status(bare)).toBe(403);
});

it("uses the same core device socket quota as a direct desktop connection", async () => {
  const input = await fixture(1);
  const desktop = await input.socket({}, true);
  await hello(desktop);
  await expect(input.socket()).rejects.toThrow(/429/);
});

it("forwards bounded authenticated bulk bytes and preserves revocation checks", async () => {
  const input = await fixture();
  const lease = input.transfers.begin("paired.device", "fixture.resource");
  const result = input.transfers.encode(lease, { payload: "x".repeat(70_000) }, 100) as {
    $bulk: { transferId: string };
  };
  const path = `/ws-bulk/${result.$bulk.transferId}?offset=0`;
  const response = await input.request(path);
  expect(response.status).toBe(200);
  expect(response.bytes.length).toBe(65536);
  input.revoked.value = true;
  expect((await input.request(path)).status).toBe(401);
});

it("passes a compressed bulk chunk to a phone that accepts gzip and plain bytes to one that does not", async () => {
  const input = await fixture();
  const lease = input.transfers.begin("paired.device", "fixture.resource");
  const result = input.transfers.encode(lease, { payload: "x".repeat(70_000) }, 100) as {
    $bulk: { transferId: string };
  };
  const path = `/ws-bulk/${result.$bulk.transferId}?offset=0`;
  const plain = await input.request(path, { headers: { "Accept-Encoding": "br" } });
  expect(plain.encoding).toBeUndefined();
  const packed = await input.request(path, { headers: { "Accept-Encoding": "gzip" } });
  expect(packed.status).toBe(200);
  expect(packed.encoding).toBe("gzip");
  expect(packed.bytes.length).toBeLessThan(1000);
  expect(gunzipSync(packed.bytes).equals(plain.bytes)).toBe(true);
});

it("rejects arbitrary Host, Origin, routes, methods and credential URLs before reaching the Host", async () => {
  const input = await fixture();
  for (const [path, options] of [
    ["/rpc", {}],
    ["/ws", {}],
    ["/ws-bulk/id?offset=0&token=secret", {}],
    ["/ws-bulk/id?offset=0", { method: "POST" }],
    ["/ws-bulk/id?offset=0", { headers: { Host: "evil.invalid" } }],
    ["/ws-bulk/id?offset=0", { headers: { Origin: "https://evil.invalid" } }],
  ] as const)
    expect((await input.request(path, options)).status).toBe(403);
  await expect(
    input.socket({ headers: { Authorization: `Bearer ${TOKEN}`, Origin: "https://evil.invalid" } }),
  ).rejects.toThrow(/403/);
  expect(input.requests).toEqual([]);
});

it("rejects untrusted TLS and closes upgraded ingress without stopping Host execution", async () => {
  const input = await fixture();
  const other = new MobileTlsAuthority(join(await directory(), "other-ca.json"), "foreign.host");
  const foreign = await other.issue(["127.0.0.1"]);
  await expect(
    input.request("/ws-bulk/id?offset=0", { ca: foreign.caCertificatePem }),
  ).rejects.toThrow();
  const socket = await input.socket();
  await hello(socket);
  const closed = once(socket, "close");
  input.gateway.closeAllConnections();
  await closed;
  const desktop = await input.socket({}, true);
  expect((await hello(desktop)).result.environmentId).toBe(ENVIRONMENT);
});

it("keeps owner enablement, legacy LAN identity and persisted WSS bootstrap lifecycle together", async () => {
  const folder = await directory();
  const file = join(folder, "mobile-lan.json");
  const caFile = join(folder, "mobile-ca.json");
  const authority = new MobileTlsAuthority(caFile, ENVIRONMENT);
  const bindings: Array<[number, string]> = [];
  const fake = () => {
    const server = createHttpServer();
    vi.spyOn(server, "listen").mockImplementation((...args: unknown[]) => {
      bindings.push([Number(args[0]), String(args[1])]);
      (args.at(-1) as () => void)();
      return server;
    });
    vi.spyOn(server, "address").mockReturnValue({
      address: "192.168.1.20",
      port: 43210,
      family: "IPv4",
    });
    return server;
  };
  const makeLegacy: typeof createLanGateway = () => fake();
  const makeSecure: typeof createMobileWssGateway = (options) => {
    const server = createMobileWssGateway(options);
    vi.spyOn(server, "listen").mockImplementation((...args: unknown[]) => {
      bindings.push([Number(args[0]), String(args[1])]);
      (args.at(-1) as () => void)();
      return server;
    });
    vi.spyOn(server, "address").mockReturnValue({
      address: "192.168.1.20",
      port: 43211,
      family: "IPv4",
    });
    return server;
  };
  const access = new MobileLanAccess(
    file,
    ENVIRONMENT,
    () => 3776,
    () => ["192.168.1.20"],
    makeLegacy,
    { tlsAuthority: authority, makeWssGateway: makeSecure },
  );
  cleanups.push(async () => access.close());
  expect((await access.status()).tls).toBeUndefined();
  await expect(readFile(caFile)).rejects.toMatchObject({ code: "ENOENT" });
  const first = await access.enable();
  expect(first.state).toBe("ready");
  expect(first.tls?.endpoint).toBe("wss://192.168.1.20:43211/ws");
  expect(JSON.stringify(first)).not.toMatch(/PRIVATE KEY/);
  expect(JSON.parse(await readFile(file, "utf8")).tlsPort).toBe(43211);
  await access.close();
  const resumed = new MobileLanAccess(
    file,
    ENVIRONMENT,
    () => 3776,
    () => ["192.168.1.20"],
    makeLegacy,
    { tlsAuthority: new MobileTlsAuthority(caFile, ENVIRONMENT), makeWssGateway: makeSecure },
  );
  cleanups.push(async () => resumed.close());
  await resumed.start();
  const second = await resumed.status();
  expect(second.lanKey).toBe(first.lanKey);
  expect(second.tls?.caSpkiPin).toBe(first.tls?.caSpkiPin);
  // First enable takes the environment's stable ports, not OS-assigned dynamic ones.
  expect(bindings).toEqual([
    [stablePortCandidates(ENVIRONMENT, 0)[0], "192.168.1.20"],
    [stablePortCandidates(ENVIRONMENT, 1)[0], "192.168.1.20"],
    [43210, "192.168.1.20"],
    [43211, "192.168.1.20"],
  ]);
  expect((await resumed.disable()).tls).toBeUndefined();
  expect(JSON.parse(await readFile(file, "utf8")).enabled).toBe(false);
});

it("bounds raw connections before TLS handshakes complete", async () => {
  const input = await fixture(4, { maxConnections: 2, rejectReserve: 1 });
  const connect = () => {
    const socket = connectTcp({ host: "127.0.0.1", port: input.port });
    socket.on("error", () => {});
    cleanups.push(async () => socket.destroy());
    return socket;
  };
  const first = connect();
  await once(input.gateway, "connection");
  const second = connect();
  await once(input.gateway, "connection");
  // The reserve accepts one more raw socket so a TLS 429 can still be sent.
  const third = connect();
  await once(input.gateway, "connection");
  const fourth = connect();
  await once(fourth, "close");
  expect(first.destroyed).toBe(false);
  expect(second.destroyed).toBe(false);
  expect(third.destroyed).toBe(false);
});

it("keeps room for the RPC socket when a page uses every tunnel", async () => {
  const input = await fixture(4, { maxConnections: 4, rejectReserve: 1 });
  const open = () => input.tunnelSocket(input.devPort, {}, TUNNEL_SUBPROTOCOL, true);
  for (let index = 0; index < 3; index++) await once(open(), "open");
  const [, refused] = await once(open(), "unexpected-response");
  refused.resume();
  expect(refused.statusCode).toBe(429);
  await input.socket();
});

it("answers a TLS session past the admission cap with 429 and Retry-After", async () => {
  const input = await fixture(4, { maxConnections: 1, rejectReserve: 1 });
  // The WebSocket is the only established session the cap admits.
  await input.socket();
  const refused = await new Promise<{ status: number; retryAfter?: string }>((done, reject) => {
    const call = httpsRequest(
      {
        hostname: "127.0.0.1",
        port: input.port,
        path: "/ws-bulk/over-capacity?offset=0",
        method: "GET",
        ca: input.material.caCertificatePem,
        rejectUnauthorized: true,
        servername: "",
        agent: false,
        headers: { Authorization: `Bearer ${TOKEN}` },
      },
      (response) => {
        response.resume();
        done({ status: response.statusCode!, retryAfter: response.headers["retry-after"] });
      },
    );
    call.on("error", reject);
    call.end();
  });
  expect(refused).toEqual({ status: 429, retryAfter: "1" });
});

it("bounds pending upgrades and releases ingress admission after an upstream timeout", async () => {
  const authority = new MobileTlsAuthority(join(await directory(), "ca.json"), ENVIRONMENT);
  const material = await authority.issue(["127.0.0.1"]);
  const core = createHttpServer();
  const held = new Set<import("node:stream").Duplex>();
  core.on("upgrade", (_request, socket) => {
    held.add(socket);
    socket.once("close", () => held.delete(socket));
    socket.once("end", () => socket.destroy());
    socket.resume();
  });
  await new Promise<void>((done) => core.listen(0, "127.0.0.1", done));
  cleanups.push(async () => {
    for (const socket of held) socket.destroy();
    core.closeAllConnections();
    await new Promise<void>((done) => core.close(() => done()));
  });
  const gateway = createMobileWssGateway({
    address: "127.0.0.1",
    getPort: () => (core.address() as AddressInfo).port,
    material,
    limits: { maxPending: 1, handshakeTimeoutMs: 500 },
  });
  await new Promise<void>((done) => gateway.listen(0, "127.0.0.1", done));
  cleanups.push(async () => {
    gateway.closeAllConnections();
    await new Promise<void>((done) => gateway.close(() => done()));
  });
  const rejected = () =>
    new Promise<number>((done, reject) => {
      const client = new WebSocket(
        `wss://127.0.0.1:${(gateway.address() as AddressInfo).port}/ws`,
        WS_SUBPROTOCOL,
        {
          ca: material.caCertificatePem,
          rejectUnauthorized: true,
          headers: { Authorization: `Bearer ${TOKEN}` },
        },
      );
      client.on("error", reject);
      client.once("unexpected-response", (_request, response) => {
        response.resume();
        done(response.statusCode!);
        client.terminate();
      });
      client.once("open", () => {
        client.terminate();
        reject(new Error("Unexpected successful upgrade"));
      });
    });
  const accepted = once(core, "upgrade");
  const first = rejected();
  const [, socket] = await accepted;
  const closed = once(socket, "close");
  expect(await rejected()).toBe(429);
  expect(await first).toBe(503);
  await closed;
  const anotherAccepted = once(core, "upgrade");
  const another = rejected();
  await anotherAccepted;
  expect(await another).toBe(503);
});

it("proxies POST /attachment-upload/:grantId and GET /transcript-image/:grantId with strict security boundaries", async () => {
  const folder = await directory();
  const authority = new MobileTlsAuthority(join(folder, "mobile-ca.json"), ENVIRONMENT);
  const material = await authority.issue(["127.0.0.1"]);
  const receivedUploads: Array<{ url?: string; body: Buffer; contentType?: string }> = [];
  const imagePayload = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5]);
  const binaryPayload = Buffer.from("binary-doc-bytes");
  const grantId = "a".repeat(43);
  // A video larger than an attachment upload passes; one over the file bound does not.
  const videoGrant = "v".repeat(43);
  const oversizedGrant = "o".repeat(43);
  const video = Buffer.alloc(101 * 1024 * 1024, 3);

  const core = createHttpServer((request, response) => {
    if (request.method === "POST" && request.url === `/attachment-upload/${grantId}`) {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.once("end", () => {
        const body = Buffer.concat(chunks);
        receivedUploads.push({
          url: request.url,
          body,
          contentType: request.headers["content-type"],
        });
        const json = Buffer.from(JSON.stringify({ offset: body.length }), "utf8");
        response
          .writeHead(200, {
            "Content-Type": "application/json",
            "Content-Length": json.length,
          })
          .end(json);
      });
      return;
    }
    if (request.url === `/transcript-image/${videoGrant}`) {
      response
        .writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Length": video.length,
        })
        .end(video);
      return;
    }
    if (request.url === `/transcript-image/${oversizedGrant}`) {
      response
        .writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Length": 1024 * 1024 * 1024 + 1,
        })
        .write("x");
      return;
    }
    if (request.method === "GET" && request.url === `/transcript-image/${grantId}`) {
      response
        .writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Length": binaryPayload.length,
        })
        .end(binaryPayload);
      return;
    }
    response.writeHead(404).end();
  });
  await new Promise<void>((done) => core.listen(0, "127.0.0.1", done));
  cleanups.push(async () => {
    core.closeAllConnections();
    await new Promise<void>((done) => core.close(() => done()));
  });

  const gateway = createMobileWssGateway({
    address: "127.0.0.1",
    getPort: () => (core.address() as AddressInfo).port,
    material,
  });
  await new Promise<void>((done) => gateway.listen(0, "127.0.0.1", done));
  cleanups.push(async () => {
    gateway.closeAllConnections();
    await new Promise<void>((done) => gateway.close(() => done()));
  });
  const port = (gateway.address() as AddressInfo).port;

  const send = (
    path: string,
    options: { method?: string; headers?: Record<string, string>; body?: Buffer } = {},
  ) =>
    new Promise<{ status: number; bytes: Buffer; contentType?: string }>((done, reject) => {
      const call = httpsRequest(
        {
          hostname: "127.0.0.1",
          port,
          path,
          method: options.method ?? "GET",
          ca: material.caCertificatePem,
          rejectUnauthorized: true,
          servername: "",
          agent: false,
          headers: { Authorization: `Bearer ${TOKEN}`, ...options.headers },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("error", reject);
          res.on("end", () =>
            done({
              status: res.statusCode!,
              bytes: Buffer.concat(chunks),
              contentType: res.headers["content-type"],
            }),
          );
        },
      );
      call.on("error", reject);
      if (options.body) call.write(options.body);
      call.end();
    });

  // Valid binary upload succeeds end-to-end.
  const uploaded = await send(`/attachment-upload/${grantId}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Length": String(imagePayload.length),
    },
    body: imagePayload,
  });
  expect(uploaded.status).toBe(200);
  expect(JSON.parse(uploaded.bytes.toString("utf8"))).toEqual({ offset: imagePayload.length });
  expect(receivedUploads).toHaveLength(1);
  expect(receivedUploads[0]!.body.equals(imagePayload)).toBe(true);

  // Wrong Content-Type, Origin, wrong method, and POST /ws-bulk remain blocked with 403.
  const wrongMime = await send(`/attachment-upload/${grantId}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Content-Length": "2" },
    body: Buffer.from("{}"),
  });
  expect(wrongMime.status).toBe(403);

  const withOrigin = await send(`/attachment-upload/${grantId}`, {
    method: "POST",
    headers: {
      Origin: "https://evil.invalid",
      "Content-Type": "application/octet-stream",
      "Content-Length": "2",
    },
    body: Buffer.from("ab"),
  });
  expect(withOrigin.status).toBe(403);

  const getUpload = await send(`/attachment-upload/${grantId}`, { method: "GET" });
  expect(getUpload.status).toBe(403);

  const postBulk = await send("/ws-bulk/test?offset=0", {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream", "Content-Length": "2" },
    body: Buffer.from("ab"),
  });
  expect(postBulk.status).toBe(403);

  // Session attachment binary download over /transcript-image/:grantId with application/octet-stream succeeds.
  const downloaded = await send(`/transcript-image/${grantId}`, { method: "GET" });
  expect(downloaded.status).toBe(200);
  expect(downloaded.contentType).toBe("application/octet-stream");
  expect(downloaded.bytes.equals(binaryPayload)).toBe(true);

  const streamed = await send(`/transcript-image/${videoGrant}`);
  expect(streamed.status).toBe(200);
  expect(streamed.bytes.equals(video)).toBe(true);
  expect((await send(`/transcript-image/${oversizedGrant}`)).status).toBe(502);
});
