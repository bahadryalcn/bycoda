import { afterEach, describe, expect, it, vi } from "vitest";
import { SocialHttp } from "../../../src/integrations/social/adapter";
import type { SocialAccount } from "../../../src/features/social/model/social";
import { SocialOAuth } from "../social-oauth";
import { SocialTokenConnections } from "../social-token-connections";
import { fixture, owner, runCleanups } from "../social-test-support";
import { parseBlueskySignIn } from "./bluesky";

afterEach(runCleanups);

const DID = "did:plc:abcdefghijklmnopqrstuvwx";
const PASSWORD = "abcd-efgh-ijkl-mnop";
const jwt = (at: number, id: string) =>
  `h.${Buffer.from(JSON.stringify({ exp: Math.floor(at / 1000), id })).toString("base64url")}.s`;

async function setup() {
  const s = await fixture();
  const requests: { url: string; authorization: string | null; body: any }[] = [];
  const state = {
    did: DID,
    /** The answer to the next refresh; undefined renews the session. */
    refresh: undefined as Response | undefined,
    signIn: undefined as Response | undefined,
  };
  const session = (id: string) =>
    Response.json({
      did: state.did,
      handle: "bycoda.example.com",
      accessJwt: jwt(s.clock.value + 2 * 60 * 60_000, `access-${id}`),
      refreshJwt: jwt(s.clock.value + 60 * 24 * 60 * 60_000, `refresh-${id}`),
      didDoc: {
        service: [{ id: "#atproto_pds", serviceEndpoint: "https://morel.host.bsky.network" }],
      },
    });
  const fetcher = vi.fn(async (raw: string | URL | Request, init?: RequestInit) => {
    const url = String(raw);
    requests.push({
      url,
      authorization: new Headers(init?.headers).get("authorization"),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    });
    if (url.endsWith("createSession")) return state.signIn?.clone() ?? session("signed-in");
    if (url.endsWith("refreshSession")) return state.refresh?.clone() ?? session("renewed");
    throw new Error(`Unexpected ${url}`);
  }) as unknown as typeof fetch;
  const now = () => s.clock.value;
  const connections = new SocialTokenConnections(s.social, {}, new SocialHttp(fetcher, now), now);
  const account = await s.call<SocialAccount>("accounts.create", {
    platform: "bluesky",
    accountType: "member",
    name: "Pending",
    connection: "token",
    projectIds: [s.a.id],
  });
  const connect = (signIn: unknown = { handle: "@Bycoda.example.com", appPassword: PASSWORD }) =>
    connections.connect(owner, account.id, undefined, signIn);
  // Registers the refresh hook the running Host uses.
  new SocialOAuth(s.social, {}, fetcher, now);
  return { s, state, requests, account, connect, connections };
}

describe("Bluesky sign-in", () => {
  it("stores tokens and the app password in the vault only", async () => {
    const { s, requests, account, connect } = await setup();
    const connected = await connect();
    expect(requests).toEqual([
      {
        url: "https://bsky.social/xrpc/com.atproto.server.createSession",
        authorization: null,
        body: { identifier: "bycoda.example.com", password: PASSWORD },
      },
    ]);
    expect(connected).toMatchObject({
      platformId: DID,
      name: "@bycoda.example.com",
      connected: true,
      serviceUrl: "https://morel.host.bsky.network",
    });
    expect(s.tokens.get(account.id)).toMatchObject({
      appPassword: PASSWORD,
      expiresAt: s.clock.value + 2 * 60 * 60_000,
    });
    const visible = JSON.stringify([connected, await s.social.snapshot(owner)]);
    expect(visible).not.toContain(PASSWORD);
    expect(visible).not.toContain(s.tokens.get(account.id)!.accessToken);
  });

  it("refuses an account password and a private server before any request", async () => {
    const { requests, connect } = await setup();
    await expect(
      connect({ handle: "a.bsky.social", appPassword: "my real password" }),
    ).rejects.toThrow("app password");
    for (const service of [
      "http://127.0.0.1",
      "https://192.168.1.4",
      "localhost",
      "https://a.b:99",
    ])
      await expect(
        connect({ handle: "a.bsky.social", appPassword: PASSWORD, service }),
      ).rejects.toThrow("public HTTPS address");
    await expect(connect(null)).rejects.toThrow("handle");
    expect(requests).toHaveLength(0);
    expect(
      parseBlueskySignIn({
        handle: "a.example.com",
        appPassword: PASSWORD,
        service: "pds.example.com",
      }).service,
    ).toBe("https://pds.example.com");
  });

  it("shows a fixed text for a refused sign-in, never the server's own", async () => {
    const { s, state, account, connect } = await setup();
    state.signIn = Response.json(
      { error: "AuthenticationRequired", message: `Invalid password ${PASSWORD}` },
      { status: 401 },
    );
    await expect(connect()).rejects.toThrow(
      /^Bluesky did not accept this handle and app password\.$/,
    );
    expect(s.tokens.has(account.id)).toBe(false);
  });

  it("is an owner action: a session cannot sign in", async () => {
    const { s, account, connections, requests } = await setup();
    const session = await s.session();
    await expect(
      connections.connect(session.principal, account.id, undefined, {
        handle: "a.bsky.social",
        appPassword: PASSWORD,
      }),
    ).rejects.toThrow();
    expect(requests).toHaveLength(0);
  });
});

describe("Bluesky session refresh", () => {
  it("renews an expiring session with its refresh token and keeps the app password", async () => {
    const { s, requests, account, connect } = await setup();
    await connect();
    const before = s.tokens.get(account.id)!;
    s.clock.value = before.expiresAt! - 30_000;
    const renewed = await s.social.credentialFor(account.id);
    expect(requests.at(-1)).toMatchObject({
      url: "https://morel.host.bsky.network/xrpc/com.atproto.server.refreshSession",
      authorization: `Bearer ${before.refreshToken}`,
    });
    expect(renewed!.accessToken).not.toBe(before.accessToken);
    expect(s.tokens.get(account.id)).toMatchObject({ appPassword: PASSWORD });
  });

  it("signs in again when the refresh token ended, and asks to reconnect when that is refused", async () => {
    const { s, state, requests, account, connect } = await setup();
    await connect();
    state.refresh = Response.json({ error: "ExpiredToken" }, { status: 400 });
    s.clock.value = s.tokens.get(account.id)!.expiresAt! - 30_000;
    await s.social.credentialFor(account.id);
    expect(requests.at(-1)).toMatchObject({
      url: "https://morel.host.bsky.network/xrpc/com.atproto.server.createSession",
      body: { identifier: DID, password: PASSWORD },
    });
    state.signIn = Response.json({ error: "AuthenticationRequired" }, { status: 401 });
    s.clock.value = s.tokens.get(account.id)!.expiresAt! + 1;
    await expect(s.social.credentialFor(account.id)).rejects.toMatchObject({ code: "expired" });
    const calls = requests.length;
    await expect(s.social.credentialFor(account.id)).rejects.toMatchObject({ code: "expired" });
    // A refused password is not tried again until the owner reconnects.
    expect(requests).toHaveLength(calls);
  });

  it("does not take the session of another account", async () => {
    const { s, state, account, connect } = await setup();
    await connect();
    const before = s.tokens.get(account.id)!;
    state.did = "did:plc:someoneelse";
    s.clock.value = before.expiresAt! + 1;
    await expect(s.social.credentialFor(account.id)).rejects.toMatchObject({ code: "expired" });
    expect(s.tokens.get(account.id)).toEqual(before);
  });
});
