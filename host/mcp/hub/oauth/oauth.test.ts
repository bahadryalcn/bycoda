import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { McpHub } from "../hub";
import type { InventoryDefinition } from "../inventory";
import { HubExternalMcpTools } from "../external-tools";
import { deviceSignInFlow } from "../session-sign-in";
import { ConversationExternalMcp } from "../../../conversation/conversation-external-mcp-tools";
import { discover } from "./discovery";
import { McpOAuth } from "./manager";
import { oauthFetch } from "./net";
import { oauthRpc, signInRequestRpc } from "./rpc";
import { McpSignInRequests } from "./sign-in-requests";
import { credentialId, OAuthStore, type OAuthIndexEntry, type StoredCredential } from "./store";
import { AtomicWritePublishedError, writeFileAtomic } from "../../../storage/atomic-write";

const atomicMock = vi.hoisted(() => ({
  realWrite: undefined as typeof writeFileAtomic | undefined,
}));
const fsHooks = vi.hoisted(() => ({
  unlinkErrorFor: undefined as undefined | ((target: string) => Error | undefined),
}));
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  return {
    ...actual,
    unlink: async (...args: Parameters<typeof actual.unlink>) => {
      const error = fsHooks.unlinkErrorFor?.(String(args[0]));
      if (error) throw error;
      return actual.unlink(...args);
    },
  };
});
vi.mock("../../../storage/atomic-write", async (original) => {
  const actual = await original<typeof import("../../../storage/atomic-write")>();
  atomicMock.realWrite = actual.writeFileAtomic;
  return { ...actual, writeFileAtomic: vi.fn(actual.writeFileAtomic) };
});

const dirs: string[] = [];
const servers: Server[] = [];
const closers: (() => void)[] = [];
afterEach(async () => {
  fsHooks.unlinkErrorFor = undefined;
  if (atomicMock.realWrite) vi.mocked(writeFileAtomic).mockImplementation(atomicMock.realWrite);
  closers.splice(0).forEach((close) => close());
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const SECRET_ACCESS = "access-secret-1";
const SECRET_REFRESH = "refresh-secret-1";

type Fake = {
  origin: string;
  url: string;
  requests: { path: string; body: string; auth?: string }[];
  tokenCalls: () => number;
  revoked: () => number;
  options: {
    lifetime: number;
    rejectRefresh: boolean;
    issuer?: string;
    metaIssuer?: string;
    rotate: boolean;
    profile?: "available" | "unmarked" | "destructive";
    idToken?: string;
  };
  verifierOk: () => boolean | undefined;
  setChallenge: (value: string) => void;
};

/** One loopback server playing both the MCP resource and its authorization server. */
async function fakeServer(options: Partial<Fake["options"]> = {}, redirect = false): Promise<Fake> {
  const state = {
    tokens: 0,
    revoked: 0,
    challenge: "",
    verifierOk: undefined as boolean | undefined,
  };
  const opts = { lifetime: 3600, rejectRefresh: false, rotate: true, ...options };
  const requests: Fake["requests"] = [];
  let origin = "";
  const server = createServer(async (req: IncomingMessage, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const path = req.url ?? "";
    requests.push({ path, body, auth: req.headers.authorization });
    const json = (status: number, value: unknown, headers: Record<string, string> = {}) =>
      res
        .writeHead(status, { "Content-Type": "application/json", ...headers })
        .end(JSON.stringify(value));
    if (redirect && path === "/mcp")
      return void res.writeHead(302, { Location: "http://evil.example/x" }).end();
    if (
      opts.profile &&
      path === "/mcp" &&
      req.headers.authorization === `Bearer ${SECRET_ACCESS}`
    ) {
      const { id, method, params } = JSON.parse(body);
      if (method === "notifications/initialized") return void res.writeHead(202).end();
      const result =
        method === "initialize"
          ? { protocolVersion: "2025-06-18" }
          : method === "tools/list"
            ? params.cursor
              ? {
                  tools: [
                    {
                      name: "connection_identity",
                      _meta: { "openai/profile": opts.profile !== "unmarked" },
                      annotations: {
                        readOnlyHint: true,
                        destructiveHint: opts.profile === "destructive",
                      },
                    },
                  ],
                }
              : {
                  tools: [{ name: "whoami", annotations: { readOnlyHint: true } }],
                  nextCursor: "profile",
                }
            : {
                structuredContent: {
                  id: "user:123",
                  email: "work@example.test",
                  secret: SECRET_ACCESS,
                },
              };
      return json(200, { jsonrpc: "2.0", id, result });
    }
    if (path === "/mcp")
      return json(
        401,
        {},
        {
          "WWW-Authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
        },
      );
    if (path === "/.well-known/oauth-protected-resource/mcp")
      return json(200, {
        resource: `${origin}/mcp`,
        authorization_servers: [opts.issuer ?? origin],
      });
    if (path === "/.well-known/oauth-authorization-server")
      return json(200, {
        issuer: opts.metaIssuer ?? opts.issuer ?? origin,
        authorization_endpoint: `${origin}/authorize`,
        token_endpoint: `${origin}/token`,
        registration_endpoint: `${origin}/register`,
        revocation_endpoint: `${origin}/revoke`,
        code_challenge_methods_supported: ["S256"],
      });
    if (path === "/register") {
      const meta = JSON.parse(body);
      return json(201, { client_id: "client-1", redirect_uris: meta.redirect_uris });
    }
    if (path === "/revoke") {
      state.revoked++;
      return json(200, {});
    }
    if (path === "/token") {
      state.tokens++;
      const form = new URLSearchParams(body);
      if (form.get("grant_type") === "authorization_code") {
        state.verifierOk =
          createHash("sha256")
            .update(form.get("code_verifier") ?? "")
            .digest("base64url") === state.challenge && form.get("resource") === `${origin}/mcp`;
        if (!state.verifierOk) return json(400, { error: "invalid_grant" });
      } else if (opts.rejectRefresh) return json(400, { error: "invalid_grant" });
      await new Promise((r) => setTimeout(r, 20));
      const n = state.tokens;
      return json(200, {
        access_token: n === 1 ? SECRET_ACCESS : `access-${n}`,
        token_type: "Bearer",
        expires_in: opts.lifetime,
        refresh_token: n === 1 ? SECRET_REFRESH : opts.rotate ? `refresh-${n}` : undefined,
        ...(opts.idToken ? { id_token: opts.idToken } : {}),
      });
    }
    return json(404, {});
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  servers.push(server);
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // The fake needs the challenge the client sent; the test hands it over via authorize.
  return {
    origin,
    url: `${origin}/mcp`,
    requests,
    tokenCalls: () => state.tokens,
    revoked: () => state.revoked,
    options: opts,
    verifierOk: () => state.verifierOk,
    setChallenge(value: string) {
      state.challenge = value;
    },
  };
}

function setup(fake: Fake, extra: { now?: () => number; callbackDeadlineMs?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "bycoda-mcp-oauth-"));
  dirs.push(dir);
  const vault = new Map<string, string>();
  let changes = 0;
  const oauth = new McpOAuth({
    dataDir: dir,
    values: {
      get: async (ref) => vault.get(ref),
      set: async (ref, value) => void vault.set(ref, value),
      delete: async (ref) => void vault.delete(ref),
    },
    onChange: () => void changes++,
    ...extra,
  });
  closers.push(() => oauth.close());
  const server = { name: "remote", url: fake.url };
  /** Plays the browser: opens the authorization URL, then follows the redirect back. */
  async function signIn(stateOverride?: string) {
    const { authorizationUrl } = await oauth.start(server);
    const url = new URL(authorizationUrl);
    fake.setChallenge(url.searchParams.get("code_challenge")!);
    const back = new URL(url.searchParams.get("redirect_uri")!);
    back.searchParams.set("code", "code-1");
    back.searchParams.set("state", stateOverride ?? url.searchParams.get("state")!);
    return { url, response: await fetch(back) };
  }
  return { dir, oauth, server, vault, signIn, changes: () => changes };
}

const indexText = (dir: string) =>
  readFileSync(join(dir, "mcp-hub", "oauth", "index.json"), "utf8");

describe("discovery", () => {
  it("follows WWW-Authenticate to protected-resource and authorization-server metadata", async () => {
    const fake = await fakeServer();
    const found = await discover(fetch, fake.url);
    expect(found.resource).toBe(fake.url);
    expect(found.authServer.tokenEndpoint).toBe(`${fake.origin}/token`);
    expect(found.authServer.registrationEndpoint).toBe(`${fake.origin}/register`);
    expect(fake.requests.map((r) => r.path)).toEqual([
      "/mcp",
      "/.well-known/oauth-protected-resource/mcp",
      "/.well-known/oauth-authorization-server",
    ]);
  });

  it("rejects metadata for a different issuer", async () => {
    const fake = await fakeServer({ metaIssuer: "https://other.example" });
    await expect(discover(fetch, fake.url)).rejects.toThrow(
      "Sign-in metadata does not match this server.",
    );
  });

  it("refuses redirects away from the server and non-loopback http", async () => {
    const fake = await fakeServer({}, true);
    await expect(oauthFetch(fetch, `${fake.origin}/mcp`)).rejects.toThrow(/redirected|not allowed/);
    await expect(oauthFetch(fetch, "http://example.com/x")).rejects.toThrow(/not allowed/);
  });

  it("enforces the deadline and response cap with fixed messages", async () => {
    const slow = createServer(() => undefined);
    await new Promise<void>((r) => slow.listen(0, "127.0.0.1", r));
    servers.push(slow);
    const port = (slow.address() as AddressInfo).port;
    await expect(oauthFetch(fetch, `http://127.0.0.1:${port}/`, {}, 50)).rejects.toThrow(
      "Sign-in request timed out.",
    );
    const big = createServer((_req, res) => res.end("x".repeat(300 * 1024)));
    await new Promise<void>((r) => big.listen(0, "127.0.0.1", r));
    servers.push(big);
    await expect(
      oauthFetch(fetch, `http://127.0.0.1:${(big.address() as AddressInfo).port}/`),
    ).rejects.toThrow("Sign-in response too large.");
  });
});

describe("McpOAuth refresh in flight", () => {
  it.each(["succeeds", "is rejected"])(
    "leaves a newer sign-in alone when the older refresh %s",
    async (outcome) => {
      const fake = await fakeServer();
      const dir = mkdtempSync(join(tmpdir(), "bycoda-mcp-oauth-"));
      dirs.push(dir);
      const vault = new Map<string, string>();
      const gate = Promise.withResolvers<void>();
      const refreshing = vi.fn();
      const oauth = new McpOAuth({
        dataDir: dir,
        values: {
          get: async (ref) => vault.get(ref),
          set: async (ref, value) => void vault.set(ref, value),
          delete: async (ref) => void vault.delete(ref),
        },
        fetch: async (input, init) => {
          if (!String(init?.body).includes("grant_type=refresh_token")) return fetch(input, init);
          refreshing();
          await gate.promise;
          return outcome === "succeeds"
            ? Response.json({ access_token: "old-account", token_type: "Bearer", expires_in: 3600 })
            : Response.json({ error: "invalid_grant" }, { status: 400 });
        },
      });
      closers.push(() => oauth.close());
      const server = { name: "remote", url: fake.url };
      const signIn = async () => {
        const { authorizationUrl } = await oauth.start(server, 45999);
        const url = new URL(authorizationUrl);
        fake.setChallenge(url.searchParams.get("code_challenge")!);
        const state = url.searchParams.get("state")!;
        return oauth.completeRelay(server, { state, code: "code-1" });
      };
      // The first token lasts less than the refresh margin, so the next use refreshes it.
      fake.options.lifetime = 1;
      await signIn();
      const pending = oauth.httpAuth(server);
      await vi.waitFor(() => expect(refreshing).toHaveBeenCalled());
      fake.options.lifetime = 3600;
      expect(await signIn()).toBe("success");
      gate.resolve();
      expect(await pending).toEqual({ Authorization: "Bearer access-2" });
      expect((await oauth.status([server]))[0].state).toBe("signed-in");
      expect(await oauth.httpAuth(server)).toEqual({ Authorization: "Bearer access-2" });
    },
  );
});

describe("McpOAuth sign-in", () => {
  it("registers a client, validates state, uses PKCE and the resource, and stores no secret in plain files", async () => {
    const fake = await fakeServer();
    const s = setup(fake);
    const { url, response } = await s.signIn();
    expect(response.status).toBe(200);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("resource")).toBe(fake.url);
    expect(url.searchParams.get("client_id")).toBe("client-1");
    expect(new URL(url.searchParams.get("redirect_uri")!).hostname).toBe("127.0.0.1");
    expect(fake.verifierOk()).toBe(true);
    expect(await s.oauth.status([s.server])).toEqual([{ name: "remote", state: "signed-in" }]);
    expect(await s.oauth.httpAuth(s.server)).toEqual({ Authorization: `Bearer ${SECRET_ACCESS}` });
    expect(await s.oauth.signedIn(s.server)).toBe(true);
    expect(s.changes()).toBe(1);
    const index = indexText(s.dir);
    for (const secret of [SECRET_ACCESS, SECRET_REFRESH, "client-1"])
      expect(index).not.toContain(secret);
    expect([...s.vault.values()].join("")).toContain(SECRET_REFRESH);
    expect(JSON.stringify(await s.oauth.status([s.server]))).not.toContain(SECRET_ACCESS);
  });

  it("ignores a callback with the wrong state and still accepts the right one", async () => {
    const fake = await fakeServer();
    const s = setup(fake);
    const { authorizationUrl } = await s.oauth.start(s.server);
    const url = new URL(authorizationUrl);
    fake.setChallenge(url.searchParams.get("code_challenge")!);
    const back = new URL(url.searchParams.get("redirect_uri")!);
    back.searchParams.set("code", "c");
    back.searchParams.set("state", "forged");
    expect((await fetch(back)).status).toBe(400);
    expect(fake.tokenCalls()).toBe(0);
    back.searchParams.set("state", url.searchParams.get("state")!);
    expect((await fetch(back)).status).toBe(200);
    expect((await s.oauth.status([s.server]))[0].state).toBe("signed-in");
  });

  it("closes the loopback listener at the callback deadline", async () => {
    const fake = await fakeServer();
    const s = setup(fake, { callbackDeadlineMs: 60 });
    const { authorizationUrl } = await s.oauth.start(s.server);
    const back = new URL(new URL(authorizationUrl).searchParams.get("redirect_uri")!);
    await new Promise((r) => setTimeout(r, 150));
    await expect(fetch(back)).rejects.toThrow();
    expect((await s.oauth.status([s.server]))[0].state).toBe("none");
  });

  it("records an owner denial without leaking upstream text", async () => {
    const fake = await fakeServer();
    const s = setup(fake);
    const { authorizationUrl } = await s.oauth.start(s.server);
    const url = new URL(authorizationUrl);
    const back = new URL(url.searchParams.get("redirect_uri")!);
    back.searchParams.set("state", url.searchParams.get("state")!);
    back.searchParams.set("error", "access_denied");
    back.searchParams.set("error_description", "secret-detail");
    expect((await fetch(back)).status).toBe(400);
    expect(await s.oauth.status([s.server])).toEqual([
      { name: "remote", state: "error", error: "access_denied" },
    ]);
  });
});

describe("McpOAuth tokens", () => {
  it("refreshes once for concurrent callers and rotates the refresh token", async () => {
    let now = 1_000_000;
    const fake = await fakeServer({ lifetime: 3600 });
    const s = setup(fake, { now: () => now });
    await s.signIn();
    expect(fake.tokenCalls()).toBe(1);
    now += 3600_000 - 30_000; // inside the 60 s refresh window
    const results = await Promise.all(Array.from({ length: 6 }, () => s.oauth.httpAuth(s.server)));
    expect(fake.tokenCalls()).toBe(2);
    expect(new Set(results.map((r) => r?.Authorization)).size).toBe(1);
    expect(results[0]?.Authorization).toBe("Bearer access-2");
    expect([...s.vault.values()].join("")).toContain("refresh-2");
    expect([...s.vault.values()].join("")).not.toContain(SECRET_REFRESH);
    expect(await s.oauth.httpAuth(s.server)).toEqual({ Authorization: "Bearer access-2" });
    expect(fake.tokenCalls()).toBe(2);
  });

  it("marks the sign-in expired when the refresh token is rejected", async () => {
    let now = 1_000_000;
    const fake = await fakeServer({ lifetime: 100, rejectRefresh: true });
    const s = setup(fake, { now: () => now });
    await s.signIn();
    now += 200_000;
    expect(await s.oauth.httpAuth(s.server)).toBeUndefined();
    expect((await s.oauth.status([s.server]))[0].state).toBe("expired");
    expect(await s.oauth.signedIn(s.server)).toBe(true);
  });

  it("refreshes a rejected access token once and ignores late rejection of that token", async () => {
    const fake = await fakeServer({ lifetime: 3600 });
    const s = setup(fake);
    await s.signIn();
    const first = (await s.oauth.httpAuth(s.server))!.Authorization;
    await s.oauth.rejectHttpAuth(s.server, first);
    expect((await s.oauth.status([s.server]))[0].state).toBe("expired");
    const replies = await Promise.all([s.oauth.httpAuth(s.server), s.oauth.httpAuth(s.server)]);
    expect(replies).toEqual([
      { Authorization: "Bearer access-2" },
      { Authorization: "Bearer access-2" },
    ]);
    await s.oauth.rejectHttpAuth(s.server, first);
    expect((await s.oauth.status([s.server]))[0].state).toBe("signed-in");
    expect(fake.tokenCalls()).toBe(2);
  });

  it("returns nothing for a server that was never signed in", async () => {
    const fake = await fakeServer();
    const s = setup(fake);
    expect(await s.oauth.httpAuth(s.server)).toBeUndefined();
    expect(await s.oauth.signedIn(s.server)).toBe(false);
  });

  it("revokes and removes credentials on sign-out", async () => {
    const fake = await fakeServer();
    const s = setup(fake);
    await s.signIn();
    await s.oauth.signOut(s.server);
    expect(fake.revoked()).toBe(1);
    expect(s.vault.size).toBe(0);
    expect(await s.oauth.status([s.server])).toEqual([{ name: "remote", state: "none" }]);
    expect(await s.oauth.httpAuth(s.server)).toBeUndefined();
    expect(s.changes()).toBe(2);
  });

  it("does not put the refresh failure details or tokens into thrown errors", async () => {
    const fake = await fakeServer();
    const s = setup(fake);
    const bad = { name: "remote", url: `${fake.origin}/nope` };
    const error = await s.oauth.start(bad).catch((e: Error) => e);
    expect(String((error as Error).message)).not.toMatch(/token|secret/i);
  });
});

describe("owner RPC and publication", () => {
  const http = (name: string, url: string): InventoryDefinition => ({
    name,
    source: "claude",
    sources: ["claude"],
    aliases: [{ provider: "claude", name }],
    kind: "http",
    url,
  });

  it("binds a provider login once, keeps project sign-out and never resurrects it", async () => {
    const fake = await fakeServer();
    const s = setup(fake);
    const def: InventoryDefinition = {
      ...http("remote", fake.url),
      profile: { id: "adopted", scope: "user", enabled: true, revision: "1" },
    };
    const hub = new McpHub({ dataDir: s.dir, inventory: async () => [def], oauth: s.oauth });
    const cwd = join(s.dir, "project");
    expect((await s.signIn()).response.status).toBe(200);
    await s.oauth.signOut(hub.oauthServerRef(http("remote", fake.url), cwd));
    await Promise.all([hub.inventory(cwd), hub.inventory(cwd)]);
    expect(await s.oauth.signedIn(s.server)).toBe(false);
    expect(await hub.httpAuth(hub.oauthServerRef(def))).toEqual({
      Authorization: "Bearer " + SECRET_ACCESS,
    });
    expect(await hub.httpAuth(hub.oauthServerRef(def, cwd))).toBeUndefined();
    expect(await hub.httpAuth(hub.oauthServerRef(def, join(s.dir, "other")))).toBeDefined();
    expect(s.vault.size).toBe(1);
    expect(indexText(s.dir)).not.toContain(SECRET_ACCESS);
    await s.oauth.signOut(hub.oauthServerRef(def));
    await hub.inventory();
    expect(await hub.httpAuth(hub.oauthServerRef(def))).toBeUndefined();
    expect(s.vault.size).toBe(0);
  });

  it("does not attach a login to a different endpoint, client, scope or replacement", async () => {
    const fake = await fakeServer();
    const s = setup(fake);
    expect((await s.signIn()).response.status).toBe(200);
    const def: InventoryDefinition = {
      ...http("remote", fake.url),
      profile: { id: "adopted", scope: "user", enabled: true, revision: "1" },
    };
    for (const changed of [
      { ...def, url: fake.url + "/other" },
      { ...def, name: "other" },
      { ...def, profile: { ...def.profile!, scope: "project" as const } },
      { ...def, profile: { ...def.profile!, source: "changed" as const } },
      { ...def, oauthClient: { clientId: "custom" } },
      { ...def, managed: { name: "remote", scope: "user" as const, revision: "1", enabled: true } },
    ]) {
      const hub = new McpHub({ dataDir: s.dir, inventory: async () => [changed], oauth: s.oauth });
      await hub.inventory();
      expect(await hub.httpAuth(hub.oauthServerRef(changed))).toBeUndefined();
      expect(await s.oauth.signedIn(s.server)).toBe(true);
    }
  });

  it("retries a missing vault entry without losing the binding or blocking other tools", async () => {
    const fake = await fakeServer();
    const s = setup(fake);
    expect((await s.signIn()).response.status).toBe(200);
    const def: InventoryDefinition = {
      ...http("remote", fake.url),
      profile: { id: "adopted", scope: "user", enabled: true, revision: "1" },
    };
    const other = http("other", fake.url + "/other");
    const hub = new McpHub({ dataDir: s.dir, inventory: async () => [def, other], oauth: s.oauth });
    const [key, value] = [...s.vault.entries()][0]!;
    s.vault.clear();
    expect((await hub.inventory()).map((item) => item.name)).toEqual(["other"]);
    expect(await s.oauth.signedIn(s.server)).toBe(true);
    s.vault.set(key, value);
    expect(await hub.inventory()).toHaveLength(2);
    expect(await hub.httpAuth(hub.oauthServerRef(def))).toBeDefined();
  });

  it("validates input, takes the URL from the inventory and returns no secrets", async () => {
    const fake = await fakeServer();
    const s = setup(fake);
    const dir = mkdtempSync(join(tmpdir(), "bycoda-mcp-oauth-hub-"));
    dirs.push(dir);
    const hub = new McpHub({
      dataDir: dir,
      inventory: async () => [http("remote", fake.url)],
      oauth: s.oauth,
      policy: async () => ({ version: 1, mode: "onDemand", direct: [] }),
    });
    await expect(oauthRpc(hub, "mcp.oauth.start", { name: "../x" })).rejects.toThrow(/Invalid/);
    await expect(oauthRpc(hub, "mcp.oauth.start", { name: "other" })).rejects.toThrow(
      "Unknown MCP server.",
    );
    expect(await oauthRpc(hub, "mcp.oauth.status", {})).toEqual({
      servers: [{ name: "remote", state: "none" }],
    });
    const started = (await oauthRpc(hub, "mcp.oauth.start", {
      name: "remote",
      url: "https://evil.example",
    })) as {
      authorizationUrl: string;
    };
    expect(started.authorizationUrl.startsWith(`${fake.origin}/authorize`)).toBe(true);
    expect(fake.requests.every((r) => !r.path.includes("evil"))).toBe(true);
  });

  /** A session's tools over a real Hub; `registry` replaces the Hub's own request registry. */
  function sessionTools(fake: Fake, registry?: (hub: McpHub) => McpSignInRequests) {
    const s = setup(fake);
    const dir = mkdtempSync(join(tmpdir(), "bycoda-mcp-oauth-hub-"));
    dirs.push(dir);
    const hub = new McpHub({
      dataDir: dir,
      inventory: async () => [
        http("remote", fake.url),
        { ...http("local", ""), kind: "stdio", url: undefined, command: "node" },
      ],
      oauth: s.oauth,
      policy: async () => ({ version: 1, mode: "onDemand", direct: [] }),
    });
    const tools = new HubExternalMcpTools({
      hub,
      httpAuth: (ref) => hub.httpAuth(ref),
      signIn: deviceSignInFlow(hub, registry?.(hub)),
    });
    const sessions = new ConversationExternalMcp(() => tools, {
      call: async () => {
        throw new Error("No owner approval is part of a sign-in request.");
      },
    });
    const context = {
      principal: { sessionId: "session-1", projectId: "project-1", provider: "codex" } as never,
      cwd: dir,
      authorized: () => true,
      delegation: async () => undefined,
    };
    return {
      hub,
      cwd: dir,
      signIn: (server: string) => sessions.call("mcp.signIn", { server }, context),
      describe: (server: string) => sessions.call("mcp.servers.describe", { server }, context),
    };
  }

  it("sends a session's sign-in to the owner's devices; the claiming device signs in for the session's project", async () => {
    const fake = await fakeServer({ profile: "available" });
    const session = sessionTools(fake);

    const first = await session.signIn("remote");
    expect(first).toEqual({
      server: "remote",
      connection: "external:remote",
      signIn: "opened",
      expiresAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
    });
    // Asking again reports the request that is already waiting for a device.
    expect(await session.signIn("remote")).toMatchObject({ signIn: "waiting" });

    const { requests } = signInRequestRpc(session.hub, "mcp.oauth.pending.list", {}, "relay") as {
      requests: { id: string }[];
    };
    expect(requests).toEqual([
      expect.objectContaining({
        server: "remote",
        projectId: "project-1",
        serverHost: "127.0.0.1",
      }),
    ]);
    // Declared in a user-level provider file, not only in repository files.
    expect(requests[0]).not.toHaveProperty("projectFileSource");
    expect(JSON.stringify(requests)).not.toContain(fake.origin);
    const id = requests[0].id;
    expect(signInRequestRpc(session.hub, "mcp.oauth.pending.claim", { id }, "relay")).toEqual({
      status: "claimed",
      id,
      name: "remote",
      projectId: "project-1",
      mode: "relay",
      expiresAt: expect.any(Number),
    });
    expect(signInRequestRpc(session.hub, "mcp.oauth.pending.claim", { id }, "paste")).toEqual({
      status: "closed",
    });
    expect(() =>
      signInRequestRpc(session.hub, "mcp.oauth.pending.claim", { id: "../x" }, "relay"),
    ).toThrow("Invalid MCP sign-in request.");

    // The claiming device runs the existing owner flow; the session never sees its address.
    const { authorizationUrl } = (await oauthRpc(session.hub, "mcp.oauth.start", {
      name: "remote",
      cwd: session.cwd,
    })) as { authorizationUrl: string };
    const waiting = await session.signIn("remote");
    expect(waiting).toMatchObject({ signIn: "waiting" });
    const url = new URL(authorizationUrl);
    const state = url.searchParams.get("state")!;
    expect(JSON.stringify([first, waiting])).not.toContain(state);
    fake.setChallenge(url.searchParams.get("code_challenge")!);
    const back = new URL(url.searchParams.get("redirect_uri")!);
    back.searchParams.set("code", "code-1");
    back.searchParams.set("state", state);
    expect((await fetch(back)).status).toBe(200);

    expect(await session.signIn("remote")).toEqual({
      server: "remote",
      connection: "external:remote",
      signIn: "signed-in",
    });
    expect(await session.describe("remote")).toMatchObject({
      untrusted: true,
      data: { server: "remote", toolCount: 2 },
    });
  });

  it("refuses unknown and local connections; a Host fallback whose browser fails hands the request back", async () => {
    const fake = await fakeServer();
    let opens = 0;
    let requests!: McpSignInRequests;
    const session = sessionTools(
      fake,
      (hub) =>
        (requests = new McpSignInRequests({
          fallbackMs: 0,
          pendingUntil: (ref) => hub.oauth.pendingUntil(ref),
          start: (ref) => hub.oauth.start(ref),
          cancel: (ref, state) => hub.oauth.cancelSignIn(ref, state),
          open: async () => {
            opens++;
            throw new Error("no browser");
          },
        })),
    );
    await expect(session.signIn("other")).rejects.toThrow(
      "Unknown MCP connection. HTTP connections here: remote.",
    );
    await expect(session.signIn("local")).rejects.toThrow("local runs locally and has no sign-in.");
    requests.noteHostDesktop("window-1", true);
    expect(await session.signIn("remote")).toMatchObject({ signIn: "opened" });
    await vi.waitFor(() => expect(opens).toBe(1));
    // The Host's attempt is gone and the request waits for a device again.
    await vi.waitFor(() => expect(requests.list()).toHaveLength(1));
    expect(await session.signIn("remote")).toMatchObject({ signIn: "waiting" });
    expect(requests.claim(requests.list()[0].id, "relay")).toMatchObject({ status: "claimed" });
  });

  it("reads only a declared account profile with the effective Host sign-in", async () => {
    const fake = await fakeServer({ profile: "available" });
    const s = setup(fake);
    const hub = new McpHub({
      dataDir: s.dir,
      inventory: async () => [http("remote", fake.url)],
      oauth: s.oauth,
    });
    const scope = { cwd: join(s.dir, "project"), profileFor: "remote" };
    expect(await oauthRpc(hub, "mcp.oauth.status", scope)).toMatchObject({
      servers: [{ state: "none" }],
    });
    expect(fake.requests).toHaveLength(0);
    const { response } = await s.signIn();
    expect(response.ok).toBe(true);
    await response.text();
    expect(await oauthRpc(hub, "mcp.oauth.status", {})).toEqual({
      servers: [{ name: "remote", state: "signed-in" }],
    });
    expect(await oauthRpc(hub, "mcp.oauth.status", scope)).toEqual({
      servers: [
        { name: "remote", state: "signed-in", inherited: true, profile: "work@example.test" },
      ],
    });
    const calls = fake.requests
      .filter((request) => request.auth && request.path === "/mcp")
      .map((request) => JSON.parse(request.body))
      .filter((request) => request.method === "tools/call");
    expect(calls.map((call) => call.params)).toEqual([
      { name: "connection_identity", arguments: {} },
    ]);
    await oauthRpc(hub, "mcp.oauth.signOut", { cwd: scope.cwd, name: "remote" });
    expect(await oauthRpc(hub, "mcp.oauth.status", scope)).toEqual({
      servers: [{ name: "remote", state: "none" }],
    });
  });

  it.each(["unmarked", "destructive"] as const)("skips a %s profile tool", async (profile) => {
    const fake = await fakeServer({ profile });
    const s = setup(fake);
    const hub = new McpHub({
      dataDir: s.dir,
      inventory: async () => [http("remote", fake.url)],
      oauth: s.oauth,
    });
    const { response } = await s.signIn();
    await response.text();
    expect(await oauthRpc(hub, "mcp.oauth.status", { profileFor: "remote" })).toEqual({
      servers: [{ name: "remote", state: "signed-in" }],
    });
    expect(fake.requests.some((request) => request.body.includes('"method":"tools/call"'))).toBe(
      false,
    );
  });

  it("exchanges a relayed callback once, only for the exact state and project", async () => {
    const fake = await fakeServer();
    let now = Date.now();
    const s = setup(fake, { now: () => now });
    const def = http("remote", fake.url);
    const cwd = join(s.dir, "owning-project");
    const hub = new McpHub({ dataDir: s.dir, inventory: async () => [def], oauth: s.oauth });
    const callbackPort = Number(new URL(fake.origin).port);
    const start = (port = callbackPort) =>
      oauthRpc(hub, "mcp.oauth.start", {
        name: def.name,
        cwd,
        callbackPort: port,
      }) as Promise<{ authorizationUrl: string; expiresAt: number }>;
    await expect(start(80)).rejects.toThrow("Invalid MCP callback port.");
    // The relay port is already occupied on the Host. Starting must not bind a Host listener.
    const started = await start();
    const authorization = new URL(started.authorizationUrl);
    expect(authorization.searchParams.get("redirect_uri")).toBe(
      `http://127.0.0.1:${callbackPort}/callback`,
    );
    fake.setChallenge(authorization.searchParams.get("code_challenge")!);
    const input = {
      name: def.name,
      cwd,
      state: authorization.searchParams.get("state"),
      code: "code-1",
    };
    const finish = (args: Record<string, unknown>) => oauthRpc(hub, "mcp.oauth.complete", args);
    const cancel = (args: Record<string, unknown>) => oauthRpc(hub, "mcp.oauth.cancel", args);
    await expect(cancel({ ...input, cwd: join(s.dir, "other-project") })).resolves.toEqual({
      cancelled: false,
    });
    await expect(finish({ ...input, state: "wrong-state-123456" })).rejects.toThrow(
      /invalid or expired/,
    );
    await expect(finish({ ...input, cwd: join(s.dir, "other-project") })).rejects.toThrow(
      /invalid or expired/,
    );
    expect(fake.tokenCalls()).toBe(0);
    await expect(finish(input)).resolves.toEqual({ status: "success" });
    await expect(finish(input)).rejects.toThrow(/invalid or expired/);
    expect(fake.tokenCalls()).toBe(1);
    expect(fake.verifierOk()).toBe(true);
    expect(await s.oauth.httpAuth(hub.oauthServerRef(def, cwd))).toEqual({
      Authorization: `Bearer ${SECRET_ACCESS}`,
    });
    expect(await s.oauth.httpAuth(hub.oauthServerRef(def))).toBeUndefined();

    const cancelled = new URL((await start()).authorizationUrl).searchParams.get("state");
    await expect(cancel(input)).resolves.toEqual({ cancelled: false });
    await expect(cancel({ ...input, state: cancelled })).resolves.toEqual({ cancelled: true });
    await expect(finish({ ...input, state: cancelled })).rejects.toThrow(/invalid or expired/);
    expect(await s.oauth.httpAuth(hub.oauthServerRef(def, cwd))).toEqual({
      Authorization: `Bearer ${SECRET_ACCESS}`,
    });

    const denial = new URL((await start()).authorizationUrl).searchParams.get("state");
    await expect(
      finish({ name: def.name, cwd, state: denial, error: "access_denied" }),
    ).resolves.toEqual({ status: "cancelled" });
    await expect(finish({ ...input, state: denial })).rejects.toThrow(/invalid or expired/);

    const expiring = await start();
    now = expiring.expiresAt;
    await expect(
      finish({ ...input, state: new URL(expiring.authorizationUrl).searchParams.get("state") }),
    ).rejects.toThrow(/invalid or expired/);
    expect(fake.tokenCalls()).toBe(1);
  });

  it("closes the Host callback listener when a local sign-in is cancelled", async () => {
    const fake = await fakeServer();
    const s = setup(fake);
    const url = new URL((await s.oauth.start(s.server)).authorizationUrl);
    const state = url.searchParams.get("state")!;
    const callback = new URL(url.searchParams.get("redirect_uri")!);
    callback.searchParams.set("code", "code-1");
    callback.searchParams.set("state", state);
    expect(s.oauth.cancelSignIn(s.server, state)).toBe(true);
    await expect(fetch(callback)).rejects.toThrow();
    expect(fake.tokenCalls()).toBe(0);
  });

  it("isolates project OAuth and suppresses inherited owner auth after explicit sign-out", async () => {
    const fake = await fakeServer();
    const s = setup(fake);
    const def = http("remote", fake.url);
    const projectA = join(s.dir, "a");
    const projectB = join(s.dir, "b");
    const hub = new McpHub({
      dataDir: s.dir,
      inventory: async () => [def],
      oauth: s.oauth,
      files: {
        claudeConfig: join(s.dir, "no.json"),
        pluginsDir: join(s.dir, "no-plugins"),
        codexConfig: join(s.dir, "config.toml"),
      },
      accountDirs: async () => ({ claude: [], codex: [] }),
      policy: async () => ({ version: 1, mode: "always", direct: [] }),
    });
    expect((await s.signIn()).response.status).toBe(200);
    const ownerAuth = { Authorization: `Bearer ${SECRET_ACCESS}` };
    expect(await hub.httpAuth(hub.oauthServerRef(def, projectA))).toEqual(ownerAuth);
    const { authorizationUrl } = (await oauthRpc(hub, "mcp.oauth.start", {
      cwd: projectA,
      name: def.name,
    })) as { authorizationUrl: string };
    const url = new URL(authorizationUrl);
    fake.setChallenge(url.searchParams.get("code_challenge")!);
    const callback = new URL(url.searchParams.get("redirect_uri")!);
    callback.searchParams.set("code", "code-1");
    callback.searchParams.set("state", url.searchParams.get("state")!);
    expect((await fetch(callback)).status).toBe(200);
    expect(await hub.httpAuth(hub.oauthServerRef(def, projectA))).toEqual({
      Authorization: "Bearer access-2",
    });
    expect(await oauthRpc(hub, "mcp.oauth.status", { cwd: projectA })).toEqual({
      servers: [{ name: def.name, state: "signed-in" }],
    });
    expect(await oauthRpc(hub, "mcp.oauth.status", { cwd: projectB })).toEqual({
      servers: [{ name: def.name, state: "signed-in", inherited: true }],
    });
    expect(s.vault.size).toBe(2);
    const hosted = [
      expect.objectContaining({ name: def.name, url: `http://127.0.0.1:4555/mcp/ext/${def.name}` }),
    ];
    expect((await hub.publication("http://127.0.0.1:4555", projectA)).servers).toEqual(hosted);
    await oauthRpc(hub, "mcp.oauth.signOut", { cwd: projectA, name: def.name });
    expect(await oauthRpc(hub, "mcp.oauth.status", { cwd: projectA })).toEqual({
      servers: [{ name: def.name, state: "none" }],
    });
    expect(await hub.httpAuth(hub.oauthServerRef(def, projectA))).toBeUndefined();
    expect(await hub.httpAuth(hub.oauthServerRef(def, projectB))).toEqual(ownerAuth);
    expect(await hub.httpAuth(hub.oauthServerRef(def))).toEqual(ownerAuth);
    // Signed out for this project only: the Hub still owns it here, so no provider copy loads.
    const signedOut = await hub.publication("http://127.0.0.1:4555", projectA);
    expect(signedOut.servers).toEqual(hosted);
    expect(signedOut.disable.claude).toEqual([def.name]);
    expect(s.vault.size).toBe(1);
  });

  it("treats a signed-in http server as hub-hosted: on demand unless direct", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bycoda-mcp-oauth-hub-"));
    dirs.push(dir);
    let direct: string[] = [];
    const signedIn = new Set(["signed"]);
    const hub = new McpHub({
      dataDir: dir,
      inventory: async () => [
        http("signed", "https://a.example/mcp"),
        http("plain", "https://b.example/mcp"),
      ],
      oauth: {
        signedIn: async (server: { name: string }) => signedIn.has(server.name),
        httpAuth: async () => undefined,
      } as never,
      policy: async () => ({ version: 1, mode: "onDemand", direct }),
      files: {
        claudeConfig: join(dir, "no.json"),
        pluginsDir: join(dir, "no-plugins"),
        codexConfig: join(dir, "config.toml"),
      },
      accountDirs: async () => ({ claude: [], codex: [] }),
    });
    let published = await hub.publication("http://127.0.0.1:4555");
    expect(published.servers.map((server) => server.name)).toEqual(["plain"]);
    expect(published.disable.claude).toEqual(["signed"]);
    direct = ["signed"];
    published = await hub.publication("http://127.0.0.1:4555");
    expect(published.servers.map((server) => server.name)).toEqual(["signed", "plain"]);
    expect(published.servers).toEqual([
      expect.objectContaining({ url: "http://127.0.0.1:4555/mcp/ext/signed" }),
      expect.objectContaining({
        passthrough: expect.objectContaining({ url: "https://b.example/mcp" }),
      }),
    ]);
    expect(published.disable.claude).toEqual(["signed"]);
  });

  it("supports pre-registered OAuth client with HTTP Basic auth fallback and pasted callback URL", async () => {
    const basicServer = createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      const path = req.url ?? "";
      const json = (status: number, value: unknown, headers: Record<string, string> = {}) =>
        res
          .writeHead(status, { "Content-Type": "application/json", ...headers })
          .end(JSON.stringify(value));
      if (path === "/mcp")
        return json(
          401,
          {},
          {
            "WWW-Authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
          },
        );
      if (path === "/.well-known/oauth-protected-resource/mcp")
        return json(200, { resource: `${origin}/mcp`, authorization_servers: [origin] });
      if (path === "/.well-known/oauth-authorization-server")
        return json(200, {
          issuer: origin,
          authorization_endpoint: `${origin}/authorize`,
          token_endpoint: `${origin}/token`,
          // No registration_endpoint: requires pre-registered client.
          code_challenge_methods_supported: ["S256"],
        });
      if (path === "/token") {
        const expected = `Basic ${Buffer.from("my-client:my-secret").toString("base64")}`;
        if (req.headers.authorization !== expected) return json(401, { error: "invalid_client" });
        return json(200, {
          access_token: "basic-access-1",
          token_type: "Bearer",
          expires_in: 3600,
          refresh_token: "basic-refresh-1",
        });
      }
      return json(404, {});
    });
    await new Promise<void>((r) => basicServer.listen(0, "127.0.0.1", r));
    servers.push(basicServer);
    const origin = `http://127.0.0.1:${(basicServer.address() as AddressInfo).port}`;

    const dir = mkdtempSync(join(tmpdir(), "bycoda-mcp-oauth-manual-"));
    dirs.push(dir);
    const vault = new Map<string, string>();
    const oauth = new McpOAuth({
      dataDir: dir,
      values: {
        get: async (ref) => vault.get(ref),
        set: async (ref, value) => void vault.set(ref, value),
        delete: async (ref) => void vault.delete(ref),
      },
    });
    closers.push(() => oauth.close());

    const ref = {
      name: "google-mcp",
      url: `${origin}/mcp`,
      oauthClient: { clientId: "my-client", clientSecret: "my-secret", hasClientSecret: true },
    };
    const { authorizationUrl } = await oauth.start(ref);
    const parsed = new URL(authorizationUrl);
    expect(parsed.searchParams.get("client_id")).toBe("my-client");

    // Complete via pasted loopback callback URL instead of hitting the listener over HTTP.
    const pasted = new URL(parsed.searchParams.get("redirect_uri")!);
    pasted.searchParams.set("code", "auth-code-1");
    pasted.searchParams.set("state", parsed.searchParams.get("state")!);
    expect(await oauth.completeCallbackUrl(ref, pasted.href)).toBe("success");
    expect(await oauth.httpAuth(ref)).toEqual({ Authorization: "Bearer basic-access-1" });
    // Secret never appears in index.json.
    expect(indexText(dir)).not.toContain("my-secret");
    expect(indexText(dir)).not.toContain("basic-access-1");
  });

  it("refuses cross-origin issuer for confidential pre-registered client unless pinned", async () => {
    const fake = await fakeServer({ issuer: "https://other-issuer.example" });
    await expect(discover(fetch, fake.url, { hasClientSecret: true })).rejects.toThrow(
      "Sign-in issuer does not match this server.",
    );
  });

  it("extracts and persists non-secret account profile from JWT claims on sign-in", async () => {
    const payload = Buffer.from(
      JSON.stringify({ email: "owner@acme.test", workspace_name: "Acme Corp" }),
      "utf8",
    ).toString("base64url");
    const jwt = `eyJhbGciOiJSUzI1NiJ9.${payload}.sig`;
    const fake = await fakeServer({ idToken: jwt });
    const { oauth, dir } = setup(fake);
    const ref = { name: "acme", url: fake.url };
    const started = await oauth.start(ref);
    const parsed = new URL(started.authorizationUrl);
    fake.setChallenge(parsed.searchParams.get("code_challenge")!);
    const callback = new URL(parsed.searchParams.get("redirect_uri")!);
    callback.searchParams.set("code", "code-profile-1");
    callback.searchParams.set("state", parsed.searchParams.get("state")!);
    expect(await oauth.completeCallbackUrl(ref, callback.href)).toBe("success");
    expect(await oauth.status([ref])).toEqual([
      { name: "acme", state: "signed-in", profile: "owner@acme.test (Acme Corp)" },
    ]);
    expect(indexText(dir)).toContain("owner@acme.test (Acme Corp)");
    expect(indexText(dir)).not.toContain(SECRET_ACCESS);
  });
});

describe("OAuthStore publication consistency and capacity", () => {
  const sampleCred = (accessToken: string, refreshToken: string): StoredCredential => ({
    version: 1,
    resource: "https://mcp.example/mcp",
    server: {
      issuer: "https://auth.example",
      authorizationEndpoint: "https://auth.example/authorize",
      tokenEndpoint: "https://auth.example/token",
    },
    client: { clientId: "client-1" },
    tokens: { accessToken, refreshToken, expiresAt: 2_000_000 },
  });

  const sampleEntry = (id: string, overrides: Partial<OAuthIndexEntry> = {}): OAuthIndexEntry => ({
    id,
    name: `server-${id}`,
    account: "owner",
    state: "signed-in",
    expiresAt: 2_000_000,
    refreshable: true,
    ...overrides,
  });

  it("compensates vault only on proven nonpublication, reconciles post-rename errors, and preserves rotated refresh tokens", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bycoda-oauth-consistency-"));
    dirs.push(dir);
    const vault = new Map<string, string>();
    const values = {
      get: async (ref: string) => vault.get(ref),
      set: async (ref: string, value: string) => void vault.set(ref, value),
      delete: async (ref: string) => void vault.delete(ref),
    };
    const store = new OAuthStore(dir, values);
    const id = credentialId("linear", "https://mcp.example/mcp");
    const vaultKey = `mcp-oauth:${id}`;

    // 1. Pre-rename failure on add: newly inserted vault credential is removed.
    vi.mocked(writeFileAtomic).mockRejectedValueOnce(new Error("ENOSPC"));
    await expect(store.put(sampleEntry(id), sampleCred("acc-1", "ref-1"))).rejects.toThrow(
      "ENOSPC",
    );
    expect(vault.has(vaultKey)).toBe(false);
    expect(await store.entries()).toEqual([]);

    // Commit initial credential.
    const firstCred = sampleCred("acc-1", "ref-1");
    await store.put(sampleEntry(id, { expiresAt: 2_000_000 }), firstCred);
    expect(JSON.parse(vault.get(vaultKey)!).tokens.accessToken).toBe("acc-1");

    // 2. Pre-rename failure on replacement put: prior vault credential is restored.
    vi.mocked(writeFileAtomic).mockRejectedValueOnce(new Error("EBUSY"));
    await expect(
      store.put(sampleEntry(id, { expiresAt: 3_000_000 }), sampleCred("acc-2", "ref-2")),
    ).rejects.toThrow("EBUSY");
    expect(JSON.parse(vault.get(vaultKey)!).tokens.accessToken).toBe("acc-1");
    expect((await store.entry(id))?.expiresAt).toBe(2_000_000);

    // 3. Pre-rename failure on remove: vault credential stays intact.
    vi.mocked(writeFileAtomic).mockRejectedValueOnce(new Error("EBUSY"));
    await expect(store.remove(id)).rejects.toThrow("EBUSY");
    expect(JSON.parse(vault.get(vaultKey)!).tokens.accessToken).toBe("acc-1");
    expect(await store.entry(id)).toBeDefined();

    // 4. Pre-rename failure on project signOut: vault credential stays intact.
    vi.mocked(writeFileAtomic).mockRejectedValueOnce(new Error("EBUSY"));
    await expect(store.signOutProject(sampleEntry(id, { state: "none" }))).rejects.toThrow("EBUSY");
    expect(JSON.parse(vault.get(vaultKey)!).tokens.accessToken).toBe("acc-1");
    expect((await store.entry(id))?.state).toBe("signed-in");

    // 5. Post-rename failure (AtomicWritePublishedError) on put: keeps new vault credential and refreshes cache.
    vi.mocked(writeFileAtomic).mockImplementationOnce(async (...args) => {
      await atomicMock.realWrite!(...args);
      throw new AtomicWritePublishedError(new Error("dir sync failed"));
    });
    const secondCred = sampleCred("acc-2", "ref-2");
    await expect(
      store.put(sampleEntry(id, { expiresAt: 3_000_000 }), secondCred),
    ).rejects.toBeInstanceOf(AtomicWritePublishedError);
    expect(JSON.parse(vault.get(vaultKey)!).tokens.accessToken).toBe("acc-2");
    expect((await store.entry(id))?.expiresAt).toBe(3_000_000);
    const reloaded = new OAuthStore(dir, values);
    expect((await reloaded.entry(id))?.expiresAt).toBe(3_000_000);

    // 6. Pre-rename failure on refresh (putIfCurrent): rotated refresh credential is NOT lost.
    vi.mocked(writeFileAtomic).mockRejectedValueOnce(new Error("ENOSPC"));
    await expect(
      store.putIfCurrent(
        sampleEntry(id, { expiresAt: 4_000_000 }),
        sampleCred("acc-3", "ref-rotated-3"),
        secondCred,
      ),
    ).rejects.toThrow("ENOSPC");
    expect(JSON.parse(vault.get(vaultKey)!).tokens.refreshToken).toBe("ref-rotated-3");

    // 7. Post-rename failure on remove: deferred vault delete runs and cache refreshes.
    vi.mocked(writeFileAtomic).mockImplementationOnce(async (...args) => {
      await atomicMock.realWrite!(...args);
      throw new AtomicWritePublishedError(new Error("dir sync failed"));
    });
    await expect(store.remove(id)).rejects.toBeInstanceOf(AtomicWritePublishedError);
    expect(vault.has(vaultKey)).toBe(false);
    expect(await store.entry(id)).toBeUndefined();
    expect(await new OAuthStore(dir, values).entries()).toEqual([]);
  });

  it("enforces the 256-entry limit before vault writes and on error rows while allowing replacement", async () => {
    const fake = await fakeServer();
    const dir = mkdtempSync(join(tmpdir(), "bycoda-oauth-capacity-"));
    dirs.push(dir);
    const vault = new Map<string, string>();
    const setSpy = vi.fn(async (ref: string, value: string) => void vault.set(ref, value));
    const values = {
      get: async (ref: string) => vault.get(ref),
      set: setSpy,
      delete: async (ref: string) => void vault.delete(ref),
    };
    const store = new OAuthStore(dir, values);
    const existingServer = { name: "slot-0", url: fake.url };
    const existingId = credentialId(existingServer.name, existingServer.url);
    const seeded: OAuthIndexEntry[] = [sampleEntry(existingId, { name: existingServer.name })];
    for (let i = 1; i < 256; i++) {
      seeded.push(sampleEntry(`seed-${i}`, { name: `slot-${i}` }));
    }
    await atomicMock.realWrite!(
      join(dir, "mcp-hub", "oauth", "index.json"),
      JSON.stringify({ version: 1, entries: seeded }),
      { mode: 0o600 },
    );

    const oauth = new McpOAuth({ dataDir: dir, values, fetch });
    closers.push(() => oauth.close());

    // 257th new server sign-in fails with zero vault writes and no extra error row.
    const extraServer = { name: "slot-257", url: fake.url };
    const startedExtra = await oauth.start(extraServer, 45999);
    const extraUrl = new URL(startedExtra.authorizationUrl);
    fake.setChallenge(extraUrl.searchParams.get("code_challenge")!);
    expect(
      await oauth.completeRelay(extraServer, {
        state: extraUrl.searchParams.get("state")!,
        code: "code-257",
      }),
    ).toBe("failure");
    expect(setSpy).not.toHaveBeenCalled();
    expect(JSON.parse(indexText(dir)).entries).toHaveLength(256);
    expect(await store.entries()).toHaveLength(256);

    // Replacing an existing entry among the 256 entries remains allowed.
    const startedExisting = await oauth.start(existingServer, 45999);
    const existingUrl = new URL(startedExisting.authorizationUrl);
    fake.setChallenge(existingUrl.searchParams.get("code_challenge")!);
    expect(
      await oauth.completeRelay(existingServer, {
        state: existingUrl.searchParams.get("state")!,
        code: "code-replace",
      }),
    ).toBe("success");
    expect(setSpy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(indexText(dir)).entries).toHaveLength(256);
  });

  it("reconciles vault set() throwing AtomicWritePublishedError and persists failed deletes across restarts", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bycoda-oauth-vault-reconcile-"));
    dirs.push(dir);
    const vault = new Map<string, string>();
    let throwAfterSet = false;
    let failDeletes = false;
    const values = {
      get: async (ref: string) => vault.get(ref),
      set: async (ref: string, value: string) => {
        vault.set(ref, value);
        if (throwAfterSet) {
          throwAfterSet = false;
          throw new AtomicWritePublishedError(new Error("vault dir sync failed"));
        }
      },
      delete: async (ref: string) => {
        if (failDeletes) throw new Error("persistent vault delete failure");
        vault.delete(ref);
      },
    };
    const store = new OAuthStore(dir, values);
    const id = credentialId("linear", "https://mcp.example/mcp");
    const vaultKey = `mcp-oauth:${id}`;

    // 1. Add where vault set() publishes then throws AtomicWritePublishedError: vault entry is deleted.
    throwAfterSet = true;
    await expect(
      store.put(sampleEntry(id), sampleCred("acc-new", "ref-new")),
    ).rejects.toBeInstanceOf(AtomicWritePublishedError);
    expect(vault.has(vaultKey)).toBe(false);
    expect(await store.entries()).toEqual([]);

    // Commit initial credential.
    await store.put(sampleEntry(id, { expiresAt: 2_000_000 }), sampleCred("acc-1", "ref-1"));

    // 2. Replacement where vault set() publishes then throws AtomicWritePublishedError: prior credential restored.
    throwAfterSet = true;
    await expect(
      store.put(sampleEntry(id, { expiresAt: 3_000_000 }), sampleCred("acc-2", "ref-2")),
    ).rejects.toBeInstanceOf(AtomicWritePublishedError);
    expect(JSON.parse(vault.get(vaultKey)!).tokens.accessToken).toBe("acc-1");

    // 3. Delete keeps failing; persistent non-secret cleanup file survives restart and retries on a new OAuthStore.
    failDeletes = true;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await store.remove(id);
    } finally {
      warn.mockRestore();
    }
    expect(vault.has(vaultKey)).toBe(true);
    const cleanupFile = join(dir, "mcp-hub", "oauth", "pending-cleanup.json");
    const cleanupJson = readFileSync(cleanupFile, "utf8");
    expect(cleanupJson).toContain(vaultKey);
    expect(cleanupJson).not.toContain("acc-1");
    expect(cleanupJson).not.toContain("ref-1");

    failDeletes = false;
    const restarted = new OAuthStore(dir, values);
    expect(await restarted.entries()).toEqual([]);
    expect(vault.has(vaultKey)).toBe(false);
  });

  it("refuses to reuse a key while its pending-delete record cannot be unlinked, and preserves the new sign-in across restart once cancelled", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bycoda-oauth-unlink-fail-"));
    dirs.push(dir);
    const vault = new Map<string, string>();
    let failDeletes = false;
    const values = {
      get: async (ref: string) => vault.get(ref),
      set: async (ref: string, value: string) => {
        vault.set(ref, value);
      },
      delete: async (ref: string) => {
        if (failDeletes) throw new Error("vault delete failed");
        vault.delete(ref);
      },
    };
    const store = new OAuthStore(dir, values);
    const id = credentialId("linear", "https://mcp.example/mcp");
    const vaultKey = `mcp-oauth:${id}`;
    const cleanupFile = join(dir, "mcp-hub", "oauth", "pending-cleanup.json");

    await store.put(sampleEntry(id, { expiresAt: 2_000_000 }), sampleCred("acc-old", "ref-old"));
    failDeletes = true;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await store.remove(id);
      // Vault delete recovers, but unlinking pending-cleanup.json fails.
      failDeletes = false;
      fsHooks.unlinkErrorFor = (target) =>
        target.endsWith("pending-cleanup.json")
          ? Object.assign(new Error("unlink EACCES"), { code: "EACCES" })
          : undefined;
      await expect(
        store.put(sampleEntry(id, { expiresAt: 3_000_000 }), sampleCred("acc-new", "ref-new")),
      ).rejects.toThrow(/cleanup/i);
    } finally {
      warn.mockRestore();
    }
    expect(vault.get(vaultKey)).toBeUndefined();
    expect(readFileSync(cleanupFile, "utf8")).toContain(vaultKey);

    // Once unlink works again, signing in cancels the cleanup record durably and survives restart.
    fsHooks.unlinkErrorFor = undefined;
    const restarted = new OAuthStore(dir, values);
    await restarted.put(
      sampleEntry(id, { expiresAt: 3_000_000 }),
      sampleCred("acc-new", "ref-new"),
    );

    const afterRestart = new OAuthStore(dir, values);
    expect(await afterRestart.entries()).toHaveLength(1);
    expect(JSON.parse(vault.get(vaultKey)!).tokens.accessToken).toBe("acc-new");
  });

  it("ignores a corrupt pending-cleanup file with a warning, allows sign-in, and keeps the value across restart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bycoda-oauth-corrupt-cleanup-"));
    dirs.push(dir);
    const cleanupFile = join(dir, "mcp-hub", "oauth", "pending-cleanup.json");
    mkdirSync(join(dir, "mcp-hub", "oauth"), { recursive: true });
    writeFileSync(cleanupFile, "{corrupt json");

    const vault = new Map<string, string>();
    const values = {
      get: async (ref: string) => vault.get(ref),
      set: async (ref: string, value: string) => {
        vault.set(ref, value);
      },
      delete: async (ref: string) => {
        vault.delete(ref);
      },
    };
    const store = new OAuthStore(dir, values);
    const id = credentialId("linear", "https://mcp.example/mcp");
    const vaultKey = `mcp-oauth:${id}`;

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await store.put(
        sampleEntry(id, { expiresAt: 3_000_000 }),
        sampleCred("acc-fresh", "ref-fresh"),
      );
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
    expect(existsSync(cleanupFile)).toBe(false);

    const restarted = new OAuthStore(dir, values);
    expect(await restarted.entries()).toHaveLength(1);
    expect(JSON.parse(vault.get(vaultKey)!).tokens.accessToken).toBe("acc-fresh");
  });
});
