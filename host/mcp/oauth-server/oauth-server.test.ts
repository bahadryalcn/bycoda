import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOST_PROTOCOL_VERSION } from "../../../src/features/connections/model/protocol";
import { HostEngine } from "../../engine";
import { PushNotifications } from "../../push/push-service";
import { createTunnelIngress, MOBILE_INGRESS_HEADER } from "../../security/ingress";
import { createHostServer } from "../../server";
import { HostStore } from "../../store";
import { McpHub } from "../hub/hub";
import { inventoryFiles } from "../hub/inventory-sources";
import { McpTokens } from "../mcp-tokens";

const REDIRECT = "http://127.0.0.1:53682/callback";
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0)) await fn();
  vi.restoreAllMocks();
});

function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

async function setup() {
  const pushed = vi.spyOn(PushNotifications.prototype, "mcpConsent").mockResolvedValue();
  const dir = mkdtempSync(join(tmpdir(), "bycoda-mcp-oauth-"));
  const store = new HostStore(join(dir, "host.db"));
  const project = await store.addProject(dir, "OAuth test");
  const engine = new HostEngine(store, {
    codex: {
      send: async () => {},
      stop: async () => {},
      cancel: async () => {},
      bind: () => {},
      approve: () => {},
      answer: () => {},
    },
  });
  const mcpHub = new McpHub({
    dataDir: dir,
    files: inventoryFiles({}, dir),
    accountDirs: async () => ({ claude: [], codex: [] }),
    projectCwd: async (id) => (await store.project(id).catch(() => undefined))?.cwd,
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
    undefined,
    undefined,
    mcpHub,
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const device = await store.issueDevice("Owner");
  cleanup.push(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    await server.closeResources();
    await engine.close();
    await store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  const rpc = async (method: string, params: object = {}, token = device.token) => {
    const res = await fetch(`${url}/rpc`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        version: HOST_PROTOCOL_VERSION,
        environmentId: store.environmentId,
        method,
        params,
      }),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  const mcp = async (token: string | undefined, route = "/mcp") =>
    await fetch(url + route, {
      method: "POST",
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
  const register = async (
    body: object = { redirect_uris: [REDIRECT], client_name: "Test client" },
  ) => {
    const res = await fetch(`${url}/oauth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  const authorize = async (params: Record<string, string>) => {
    const res = await fetch(`${url}/oauth/authorize?${new URLSearchParams(params)}`, {
      redirect: "manual",
      headers: { "Accept-Language": "en" },
    });
    return { status: res.status, headers: res.headers, html: await res.text() };
  };
  const poll = async (id: string, nonce: string, origin = url) => {
    const res = await fetch(`${url}/oauth/consent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin },
      body: JSON.stringify({ id, nonce }),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  const token = async (form: Record<string, string>) => {
    const res = await fetch(`${url}/oauth/token`, {
      method: "POST",
      body: new URLSearchParams(form),
    });
    return { status: res.status, headers: res.headers, body: (await res.json()) as any };
  };
  /** Registers, opens the consent page and lets it report in once. */
  const start = async (
    options: { resource?: string; scope?: string; clientId?: string; redirectUri?: string } = {},
  ) => {
    const clientId = options.clientId ?? (await register()).body.client_id;
    const { verifier, challenge } = pkce();
    const state = randomBytes(8).toString("hex");
    const page = await authorize({
      response_type: "code",
      client_id: clientId,
      redirect_uri: options.redirectUri ?? REDIRECT,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state,
      resource: `${url}${options.resource ?? "/mcp/conversation"}`,
      ...(options.scope ? { scope: options.scope } : {}),
    });
    expect(page.status).toBe(200);
    const config = JSON.parse(page.html.match(/const c=(\{.*?\});const s=/)![1]!);
    const code = page.html.match(/<div class="code" id="code">([A-Z0-9]{6})<\/div>/)![1]!;
    expect((await poll(config.id, config.nonce)).body).toEqual({ status: "pending" });
    return {
      clientId,
      verifier,
      state,
      page,
      id: config.id as string,
      nonce: config.nonce as string,
      code,
    };
  };
  /** Approves a started consent and redeems its code. */
  const connect = async (
    options: {
      resource?: string;
      scope?: string;
      scopes?: string[];
      clientId?: string;
      redirectUri?: string;
    } = {},
  ) => {
    const flow = await start(options);
    const decided = await rpc("mcp.oauth.consents.decide", {
      id: flow.id,
      approve: true,
      code: flow.code,
      projectId: project.id,
      scopes: options.scopes ?? ["conversation:read"],
      expiresInDays: 30,
    });
    expect(decided.body.result).toEqual({ status: "approved" });
    const approved = await poll(flow.id, flow.nonce);
    expect(approved.body.status).toBe("approved");
    const redirect = new URL(approved.body.redirect);
    const issued = await token({
      grant_type: "authorization_code",
      code: redirect.searchParams.get("code")!,
      redirect_uri: options.redirectUri ?? REDIRECT,
      client_id: flow.clientId,
      code_verifier: flow.verifier,
    });
    expect(issued.status).toBe(200);
    return { ...flow, redirect, tokens: issued.body };
  };
  return {
    store,
    project,
    server,
    url,
    device,
    pushed,
    rpc,
    mcp,
    register,
    authorize,
    poll,
    token,
    start,
    connect,
  };
}

describe("OAuth authorization server for external MCP clients", () => {
  it("publishes RFC 8414 and RFC 9728 metadata with CORS only where allowed", async () => {
    const s = await setup();
    const server = await fetch(`${s.url}/.well-known/oauth-authorization-server`);
    expect(server.headers.get("access-control-allow-origin")).toBe("*");
    expect(server.headers.get("access-control-allow-credentials")).toBeNull();
    expect(await server.json()).toMatchObject({
      issuer: s.url,
      authorization_endpoint: `${s.url}/oauth/authorize`,
      token_endpoint: `${s.url}/oauth/token`,
      registration_endpoint: `${s.url}/oauth/register`,
      revocation_endpoint: `${s.url}/oauth/revoke`,
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      response_types_supported: ["code"],
      scopes_supported: [
        "conversation:read",
        "conversation:write",
        "runtime-logs:read",
        "social:read",
        "social:write",
        "hub:read",
      ],
    });
    expect(
      await (await fetch(`${s.url}/.well-known/oauth-protected-resource/mcp/social`)).json(),
    ).toEqual({
      resource: `${s.url}/mcp/social`,
      authorization_servers: [s.url],
      scopes_supported: ["social:read", "social:write"],
      bearer_methods_supported: ["header"],
      resource_name: "bycoda",
    });
    expect(
      (await (await fetch(`${s.url}/.well-known/oauth-protected-resource`)).json()).resource,
    ).toBe(`${s.url}/mcp`);
    expect((await fetch(`${s.url}/.well-known/oauth-protected-resource/mcp/ext`)).status).toBe(404);
    const preflight = await fetch(`${s.url}/oauth/token`, { method: "OPTIONS" });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
    const revoke = await fetch(`${s.url}/oauth/revoke`, { method: "POST" });
    expect(revoke.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("registers public clients only, within size and rate limits", async () => {
    const s = await setup();
    const ok = await s.register({ redirect_uris: [REDIRECT, "https://client.example/cb"] });
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({
      redirect_uris: [REDIRECT, "https://client.example/cb"],
      token_endpoint_auth_method: "none",
    });
    expect(ok.body.client_secret).toBeUndefined();
    for (const uri of ["myapp://cb", "https://a.example/cb#x", "http://a.example/cb"])
      expect((await s.register({ redirect_uris: [uri] })).body.error).toBe("invalid_redirect_uri");
    const large = await s.register({ redirect_uris: [REDIRECT], client_name: "x".repeat(5000) });
    expect(large.status).toBe(400);
    const text = await fetch(`${s.url}/oauth/register`, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({ redirect_uris: [REDIRECT] }),
    });
    expect(text.status).toBe(400);
    let status = 0;
    for (let attempt = 0; attempt < 20 && status !== 429; attempt++)
      status = (await s.register()).status;
    expect(status).toBe(429);
  });

  it("renders authorization errors as a page until the client completed an approval, then redirects", async () => {
    const s = await setup();
    const clientId = (await s.register()).body.client_id;
    const { challenge } = pkce();
    const base = {
      response_type: "code",
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "fixture-state",
      resource: `${s.url}/mcp`,
    };
    for (const params of [
      { ...base, client_id: "unknown" },
      { ...base, redirect_uri: "http://127.0.0.1:53682/other" },
      { ...base, redirect_uri: `${REDIRECT}/` },
      { ...base, redirect_uri: "http://localhost:53682/callback" },
    ]) {
      const page = await s.authorize(params);
      expect(page.status).toBe(400);
      expect(page.headers.get("location")).toBeNull();
      expect(page.headers.get("content-type")).toContain("text/html");
      expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    }
    const duplicate = await fetch(
      `${s.url}/oauth/authorize?${new URLSearchParams(base)}&client_id=${clientId}`,
      { redirect: "manual" },
    );
    expect(duplicate.status).toBe(400);
    expect(duplicate.headers.get("location")).toBeNull();
    const failures = [
      [{ code_challenge: "" }, "invalid_request"],
      [{ code_challenge_method: "plain" }, "invalid_request"],
      [{ state: "" }, "invalid_request"],
      [{ response_type: "token" }, "unsupported_response_type"],
      [{ resource: `${s.url}/mcp/ext/github` }, "invalid_target"],
      [{ resource: "http://evil.example/mcp" }, "invalid_target"],
      [{ scope: "admin" }, "invalid_scope"],
    ] as const;
    // A freshly registered client's redirect proves nothing: anyone may register any https
    // address, so its errors stay on this page instead of sending the browser there.
    for (const [patch] of failures) {
      const reply = await s.authorize({ ...base, ...patch });
      expect(reply.status).toBe(400);
      expect(reply.headers.get("location")).toBeNull();
      expect(reply.headers.get("content-type")).toContain("text/html");
    }
    await s.connect({ clientId });
    for (const [patch, error] of failures) {
      const reply = await s.authorize({ ...base, ...patch });
      expect(reply.status).toBe(302);
      const location = new URL(reply.headers.get("location")!);
      expect(`${location.origin}${location.pathname}`).toBe(REDIRECT);
      expect(location.searchParams.get("error")).toBe(error);
      expect(location.searchParams.get("iss")).toBe(s.url);
    }
    const page = await s.authorize(base);
    expect(page.status).toBe(200);
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(page.headers.get("access-control-allow-origin")).toBeNull();
    expect(page.html).not.toMatch(/<button|<form/);
  });

  it("asks the owner by match code and binds the token to its resource", async () => {
    const s = await setup();
    const flow = await s.start();
    // Listed and pushed only once the page has shown its code.
    expect(s.pushed).toHaveBeenCalledTimes(1);
    expect(s.pushed).toHaveBeenCalledWith(flow.id);
    await s.poll(flow.id, flow.nonce);
    expect(s.pushed).toHaveBeenCalledTimes(1);
    expect((await s.poll(flow.id, "wrong-nonce")).status).toBe(404);
    expect((await s.poll(flow.id, flow.nonce, "http://evil.example")).status).toBe(403);
    const listed = (await s.rpc("mcp.oauth.consents.list")).body.result.consents;
    expect(listed).toEqual([
      expect.objectContaining({
        id: flow.id,
        clientName: "Test client",
        redirectHost: "127.0.0.1:53682",
        resource: "/mcp/conversation",
        scopes: ["conversation:read", "conversation:write", "hub:read"],
        attemptsLeft: 3,
      }),
    ]);
    expect(JSON.stringify(listed)).not.toContain(flow.code);
    expect(JSON.stringify(listed)).not.toContain(flow.nonce);
    // Scopes may only narrow what was requested.
    await expect(
      s.rpc("mcp.oauth.consents.decide", {
        id: flow.id,
        approve: true,
        code: flow.code,
        projectId: s.project.id,
        scopes: ["social:read"],
        expiresInDays: 7,
      }),
    ).resolves.toMatchObject({ body: { error: expect.any(String) } });
    const typed = `${flow.code.slice(0, 3).toLowerCase()}-${flow.code.slice(3)}`;
    const decide = {
      id: flow.id,
      approve: true,
      code: typed,
      projectId: s.project.id,
      scopes: ["conversation:read"],
      expiresInDays: 7,
    };
    expect((await s.rpc("mcp.oauth.consents.decide", decide)).body.result).toEqual({
      status: "approved",
    });
    // First decision wins.
    expect(
      (await s.rpc("mcp.oauth.consents.decide", { id: flow.id, approve: false })).body.result,
    ).toEqual({ status: "closed" });
    const approved = await s.poll(flow.id, flow.nonce);
    const redirect = new URL(approved.body.redirect);
    expect(redirect.searchParams.get("state")).toBe(flow.state);
    expect(redirect.searchParams.get("iss")).toBe(s.url);
    expect((await s.poll(flow.id, flow.nonce)).body).toEqual({ status: "closed" });
    const issued = await s.token({
      grant_type: "authorization_code",
      code: redirect.searchParams.get("code")!,
      redirect_uri: REDIRECT,
      client_id: flow.clientId,
      code_verifier: flow.verifier,
      resource: `${s.url}/mcp/conversation`,
    });
    expect(issued.status).toBe(200);
    expect(issued.headers.get("cache-control")).toBe("no-store");
    expect(issued.body).toMatchObject({
      token_type: "Bearer",
      expires_in: 3600,
      scope: "conversation:read",
    });
    const access = issued.body.access_token as string;
    expect(access).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect((await s.mcp(access, "/mcp/conversation")).status).toBe(200);
    // Wrong audience: a group-bound token works on its group only.
    for (const route of ["/mcp", "/mcp?scope=conversation", "/mcp/social", "/mcp/runtime-logs"])
      expect((await s.mcp(access, route)).status).toBe(401);
    // OAuth tokens never authenticate the owner RPC or the wired Hub routes.
    expect((await s.rpc("projects.list", {}, access)).status).toBe(401);
    expect((await s.mcp(access, "/mcp/ext/github")).status).toBe(401);
    // Manual tokens keep working beside OAuth tokens.
    const manual = await new McpTokens(s.store).create({
      name: "Manual",
      projectId: s.project.id,
      scopes: { conversation: ["read"] },
      expiresAt: Date.now() + 60_000,
    });
    expect((await s.mcp(manual.token, "/mcp")).status).toBe(200);
    const list = (await s.rpc("mcp.tokens.list")).body.result;
    expect(list.oauthClients).toEqual([
      expect.objectContaining({
        clientName: "Test client",
        projectId: s.project.id,
        scopes: { conversation: ["read"] },
        resource: "/mcp/conversation",
        redirectHost: "127.0.0.1:53682",
      }),
    ]);
    expect(JSON.stringify(list)).not.toContain(access);
    const revoked = await s.rpc("mcp.tokens.revoke", { id: list.oauthClients[0].id });
    expect(revoked.body.result).toEqual({ revoked: true });
    expect((await s.mcp(access, "/mcp/conversation")).status).toBe(401);
    expect(
      (
        await s.token({
          grant_type: "refresh_token",
          refresh_token: issued.body.refresh_token,
          client_id: flow.clientId,
        })
      ).body.error,
    ).toBe("invalid_grant");
  });

  it("refuses a PKCE mismatch and a replayed code revokes what the code issued", async () => {
    const s = await setup();
    const first = await s.connect();
    const replay = await s.token({
      grant_type: "authorization_code",
      code: first.redirect.searchParams.get("code")!,
      redirect_uri: REDIRECT,
      client_id: first.clientId,
      code_verifier: first.verifier,
    });
    expect(replay.body.error).toBe("invalid_grant");
    expect((await s.mcp(first.tokens.access_token, "/mcp/conversation")).status).toBe(401);

    const second = await s.start({ clientId: first.clientId });
    await s.rpc("mcp.oauth.consents.decide", {
      id: second.id,
      approve: true,
      code: second.code,
      projectId: s.project.id,
      scopes: ["conversation:read"],
      expiresInDays: 1,
    });
    const code = new URL((await s.poll(second.id, second.nonce)).body.redirect).searchParams.get(
      "code",
    )!;
    const exchange = (patch: Record<string, string>) =>
      s.token({
        grant_type: "authorization_code",
        code,
        redirect_uri: REDIRECT,
        client_id: first.clientId,
        code_verifier: second.verifier,
        ...patch,
      });
    expect((await exchange({ code_verifier: pkce().verifier })).body.error).toBe("invalid_grant");
    // A code is spent by its first presentation.
    expect((await exchange({})).body.error).toBe("invalid_grant");
    expect((await exchange({ client_id: "unknown" })).body.error).toBe("invalid_client");
  });

  it("locks a consent after three wrong match codes and denies it to the browser", async () => {
    const s = await setup();
    const flow = await s.start();
    const attempt = async (code: string) =>
      (
        await s.rpc("mcp.oauth.consents.decide", {
          id: flow.id,
          approve: true,
          code,
          projectId: s.project.id,
          scopes: ["conversation:read"],
          expiresInDays: 1,
        })
      ).body.result;
    const wrong = flow.code === "AAAAAA" ? "BBBBBB" : "AAAAAA";
    expect(await attempt(wrong)).toEqual({ status: "mismatch", attemptsLeft: 2 });
    expect(await attempt(wrong)).toEqual({ status: "mismatch", attemptsLeft: 1 });
    expect(await attempt(wrong)).toEqual({ status: "locked" });
    expect(await attempt(flow.code)).toEqual({ status: "closed" });
    const denied = new URL((await s.poll(flow.id, flow.nonce)).body.redirect);
    expect(denied.searchParams.get("error")).toBe("access_denied");
    expect(denied.searchParams.get("state")).toBe(flow.state);
  });

  it("denies a consent by default when it expires and on an explicit denial", async () => {
    const s = await setup();
    const flow = await s.start();
    await s.store.db
      .prepare("UPDATE mcp_oauth_consents SET expires_at=? WHERE id=?")
      .run(Date.now() - 1, flow.id);
    expect((await s.rpc("mcp.oauth.consents.list")).body.result.consents).toEqual([]);
    expect(
      (
        await s.rpc("mcp.oauth.consents.decide", {
          id: flow.id,
          approve: true,
          code: flow.code,
          projectId: s.project.id,
          scopes: ["conversation:read"],
          expiresInDays: 1,
        })
      ).body.result,
    ).toEqual({ status: "closed" });
    expect(
      new URL((await s.poll(flow.id, flow.nonce)).body.redirect).searchParams.get("error"),
    ).toBe("access_denied");
    const other = await s.start();
    expect(
      (await s.rpc("mcp.oauth.consents.decide", { id: other.id, approve: false })).body.result,
    ).toEqual({ status: "denied" });
    expect(
      new URL((await s.poll(other.id, other.nonce)).body.redirect).searchParams.get("error"),
    ).toBe("access_denied");
  });

  it("rotates refresh tokens and revokes the family when an old one returns", async () => {
    const s = await setup();
    const flow = await s.connect({
      scope: "conversation:read conversation:write",
      scopes: ["conversation:read", "conversation:write"],
    });
    const refresh = (token: string, extra: Record<string, string> = {}) =>
      s.token({
        grant_type: "refresh_token",
        refresh_token: token,
        client_id: flow.clientId,
        ...extra,
      });
    expect((await refresh(flow.tokens.refresh_token, { scope: "hub:read" })).body.error).toBe(
      "invalid_scope",
    );
    const second = await refresh(flow.tokens.refresh_token, { scope: "conversation:read" });
    expect(second.status).toBe(200);
    expect(second.body.scope).toBe("conversation:read");
    expect(second.body.refresh_token).not.toBe(flow.tokens.refresh_token);
    expect((await s.mcp(second.body.access_token, "/mcp/conversation")).status).toBe(200);
    // The rotated token comes back: the whole family ends.
    expect((await refresh(flow.tokens.refresh_token)).body.error).toBe("invalid_grant");
    expect((await s.mcp(second.body.access_token, "/mcp/conversation")).status).toBe(401);
    expect((await s.mcp(flow.tokens.access_token, "/mcp/conversation")).status).toBe(401);
    expect((await refresh(second.body.refresh_token)).body.error).toBe("invalid_grant");
  });

  it("revokes tokens through RFC 7009 and expires access tokens", async () => {
    const s = await setup();
    const flow = await s.connect();
    const revoke = (form: Record<string, string>) =>
      fetch(`${s.url}/oauth/revoke`, { method: "POST", body: new URLSearchParams(form) });
    expect((await revoke({ token: "unknown" })).status).toBe(200);
    expect((await fetch(`${s.url}/oauth/revoke`, { method: "POST" })).status).toBe(200);
    // Another client cannot revoke this client's token.
    await revoke({ token: flow.tokens.access_token, client_id: "someone-else" });
    expect((await s.mcp(flow.tokens.access_token, "/mcp/conversation")).status).toBe(200);
    expect((await revoke({ token: flow.tokens.access_token })).status).toBe(200);
    expect((await s.mcp(flow.tokens.access_token, "/mcp/conversation")).status).toBe(401);
    const next = await s.token({
      grant_type: "refresh_token",
      refresh_token: flow.tokens.refresh_token,
      client_id: flow.clientId,
    });
    expect((await s.mcp(next.body.access_token, "/mcp/conversation")).status).toBe(200);
    await s.store.db
      .prepare("UPDATE mcp_oauth_tokens SET expires_at=? WHERE kind='access'")
      .run(Date.now() - 1);
    expect((await s.mcp(next.body.access_token, "/mcp/conversation")).status).toBe(401);
    expect((await revoke({ token: next.body.refresh_token })).status).toBe(200);
    expect(
      (
        await s.token({
          grant_type: "refresh_token",
          refresh_token: next.body.refresh_token,
          client_id: flow.clientId,
        })
      ).body.error,
    ).toBe("invalid_grant");
  });

  it("serves nothing through the tunnel ingress, a claimed phone ingress or another Host name", async () => {
    const s = await setup();
    const port = Number(new URL(s.url).port);
    const ingress = createTunnelIngress(s.server, {}, async () => false);
    await ingress.listen();
    const get = (target: number, headers: Record<string, string>) =>
      new Promise<number>((resolve, reject) => {
        const req = request(
          {
            host: "127.0.0.1",
            port: target,
            path: "/.well-known/oauth-authorization-server",
            headers: { Host: `127.0.0.1:${port}`, ...headers },
          },
          (res) => {
            res.resume();
            res.on("end", () => resolve(res.statusCode!));
          },
        );
        req.on("error", reject);
        req.end();
      });
    try {
      expect(await get(ingress.port()!, {})).toBe(404);
      expect(await get(port, { [MOBILE_INGRESS_HEADER]: "forged" })).toBe(404);
      expect(await get(port, { Host: `localhost:${port}` })).toBe(404);
      expect(await get(port, {})).toBe(200);
    } finally {
      await ingress.close();
    }
  });

  it("keeps junk token requests from blocking a registered client's exchange", async () => {
    const s = await setup();
    const flow = await s.start();
    await s.rpc("mcp.oauth.consents.decide", {
      id: flow.id,
      approve: true,
      code: flow.code,
      projectId: s.project.id,
      scopes: ["conversation:read"],
      expiresInDays: 1,
    });
    const code = new URL((await s.poll(flow.id, flow.nonce)).body.redirect).searchParams.get(
      "code",
    )!;
    let status = 0;
    for (let attempt = 0; attempt < 200 && status !== 429; attempt++)
      status = (
        await s.token({
          grant_type: "authorization_code",
          code: "junk",
          redirect_uri: REDIRECT,
          client_id: `unknown-${attempt}`,
          code_verifier: pkce().verifier,
        })
      ).status;
    // Unknown clients count against their own window.
    expect(status).toBe(429);
    const issued = await s.token({
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT,
      client_id: flow.clientId,
      code_verifier: flow.verifier,
    });
    expect(issued.status).toBe(200);
  });

  it("accepts any port on a registered loopback redirect and binds the code to it", async () => {
    const s = await setup();
    const other = "http://127.0.0.1:61000/callback";
    const flow = await s.connect({ redirectUri: other });
    expect(`${flow.redirect.origin}${flow.redirect.pathname}`).toBe(other);
    expect(flow.tokens.access_token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // The exact address the browser returned to is the one the code is bound to.
    const second = await s.start({ clientId: flow.clientId, redirectUri: other });
    await s.rpc("mcp.oauth.consents.decide", {
      id: second.id,
      approve: true,
      code: second.code,
      projectId: s.project.id,
      scopes: ["conversation:read"],
      expiresInDays: 1,
    });
    const code = new URL((await s.poll(second.id, second.nonce)).body.redirect).searchParams.get(
      "code",
    )!;
    expect(
      (
        await s.token({
          grant_type: "authorization_code",
          code,
          redirect_uri: REDIRECT,
          client_id: flow.clientId,
          code_verifier: second.verifier,
        })
      ).body.error,
    ).toBe("invalid_grant");
    const https = (await s.register({ redirect_uris: ["https://client.example/cb"] })).body
      .client_id;
    const page = await s.authorize({
      response_type: "code",
      client_id: https,
      redirect_uri: "https://client.example:8443/cb",
      code_challenge: pkce().challenge,
      code_challenge_method: "S256",
      state: "s",
      resource: `${s.url}/mcp`,
    });
    expect(page.status).toBe(400);
    expect(page.headers.get("location")).toBeNull();
  });

  it("names the resource metadata in every /mcp authorization challenge", async () => {
    const s = await setup();
    const missing = await s.mcp(undefined, "/mcp");
    expect(missing.status).toBe(401);
    expect(missing.headers.get("www-authenticate")).toBe(
      `Bearer resource_metadata="${s.url}/.well-known/oauth-protected-resource/mcp"`,
    );
    const invalid = await s.mcp(randomBytes(32).toString("base64url"), "/mcp/social");
    expect(invalid.status).toBe(401);
    expect(invalid.headers.get("www-authenticate")).toBe(
      `Bearer error="invalid_token", resource_metadata="${s.url}/.well-known/oauth-protected-resource/mcp/social"`,
    );
  });
});
