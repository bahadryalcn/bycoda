import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { request, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOST_PROTOCOL_VERSION } from "../../../src/features/connections/model/protocol";
import { HostEngine } from "../../engine";
import { PushNotifications } from "../../push/push-service";
import { MOBILE_INGRESS_HEADER } from "../../security/ingress";
import { createHostServer } from "../../server";
import { HostStore } from "../../store";
import type { TunnelEvent } from "../../tunnels/tunnel-providers";
import { ExternalTunnels } from "../../tunnels/tunnels";
import { McpHub } from "../hub/hub";
import { inventoryFiles } from "../hub/inventory-sources";
import { McpTokens } from "../mcp-tokens";

// Synthetic fixture addresses: the public tunnel origin is never contacted.
const PUBLIC = "https://remote-fixture.trycloudflare.com";
const PUBLIC_HOST = new URL(PUBLIC).host;
const REDIRECT = "http://127.0.0.1:53682/callback";
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0)) await fn();
  vi.restoreAllMocks();
});

type Reply = { status: number; headers: IncomingHttpHeaders; text: string; body: any };
type Target = "local" | "remote";

async function setup() {
  vi.spyOn(PushNotifications.prototype, "mcpConsent").mockResolvedValue();
  const dir = mkdtempSync(join(tmpdir(), "bycoda-mcp-remote-"));
  const store = new HostStore(join(dir, "host.db"));
  const project = await store.addProject(dir, "Remote test");
  const engine = new HostEngine(store, {});
  const mcpHub = new McpHub({
    dataDir: dir,
    files: inventoryFiles({}, dir),
    accountDirs: async () => ({ claude: [], codex: [] }),
    projectCwd: async (id) => (await store.project(id).catch(() => undefined))?.cwd,
  });
  const callbacks: ((event: TunnelEvent) => void)[] = [];
  let ingressPort: number | undefined;
  // The tunnel's local target is the ingress listener, like the real Host wiring.
  const ingressUrl = () => `http://127.0.0.1:${ingressPort}`;
  const tunnels = new ExternalTunnels(join(dir, "tunnels"), store.environmentId, ingressUrl, {
    credentials: { get: vi.fn(async () => undefined), set: vi.fn(), delete: vi.fn() },
    executable: vi.fn(async () => "/test/provider"),
    probe: vi.fn(async () => true),
    install: vi.fn(async () => "/x"),
    funnelPort: vi.fn(async () => 8443),
    launch: vi.fn((_command, emit: (event: TunnelEvent) => void) => {
      callbacks.push(emit);
      return { stop: vi.fn(async () => emit({ type: "exit" })) };
    }),
  });
  const server = await createHostServer(
    engine,
    [],
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    tunnels,
    undefined,
    mcpHub,
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  while (server.tunnelIngress.port() === undefined) await new Promise((r) => setTimeout(r, 5));
  const port = (server.address() as AddressInfo).port;
  const local = `http://127.0.0.1:${port}`;
  ingressPort = server.tunnelIngress.port();
  await tunnels.start({ provider: "cloudflare", target: "host" });
  callbacks[0]!({ type: "ready", publicUrl: PUBLIC });
  await new Promise((resolve) => setTimeout(resolve, 20));
  const device = await store.issueDevice("Owner");
  cleanup.push(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    await server.closeResources();
    await tunnels.close();
    await engine.close();
    await store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  /** One request with an explicit Host header; `remote` goes through the tunnel ingress. */
  const send = (
    target: Target,
    method: string,
    path: string,
    headers: Record<string, string> = {},
    body?: string,
  ) =>
    new Promise<Reply>((resolve, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port: target === "remote" ? server.tunnelIngress.port() : port,
          method,
          path,
          agent: false,
          headers: { Host: target === "remote" ? PUBLIC_HOST : `127.0.0.1:${port}`, ...headers },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            let body: unknown;
            try {
              body = JSON.parse(text);
            } catch {
              body = undefined;
            }
            resolve({ status: res.statusCode!, headers: res.headers, text, body });
          });
        },
      );
      req.on("error", reject);
      req.end(body);
    });
  const rpc = async (method: string, params: object = {}) => {
    const res = await fetch(`${local}/rpc`, {
      method: "POST",
      headers: { Authorization: `Bearer ${device.token}` },
      body: JSON.stringify({
        version: HOST_PROTOCOL_VERSION,
        environmentId: store.environmentId,
        method,
        params,
      }),
    });
    return (await res.json()) as any;
  };
  const issuerOf = (target: Target) => (target === "remote" ? PUBLIC : local);
  const mcp = (
    target: Target,
    token: string | undefined,
    route = "/mcp",
    headers: Record<string, string> = {},
  ) =>
    send(
      target,
      "POST",
      route,
      {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...headers,
      },
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping", params: {} }),
    );
  const token = (target: Target, form: Record<string, string>) =>
    send(
      target,
      "POST",
      "/oauth/token",
      { "Content-Type": "application/x-www-form-urlencoded" },
      new URLSearchParams(form).toString(),
    );
  /** Registers a client, approves its consent with the match code and returns the token pair. */
  const connect = async (target: Target, resource = "/mcp") => {
    const registered = await send(
      target,
      "POST",
      "/oauth/register",
      { "Content-Type": "application/json" },
      JSON.stringify({ redirect_uris: [REDIRECT], client_name: `${target} client` }),
    );
    expect(registered.status).toBe(201);
    const clientId = registered.body.client_id as string;
    const verifier = randomBytes(32).toString("base64url");
    const params = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      state: "fixture-state",
      resource: `${issuerOf(target)}${resource}`,
    });
    const page = await send(target, "GET", `/oauth/authorize?${params}`, {
      "Accept-Language": "en",
    });
    expect(page.status).toBe(200);
    const config = JSON.parse(page.text.match(/const c=(\{.*?\});const s=/)![1]!);
    const code = page.text.match(/<div class="code" id="code">([A-Z0-9]{6})<\/div>/)![1]!;
    const poll = () =>
      send(
        target,
        "POST",
        "/oauth/consent",
        { "Content-Type": "application/json", Origin: issuerOf(target) },
        JSON.stringify({ id: config.id, nonce: config.nonce }),
      );
    expect((await poll()).body).toEqual({ status: "pending" });
    const decided = await rpc("mcp.oauth.consents.decide", {
      id: config.id,
      approve: true,
      code,
      projectId: project.id,
      scopes: ["conversation:read"],
      expiresInDays: 30,
    });
    expect(decided.result).toEqual({ status: "approved" });
    const redirect = new URL((await poll()).body.redirect);
    expect(redirect.searchParams.get("iss")).toBe(issuerOf(target));
    const exchange = {
      grant_type: "authorization_code",
      code: redirect.searchParams.get("code")!,
      redirect_uri: REDIRECT,
      client_id: clientId,
      code_verifier: verifier,
    };
    return { clientId, exchange, consentId: config.id as string };
  };
  const issue = async (target: Target, resource = "/mcp") => {
    const flow = await connect(target, resource);
    const issued = await token(target, flow.exchange);
    expect(issued.status).toBe(200);
    return { ...flow, tokens: issued.body as { access_token: string; refresh_token: string } };
  };
  return {
    store,
    project,
    server,
    tunnels,
    local,
    send,
    rpc,
    mcp,
    token,
    connect,
    issue,
  };
}

const OAUTH_ROUTES: [string, string][] = [
  ["GET", "/.well-known/oauth-authorization-server"],
  ["GET", "/.well-known/oauth-protected-resource/mcp"],
  ["POST", "/oauth/register"],
  ["GET", "/oauth/authorize?client_id=x"],
  ["POST", "/oauth/consent"],
  ["POST", "/oauth/token"],
  ["POST", "/oauth/revoke"],
];

describe("remote MCP access through the public tunnel", () => {
  it("is off by default: every remote OAuth and MCP route refuses", async () => {
    const s = await setup();
    expect((await s.rpc("mcp.remote.status")).result).toEqual({ enabled: false, urls: [] });
    for (const [method, path] of OAUTH_ROUTES)
      expect((await s.send("remote", method, path)).status, path).toBe(404);
    const manual = await new McpTokens(s.store).create({
      name: "Manual",
      projectId: s.project.id,
      scopes: { conversation: ["read"] },
      expiresAt: Date.now() + 60_000,
    });
    for (const route of ["/mcp", "/mcp/conversation"])
      expect((await s.mcp("remote", manual.token, route)).status).toBe(403);
    // Local access is unchanged.
    expect((await s.mcp("local", manual.token)).status).toBe(200);
  });

  it("admits only the configured public Host through the tunnel ingress", async () => {
    const s = await setup();
    expect((await s.rpc("mcp.remote.set", { enabled: true })).result).toEqual({
      enabled: true,
      urls: [`${PUBLIC}/mcp`],
    });
    const metadata = "/.well-known/oauth-authorization-server";
    const served = await s.send("remote", "GET", metadata, {
      // Forwarded headers never choose the issuer.
      "X-Forwarded-Host": "evil.example",
      "X-Forwarded-Proto": "http",
      Forwarded: "host=evil.example;proto=http",
    });
    expect(served.status).toBe(200);
    expect(served.body).toMatchObject({
      issuer: PUBLIC,
      authorization_endpoint: `${PUBLIC}/oauth/authorize`,
      token_endpoint: `${PUBLIC}/oauth/token`,
      registration_endpoint: `${PUBLIC}/oauth/register`,
    });
    expect(served.text).not.toContain("evil.example");
    expect(served.headers["access-control-allow-origin"]).toBe("*");
    expect(served.headers["access-control-allow-credentials"]).toBeUndefined();
    const resource = await s.send("remote", "GET", "/.well-known/oauth-protected-resource");
    expect(resource.body).toMatchObject({
      resource: `${PUBLIC}/mcp`,
      authorization_servers: [PUBLIC],
    });
    // Another Host name through the tunnel, or the public Host on the loopback listener or
    // claiming the phone listener, gets nothing.
    for (const host of ["evil.example", `${PUBLIC_HOST}.evil.example`, "127.0.0.1"])
      expect((await s.send("remote", "GET", metadata, { Host: host })).status, host).toBe(404);
    expect((await s.send("local", "GET", metadata, { Host: PUBLIC_HOST })).status).toBe(404);
    expect(
      (await s.send("local", "GET", metadata, { [MOBILE_INGRESS_HEADER]: "forged" })).status,
    ).toBe(404);
    expect((await s.mcp("remote", undefined, "/mcp", { Host: "evil.example" })).status).toBe(403);
    expect(
      (await s.mcp("local", undefined, "/mcp", { Host: PUBLIC_HOST, [MOBILE_INGRESS_HEADER]: "x" }))
        .status,
    ).toBe(403);
    // The loopback issuer is unchanged.
    expect((await s.send("local", "GET", metadata)).body.issuer).toBe(s.local);
  });

  it("accepts remote OAuth tokens only, bound to the public resource", async () => {
    const s = await setup();
    await s.rpc("mcp.remote.set", { enabled: true });
    const remote = await s.issue("remote");
    const access = remote.tokens.access_token;
    expect((await s.mcp("remote", access)).status).toBe(200);
    // A remote token is refused on this computer and on another remote route.
    expect((await s.mcp("local", access)).status).toBe(401);
    expect((await s.mcp("remote", access, "/mcp/social")).status).toBe(401);
    // A token issued to a local client is refused remotely, like manual tokens and
    // session principals.
    const local = await s.issue("local");
    expect((await s.mcp("local", local.tokens.access_token)).status).toBe(200);
    const refused = await s.mcp("remote", local.tokens.access_token);
    expect(refused.status).toBe(401);
    expect(refused.headers["www-authenticate"]).toBe(
      `Bearer error="invalid_token", resource_metadata="${PUBLIC}/.well-known/oauth-protected-resource/mcp"`,
    );
    const manual = await new McpTokens(s.store).create({
      name: "Manual",
      projectId: s.project.id,
      scopes: { conversation: ["read"] },
      expiresAt: Date.now() + 60_000,
    });
    expect((await s.mcp("remote", manual.token)).status).toBe(401);
    vi.spyOn(s.server.assistant, "threadBinding").mockResolvedValue({
      id: "room-remote",
      projectId: s.project.id,
    });
    const principal = await s.server.conversationAccess.issueThreadGrant(
      "room-remote",
      s.project.id,
    );
    expect((await s.mcp("local", principal.token, "/mcp/conversation")).status).toBe(200);
    expect((await s.mcp("remote", principal.token, "/mcp/conversation")).status).toBe(401);
    const missing = await s.mcp("remote", undefined);
    expect(missing.status).toBe(401);
    expect(missing.headers["www-authenticate"]).toBe(
      `Bearer resource_metadata="${PUBLIC}/.well-known/oauth-protected-resource/mcp"`,
    );
    // Wired Hub servers stay on this computer, whatever the credential.
    for (const credential of [access, principal.token])
      expect((await s.mcp("remote", credential, "/mcp/ext/github")).status).toBe(404);
    // A browser page of another origin is refused.
    expect((await s.mcp("remote", access, "/mcp", { Origin: "https://evil.example" })).status).toBe(
      403,
    );
    expect((await s.mcp("remote", access, "/mcp", { Origin: PUBLIC })).status).toBe(200);
  });

  it("keeps codes and refresh tokens on the address that issued them", async () => {
    const s = await setup();
    await s.rpc("mcp.remote.set", { enabled: true });
    const remote = await s.connect("remote");
    expect((await s.token("local", remote.exchange)).body.error).toBe("invalid_grant");
    const local = await s.issue("local");
    const refresh = (target: "local" | "remote", flow: { clientId: string }, value: string) =>
      s.token(target, {
        grant_type: "refresh_token",
        refresh_token: value,
        client_id: flow.clientId,
      });
    expect((await refresh("remote", local, local.tokens.refresh_token)).body.error).toBe(
      "invalid_grant",
    );
    const issued = await s.issue("remote");
    const rotated = await refresh("remote", issued, issued.tokens.refresh_token);
    expect(rotated.status).toBe(200);
    expect((await s.mcp("remote", rotated.body.access_token)).status).toBe(200);
    // A remote resource cannot be requested from the loopback issuer and vice versa.
    const wrong = await s.token("local", {
      grant_type: "refresh_token",
      refresh_token: rotated.body.refresh_token,
      client_id: issued.clientId,
      resource: `${PUBLIC}/mcp`,
    });
    expect(wrong.body.error).toBe("invalid_target");
  });

  it("stops remote use while off and resumes when the owner turns it back on", async () => {
    const s = await setup();
    await s.rpc("mcp.remote.set", { enabled: true });
    const issued = await s.issue("remote");
    expect((await s.mcp("remote", issued.tokens.access_token)).status).toBe(200);
    expect((await s.rpc("mcp.remote.set", { enabled: false })).result).toEqual({
      enabled: false,
      urls: [],
    });
    expect((await s.mcp("remote", issued.tokens.access_token)).status).toBe(403);
    expect(
      (
        await s.token("remote", {
          grant_type: "refresh_token",
          refresh_token: issued.tokens.refresh_token,
          client_id: issued.clientId,
        })
      ).status,
    ).toBe(404);
    await s.rpc("mcp.remote.set", { enabled: true });
    expect((await s.mcp("remote", issued.tokens.access_token)).status).toBe(200);
    // Without a live public tunnel nothing is admitted, even while on.
    const id = (await s.tunnels.status()).tunnels[0]!.id;
    await s.tunnels.stop({ id });
    expect((await s.rpc("mcp.remote.status")).result).toEqual({ enabled: true, urls: [] });
    expect((await s.mcp("remote", issued.tokens.access_token)).status).toBe(403);
    // Owner input is validated.
    expect((await s.rpc("mcp.remote.set", { enabled: "yes" })).error).toBeTruthy();
  });

  it("applies lower per-token limits to remote clients", async () => {
    const s = await setup();
    await s.rpc("mcp.remote.set", { enabled: true });
    const issued = await s.issue("remote");
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 61; attempt++)
      statuses.push((await s.mcp("remote", issued.tokens.access_token)).status);
    expect(statuses.slice(0, 60).every((status) => status === 200)).toBe(true);
    const limited = await s.mcp("remote", issued.tokens.access_token);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);
    // Remote load does not spend the local allowance.
    const local = await s.issue("local");
    expect((await s.mcp("local", local.tokens.access_token)).status).toBe(200);
  });
});
