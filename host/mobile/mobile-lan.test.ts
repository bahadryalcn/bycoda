import { afterEach, describe, expect, it, vi } from "vitest";
import { deviceProofKeyFromSeed, signDeviceProof } from "../../src/integrations/device-proof";
import { ClientRequest, createServer, type Server } from "node:http";
import {
  createCipheriv,
  createDecipheriv,
  createPublicKey,
  diffieHellman,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { connect, type Socket } from "node:net";
import { GATEWAY_ADMISSION } from "../security/gateway-admission";
import { ownerRpcDeadlineMs } from "../server/owner-rpc";
import { createLanIdentity } from "./mobile-lan-crypto";
import { createLanGateway, MobileLanAccess, stablePortCandidates } from "./mobile-lan";
import { lanContext } from "../../src/integrations/mobile-lan";
import { MobilePairing } from "./mobile-pairing";
import * as mobileNetwork from "./mobile-network";

const servers: Server[] = [];
const folders: string[] = [];
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((server) => {
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    }),
  );
  await Promise.all(
    folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })),
  );
});
async function listen(server: Server) {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No listener");
  return address.port;
}
const random = async (size: number) => new Uint8Array(randomBytes(size));
// Independent Node client exercises the wire contract without depending on the
// separately maintained mobile package or its dependencies.
function encryptedLanFetch(
  fetcher: typeof fetch,
  environmentId: string,
  serverKey: string,
  _random: typeof random,
  clockOffsetMs = 0,
): typeof fetch {
  return async (url, init) => {
    const client = createLanIdentity();
    const id = randomBytes(32).toString("hex");
    const host = createPublicKey({
      key: Buffer.concat([
        Buffer.from("302a300506032b656e032100", "hex"),
        Buffer.from(serverKey, "hex"),
      ]),
      format: "der",
      type: "spki",
    });
    const secret = diffieHellman({ privateKey: client.privateKey, publicKey: host });
    const challenge = await (
      await fetcher(`${new URL(String(url)).origin}/mobile/lan/hello`, { method: "GET" })
    ).json();
    const context = (direction: "request" | "response") =>
      Buffer.from(lanContext(environmentId, serverKey, client.publicKey, id, direction));
    const key = (direction: "request" | "response") =>
      Buffer.from(hkdfSync("sha256", secret, Buffer.from(id, "hex"), context(direction), 32));
    const cipher = createCipheriv("aes-256-gcm", key("request"), Buffer.alloc(12));
    cipher.setAAD(context("request"));
    const value = JSON.stringify({
      epoch: challenge.epoch,
      path: new URL(String(url)).pathname,
      time: Date.now() + clockOffsetMs,
      token: new Headers(init?.headers).get("Authorization")?.slice(7),
      ...(new Headers(init?.headers).get("DPoP")
        ? { proof: new Headers(init?.headers).get("DPoP") }
        : {}),
      body: init?.body,
    });
    const data = Buffer.concat([
      cipher.update(value),
      cipher.final(),
      cipher.getAuthTag(),
    ]).toString("hex");
    const response = await fetcher(`${new URL(String(url)).origin}/mobile/lan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ version: 1, id, publicKey: client.publicKey, data }),
    });
    if (!response.ok) {
      const failure = await response.json().catch(() => ({}));
      throw new Error(`Rejected ${response.status} ${failure.code ?? ""}`.trim());
    }
    const reply = await response.json();
    const bytes = Buffer.from(reply.data, "hex");
    const decipher = createDecipheriv("aes-256-gcm", key("response"), Buffer.alloc(12));
    decipher.setAAD(context("response"));
    decipher.setAuthTag(bytes.subarray(-16));
    const result = JSON.parse(
      Buffer.concat([decipher.update(bytes.subarray(0, -16)), decipher.final()]).toString(),
    );
    return new Response(result.body, { status: result.status });
  };
}

describe("encrypted mobile LAN access", () => {
  it("redeems a real ticket and carries authenticated RPC without secrets on the wire", async () => {
    const owner = "a".repeat(43);
    const device = "b".repeat(43);
    const pairing = new MobilePairing({
      environmentId: "pc",
      hasDeviceHash: () => true,
      canIssuePairing: () => true,
      issueDevice: () => ({ id: "phone", token: device }),
    });
    const ticket = await pairing.create(owner);
    let calls = 0;
    const upstream = createServer(async (request, response) => {
      if (await pairing.handle(request, response)) return;
      calls++;
      expect(request.url).toBe("/rpc");
      expect(request.headers.authorization).toBe(`Bearer ${device}`);
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      expect(JSON.parse(Buffer.concat(chunks).toString()).method).toBe("projects.list");
      response.end(JSON.stringify({ result: [{ name: "Private project" }] }));
    });
    const port = await listen(upstream);
    const identity = createLanIdentity();
    const gateway = createLanGateway(identity, "pc", () => port);
    const endpoint = `http://127.0.0.1:${await listen(gateway)}`;
    let captured: RequestInit | undefined;
    const wire: typeof fetch = async (url, init) => {
      captured = init;
      return fetch(url, init);
    };
    const encrypted = encryptedLanFetch(wire, "pc", identity.publicKey, random);
    const claim = {
      version: 1,
      environmentId: "pc",
      ticket: ticket.ticket,
      claimId: "c".repeat(43),
      deviceName: "My phone",
      proofKey: deviceProofKeyFromSeed(new Uint8Array(32).fill(4)).publicJwk,
    };
    const redeemed = await encrypted(`${endpoint}/mobile/pairing/redeem`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(claim),
    });
    expect((await redeemed.json()).result.token).toBe(device);
    expect(String(captured?.body)).not.toContain(ticket.ticket);
    expect((await pairing.status(owner, ticket.pairingId)).state).toBe("paired");
    const reply = await encrypted(`${endpoint}/rpc`, {
      method: "POST",
      headers: { Authorization: `Bearer ${device}` },
      body: JSON.stringify({ method: "projects.list" }),
    });
    expect(await reply.json()).toEqual({ result: [{ name: "Private project" }] });
    expect(new Headers(captured?.headers).has("Authorization")).toBe(false);
    expect(String(captured?.body)).not.toContain(device);
    expect(String(captured?.body)).not.toContain("projects.list");
    const replay = await fetch(`${endpoint}/mobile/lan`, captured);
    expect(replay.status).toBe(403);
    expect(calls).toBe(1);
    const tampered = JSON.parse(String(captured?.body));
    tampered.id = randomBytes(32).toString("hex");
    expect(
      (await fetch(`${endpoint}/mobile/lan`, { ...captured, body: JSON.stringify(tampered) }))
        .status,
    ).toBe(403);
    gateway.closeAllConnections();
    await new Promise<void>((resolve) => gateway.close(() => resolve()));
    const restarted = createLanGateway(identity, "pc", () => port);
    const restartedEndpoint = `http://127.0.0.1:${await listen(restarted)}`;
    expect((await fetch(`${restartedEndpoint}/mobile/lan`, captured)).status).toBe(403);
    expect(calls).toBe(1);
    await pairing.close();
  });
  it("forwards the client's device proof as the DPoP header and refuses a malformed one", async () => {
    const seen: Array<string | undefined> = [];
    const port = await listen(
      createServer((request, response) => {
        seen.push(request.headers.dpop as string | undefined);
        response.end(JSON.stringify({ result: "ok" }));
      }),
    );
    const identity = createLanIdentity();
    const gateway = createLanGateway(identity, "pc", () => port);
    const endpoint = `http://127.0.0.1:${await listen(gateway)}`;
    const encrypted = encryptedLanFetch(fetch, "pc", identity.publicKey, random);
    const proof = signDeviceProof({
      seed: new Uint8Array(32).fill(4),
      token: "b".repeat(43),
      method: "POST",
      path: "/rpc",
      environmentId: "pc",
    });
    const call = (headers: Record<string, string>) =>
      encrypted(`${endpoint}/rpc`, {
        method: "POST",
        headers: { Authorization: `Bearer ${"b".repeat(43)}`, ...headers },
        body: JSON.stringify({ method: "projects.list" }),
      });
    expect((await call({ DPoP: proof })).status).toBe(200);
    expect((await call({})).status).toBe(200);
    expect(seen).toEqual([proof, undefined]);
    await expect(call({ DPoP: "not a proof" })).rejects.toThrow(/Rejected/);
    expect(seen).toHaveLength(2);
  });
  it.each(["projects.clone", "git.switch", "devices.setup", "workspace.run"])(
    "preserves the upstream deadline policy for %s",
    async (method) => {
      const deadline = ownerRpcDeadlineMs(method, {});
      const reply = Number.isFinite(deadline)
        ? { error: "Host stopped waiting.", code: "HOST_RPC_DEADLINE", delivery: "unknown" }
        : { result: "completed" };
      const status = Number.isFinite(deadline) ? 504 : 200;
      const port = await listen(
        createServer((_request, response) => response.writeHead(status).end(JSON.stringify(reply))),
      );
      const identity = createLanIdentity();
      const gateway = createLanGateway(identity, "pc", () => port);
      const endpoint = `http://127.0.0.1:${await listen(gateway)}`;
      const encrypted = encryptedLanFetch(fetch, "pc", identity.publicKey, random);
      const setTimeout = vi.spyOn(ClientRequest.prototype, "setTimeout");
      try {
        const response = await encrypted(`${endpoint}/rpc`, {
          method: "POST",
          headers: { Authorization: `Bearer ${"b".repeat(43)}` },
          body: JSON.stringify({ method }),
        });
        expect(response.status).toBe(status);
        expect(await response.json()).toEqual(reply);
        expect(setTimeout.mock.calls.map(([budget]) => budget)).toEqual(
          Number.isFinite(deadline) ? [deadline + 30_000] : [],
        );
      } finally {
        setTimeout.mockRestore();
      }
    },
  );

  it("rejects raw bearer RPC, browser origins, wrong pins and modified replies", async () => {
    let calls = 0;
    const upstream = createServer((_request, response) => {
      calls++;
      response.writeHead(401).end('{"error":"revoked"}');
    });
    const port = await listen(upstream);
    const identity = createLanIdentity();
    const gateway = createLanGateway(identity, "pc", () => port);
    const endpoint = `http://127.0.0.1:${await listen(gateway)}`;
    expect(
      (
        await fetch(`${endpoint}/rpc`, {
          method: "POST",
          headers: { Authorization: `Bearer ${"a".repeat(43)}` },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${endpoint}/mobile/lan`, {
          method: "POST",
          headers: { Origin: "https://evil.example", "Content-Type": "application/json" },
          body: "{}",
        })
      ).status,
    ).toBe(403);
    const init = {
      method: "POST",
      headers: { Authorization: `Bearer ${"a".repeat(43)}` },
      body: "{}",
    };
    const wrong = encryptedLanFetch(fetch, "pc", createLanIdentity().publicKey, random);
    await expect(wrong(`${endpoint}/rpc`, init)).rejects.toThrow();
    expect(calls).toBe(0);
    const encrypted = encryptedLanFetch(fetch, "pc", identity.publicKey, random);
    expect((await encrypted(`${endpoint}/rpc`, init)).status).toBe(401);
    const swapped: typeof fetch = async (url, options) => {
      const result = await fetch(url, options);
      if (String(url).endsWith("/hello")) return result;
      const data = await result.json();
      data.data = `${data.data[0] === "0" ? "1" : "0"}${data.data.slice(1)}`;
      return new Response(JSON.stringify(data));
    };
    await expect(
      encryptedLanFetch(swapped, "pc", identity.publicKey, random)(`${endpoint}/rpc`, init),
    ).rejects.toThrow();
  });
  it("names retryable and fixable failures and keeps 403 for authentication", async () => {
    let mode: "reset" | "huge" | "ok" = "reset";
    const upstream = createServer((request, response) => {
      if (mode === "reset") request.socket.destroy();
      else if (mode === "huge") response.end("x".repeat(16 * 1024 * 1024 + 1));
      else response.end("{}");
    });
    const port = await listen(upstream);
    const identity = createLanIdentity();
    const gateway = createLanGateway(identity, "pc", () => port);
    const endpoint = `http://127.0.0.1:${await listen(gateway)}`;
    const init = {
      method: "POST",
      headers: { Authorization: `Bearer ${"a".repeat(43)}` },
      body: "{}",
    };
    const call = (offset = 0, key = identity.publicKey) =>
      encryptedLanFetch(fetch, "pc", key, random, offset)(`${endpoint}/rpc`, init);
    await expect(call()).rejects.toThrow("Rejected 502 upstream-failed");
    mode = "huge";
    await expect(call()).rejects.toThrow("Rejected 413 response-too-large");
    mode = "ok";
    await expect(call(5 * 60_000)).rejects.toThrow("Rejected 400 clock-skew");
    await expect(call(-5 * 60_000)).rejects.toThrow("Rejected 400 clock-skew");
    await expect(call(0, createLanIdentity().publicKey)).rejects.toThrow("Rejected 403");
    expect((await call()).status).toBe(200);
  });
  it("keeps status read-only and does not bind arbitrary addresses", async () => {
    const folder = await mkdtemp(join(tmpdir(), "bycoda-mobile-lan-"));
    folders.push(folder);
    const file = join(folder, "mobile-lan.json");
    const access = new MobileLanAccess(
      file,
      "pc",
      () => 3776,
      () => ["192.168.1.20"],
    );
    expect(await access.status()).toMatchObject({
      mode: "lan",
      state: "setup-required",
      addresses: ["192.168.1.20"],
    });
    await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await access.enable("8.8.8.8")).toMatchObject({ state: "setup-required" });
    expect(await access.enable("192.168.1.21")).toMatchObject({ state: "setup-required" });
    await access.close();
    await expect(access.enable()).rejects.toThrow("closing");
  });

  it("can describe the route without starting the Windows network hint probe", async () => {
    const folder = await mkdtemp(join(tmpdir(), "bycoda-mobile-lan-"));
    folders.push(folder);
    const access = new MobileLanAccess(
      join(folder, "mobile-lan.json"),
      "pc",
      () => 3776,
      () => ["192.168.1.20"],
    );
    const hint = vi.spyOn(mobileNetwork, "windowsNetworkHint").mockResolvedValue("hint");
    try {
      const lightweight = await access.status({ includeNetworkHint: false });
      expect(hint).not.toHaveBeenCalled();
      expect(await access.status()).toEqual({ ...lightweight, networkHint: "hint" });
      expect(hint).toHaveBeenCalledOnce();
    } finally {
      hint.mockRestore();
    }
  });
  it("persists an explicitly enabled listener, resumes its pin and disables only LAN access", async () => {
    const folder = await mkdtemp(join(tmpdir(), "bycoda-mobile-lan-"));
    folders.push(folder);
    const file = join(folder, "mobile-lan.json");
    const bindings: unknown[][] = [];
    const make: typeof createLanGateway = () => {
      const gateway = createServer();
      vi.spyOn(gateway, "listen").mockImplementation((...args: unknown[]) => {
        bindings.push(args.slice(0, 2));
        (args.at(-1) as () => void)();
        return gateway;
      });
      vi.spyOn(gateway, "address").mockReturnValue({
        address: "192.168.1.20",
        port: 43210,
        family: "IPv4",
      });
      return gateway;
    };
    const first = new MobileLanAccess(
      file,
      "pc",
      () => 3776,
      () => ["192.168.1.20"],
      make,
    );
    const [a, b] = await Promise.all([first.enable(), first.enable()]);
    expect(a).toEqual(b);
    expect(a).toMatchObject({ state: "ready", endpoint: "http://192.168.1.20:43210" });
    // First enable takes the environment's stable port, not an OS-assigned dynamic one.
    expect(bindings).toEqual([[stablePortCandidates("pc", 0)[0], "192.168.1.20"]]);
    await first.close();
    const resumed = new MobileLanAccess(
      file,
      "pc",
      () => 3776,
      () => ["192.168.1.20"],
      make,
    );
    await resumed.start();
    expect(await resumed.status()).toMatchObject({ lanKey: a.lanKey, state: "ready" });
    expect(bindings[1]).toEqual([43210, "192.168.1.20"]);
    expect(await resumed.disable()).toMatchObject({ state: "setup-required" });
    expect(JSON.parse(await readFile(file, "utf8")).enabled).toBe(false);
    await resumed.close();
    const disabled = new MobileLanAccess(
      file,
      "pc",
      () => 3776,
      () => ["192.168.1.20"],
      make,
    );
    await disabled.start();
    expect(bindings).toHaveLength(2);
    await disabled.close();
  });

  it("retries an unreadable saved-state load and preserves the exact saved port when it is busy", async () => {
    const folder = await mkdtemp(join(tmpdir(), "bycoda-mobile-lan-"));
    folders.push(folder);
    const file = join(folder, "mobile-lan.json");
    // A directory at the target path causes EISDIR on readFile, which readStateFile rethrows.
    await mkdir(file);
    const ports: number[] = [];
    const make: typeof createLanGateway = () => {
      const gateway = createServer();
      vi.spyOn(gateway, "listen").mockImplementation((...args: unknown[]) => {
        const port = args[0] as number;
        ports.push(port);
        if (port === 43210) {
          queueMicrotask(() =>
            gateway.emit("error", Object.assign(new Error("busy"), { code: "EADDRINUSE" })),
          );
          return gateway;
        }
        (args.at(-1) as () => void)();
        return gateway;
      });
      vi.spyOn(gateway, "address").mockReturnValue({
        address: "192.168.1.20",
        port: 50000,
        family: "IPv4",
      });
      return gateway;
    };
    const access = new MobileLanAccess(
      file,
      "pc",
      () => 3776,
      () => ["192.168.1.20"],
      make,
    );
    await expect(access.status()).rejects.toThrow();
    await rm(file, { recursive: true, force: true });
    await writeFile(
      file,
      JSON.stringify({
        key: createLanIdentity().encoded,
        enabled: true,
        address: "192.168.1.20",
        port: 43210,
      }),
    );
    await access.start();
    expect(ports).toEqual([43210]);
    const status = await access.status();
    expect(status).toMatchObject({
      state: "unavailable",
      reason: "The saved mobile port (43210) is in use. Free port 43210 and retry.",
    });
    expect(status.endpoint).toBeUndefined();
    expect(JSON.parse(await readFile(file, "utf8")).port).toBe(43210);
    await access.close();
  });

  it.each([
    {
      label: "empty mobile-lan.json",
      filename: "mobile-lan.json",
      mode: "lan" as const,
      address: "192.168.1.20",
      payload: "",
    },
    {
      label: "truncated mobile-lan.json",
      filename: "mobile-lan.json",
      mode: "lan" as const,
      address: "192.168.1.20",
      payload: '{"enabled":true',
    },
    {
      label: "invalid-shape mobile-lan.json",
      filename: "mobile-lan.json",
      mode: "lan" as const,
      address: "192.168.1.20",
      payload: JSON.stringify({ enabled: "yes", key: 123 }),
    },
    {
      label: "invalid-key mobile-lan.json",
      filename: "mobile-lan.json",
      mode: "lan" as const,
      address: "192.168.1.20",
      payload: JSON.stringify({ enabled: true, key: "not-a-valid-key" }),
    },
    {
      label: "empty mobile-tailnet.json",
      filename: "mobile-tailnet.json",
      mode: "tailscale" as const,
      address: "100.64.0.10",
      payload: "",
    },
    {
      label: "corrupt mobile-tailnet.json",
      filename: "mobile-tailnet.json",
      mode: "tailscale" as const,
      address: "100.64.0.10",
      payload: "{not json",
    },
  ])(
    "quarantines $label, treats phone access as disabled, and recovers on enable",
    async ({ filename, mode, address, payload }) => {
      const folder = await mkdtemp(join(tmpdir(), "bycoda-mobile-lan-"));
      folders.push(folder);
      const file = join(folder, filename);
      await writeFile(file, payload);
      const make: typeof createLanGateway = () => {
        const gateway = createServer();
        vi.spyOn(gateway, "listen").mockImplementation((...args: unknown[]) => {
          (args.at(-1) as () => void)();
          return gateway;
        });
        vi.spyOn(gateway, "address").mockReturnValue({
          address,
          port: 25010,
          family: "IPv4",
        });
        return gateway;
      };
      const access = new MobileLanAccess(
        file,
        "pc",
        () => 3776,
        () => [address],
        make,
        undefined,
        mode,
      );
      await expect(access.start()).resolves.toBeUndefined();
      expect(await access.status()).toMatchObject({
        mode,
        state: "setup-required",
        addresses: [address],
      });
      expect(await access.disable()).toMatchObject({
        mode,
        state: "setup-required",
        addresses: [address],
      });
      const entries = await readdir(folder);
      const evidence = entries.filter((name) => name.startsWith(`${filename}.corrupt-`));
      expect(evidence).toHaveLength(1);
      expect(await readFile(join(folder, evidence[0]), "utf8")).toBe(payload);

      const enabled = await access.enable();
      expect(enabled).toMatchObject({
        mode,
        state: "ready",
        endpoint: `http://${address}:25010`,
      });
      const persisted = JSON.parse(await readFile(file, "utf8")) as {
        enabled: boolean;
        address: string;
        port: number;
        key: string;
      };
      expect(persisted).toMatchObject({ enabled: true, address, port: 25010 });
      expect(typeof persisted.key).toBe("string");
      expect((await readdir(folder)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
      await access.close();

      // A fresh instance starts cleanly from the repaired state file.
      const restarted = new MobileLanAccess(
        file,
        "pc",
        () => 3776,
        () => [address],
        make,
        undefined,
        mode,
      );
      await restarted.start();
      expect(await restarted.status()).toMatchObject({
        mode,
        state: "ready",
        lanKey: enabled.lanKey,
      });
      await restarted.close();
    },
  );

  it("persists state atomically with restrictive permissions and no leftover temp files", async () => {
    const folder = await mkdtemp(join(tmpdir(), "bycoda-mobile-lan-"));
    folders.push(folder);
    const stateDir = join(folder, "nested");
    const file = join(stateDir, "mobile-lan.json");
    const make: typeof createLanGateway = () => {
      const gateway = createServer();
      vi.spyOn(gateway, "listen").mockImplementation((...args: unknown[]) => {
        (args.at(-1) as () => void)();
        return gateway;
      });
      vi.spyOn(gateway, "address").mockReturnValue({
        address: "192.168.1.20",
        port: 25020,
        family: "IPv4",
      });
      return gateway;
    };
    const access = new MobileLanAccess(
      file,
      "pc",
      () => 3776,
      () => ["192.168.1.20"],
      make,
    );
    await access.enable();
    await access.disable();
    const saved = JSON.parse(await readFile(file, "utf8")) as {
      enabled: boolean;
      address: string;
      port: number;
    };
    expect(saved).toMatchObject({ enabled: false, address: "192.168.1.20", port: 25020 });
    expect(await readdir(stateDir)).toEqual(["mobile-lan.json"]);
    if (process.platform !== "win32") {
      expect((await stat(stateDir)).mode & 0o777).toBe(0o700);
      expect((await stat(file)).mode & 0o777).toBe(0o600);
    }
    await access.close();
  });

  it("answers LAN sockets past the admission cap with 429 instead of dropping them silently", async () => {
    const gateway = createLanGateway(createLanIdentity(), "pc", () => 1);
    const port = await listen(gateway);
    const held: Socket[] = [];
    try {
      for (let index = 0; index < GATEWAY_ADMISSION.maxAdmitted; index++) {
        const accepted = once(gateway, "connection");
        const socket = connect({ host: "127.0.0.1", port });
        socket.on("error", () => {});
        held.push(socket);
        await accepted;
      }
      const refused = connect({ host: "127.0.0.1", port });
      refused.setEncoding("utf8");
      refused.on("error", () => {});
      let text = "";
      refused.on("data", (chunk: string) => (text += chunk));
      await once(refused, "close");
      expect(text).toMatch(/^HTTP\/1\.1 429 Too Many Requests\r\nRetry-After: 1\r\n/);
    } finally {
      for (const socket of held) socket.destroy();
    }
  });
});
