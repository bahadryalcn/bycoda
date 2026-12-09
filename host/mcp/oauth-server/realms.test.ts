import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostStore } from "../../store";
import type { OAuthClient } from "./clients";
import { MAX_CLIENTS } from "./clients";
import { redirectUriMatches } from "./registration";
import { McpOAuthServer } from "./server";

const PUBLIC = "https://bycoda.example.test";
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0)) await fn();
});

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "bycoda-mcp-oauth-realms-"));
  const store = new HostStore(join(dir, "host.db"));
  const clock = { now: 1_000_000 };
  const pushed = vi.fn();
  const server = new McpOAuthServer(store, () => clock.now, pushed);
  await server.ready;
  cleanup.push(async () => {
    await store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const register = async (remote: boolean, name = "Client") =>
    (await server.clients.register(
      { redirectUris: ["http://127.0.0.1:53682/callback"], name, scopes: undefined },
      remote,
    ))!;
  let state = 0;
  const consent = (client: OAuthClient, remote: boolean) =>
    server.consents.create({
      client,
      redirectUri: client.redirectUris[0]!,
      state: `state-${++state}`,
      challenge: "c".repeat(43),
      resource: remote ? `${PUBLIC}/mcp` : "/mcp",
      scopes: ["conversation:read"],
    });
  return { server, store, clock, pushed, register, consent };
}

describe("OAuth realms", () => {
  it("gives remote consents their own creation window and pending cap", async () => {
    const s = await setup();
    const remoteClients = await Promise.all([1, 2, 3, 4].map(() => s.register(true)));
    // The remote creation window admits six a minute; local requests are unaffected.
    const remote = [];
    for (let n = 0; n < 7; n++) remote.push(await s.consent(remoteClients[n % 4]!, true));
    expect(remote.slice(0, 6).every(Boolean)).toBe(true);
    expect(remote[6]).toBeUndefined();
    const local = await s.register(false);
    expect(await s.consent(local, false)).toBeDefined();
    // A minute later the remote window reopens, but ten remote requests are already waiting.
    s.clock.now += 61_000;
    for (let n = 0; n < 4; n++) expect(await s.consent(remoteClients[n]!, true)).toBeDefined();
    // This client has two waiting, under its own cap of three: the realm's cap of ten refuses.
    expect(await s.consent(remoteClients[2]!, true)).toBeUndefined();
    expect(await s.consent(local, false)).toBeDefined();
  });

  it("tells the owner's phones at most once a minute per realm", async () => {
    const s = await setup();
    const local = await s.register(false);
    const remote = await s.register(true);
    const show = async (client: OAuthClient, isRemote: boolean) => {
      const created = (await s.consent(client, isRemote))!;
      await s.server.consents.poll(created.id, created.nonce);
      return created.id;
    };
    const first = await show(local, false);
    await show(local, false);
    const remoteFirst = await show(remote, true);
    expect(s.pushed.mock.calls).toEqual([[first], [remoteFirst]]);
    s.clock.now += 60_000;
    const later = await show(local, false);
    expect(s.pushed).toHaveBeenLastCalledWith(later);
    expect(s.pushed).toHaveBeenCalledTimes(3);
  });

  it("never evicts a local client to make room for remote registrations", async () => {
    const s = await setup();
    const local = await s.register(false, "Local");
    for (let n = 0; n <= MAX_CLIENTS; n++) expect(await s.register(true)).toBeDefined();
    expect(await s.server.clients.get(local.id)).toMatchObject({ name: "Local" });
  });
});

describe("loopback redirect ports", () => {
  it.each([
    ["http://127.0.0.1:53682/callback", "http://127.0.0.1:61000/callback"],
    ["http://127.0.0.1/callback", "http://127.0.0.1:61000/callback"],
    ["http://[::1]:9000/cb?x=1", "http://[::1]:9001/cb?x=1"],
    ["http://localhost:3000/cb", "http://localhost:4000/cb"],
    ["https://client.example/cb", "https://client.example/cb"],
  ])("matches %s with %s", (registered, requested) =>
    expect(redirectUriMatches(registered, requested)).toBe(true),
  );

  it.each([
    ["http://127.0.0.1:53682/callback", "http://127.0.0.1:61000/other"],
    ["http://127.0.0.1:53682/callback", "http://localhost:53682/callback"],
    ["http://127.0.0.1:53682/callback", "http://127.0.0.1:61000/callback?x=1"],
    ["http://127.0.0.1:53682/callback", "https://127.0.0.1:53682/callback"],
    ["http://127.0.0.1:53682/callback", "http://user@127.0.0.1:61000/callback"],
    ["http://127.0.0.1:53682/callback", "http://127.0.0.1:61000/callback#x"],
    ["https://client.example/cb", "https://client.example:8443/cb"],
    ["https://client.example/cb", "https://client.example/cb/"],
  ])("refuses %s with %s", (registered, requested) =>
    expect(redirectUriMatches(registered, requested)).toBe(false),
  );
});
