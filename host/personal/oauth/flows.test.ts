import { createServer } from "node:http";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { AddressInfo } from "node:net";
import { it, expect, afterEach, vi } from "vitest";
import { PersonalAccounts, type Account } from "../accounts";
import { personalAccountsResponseSchema } from "../../../src/shared/model/host-contracts/personal-accounts";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanup.splice(0)) fn();
});
async function fixture() {
  const db = new DatabaseSync(":memory:");
  const secrets = new Map<string, string>([["social", "unrelated"]]);
  let accounts: PersonalAccounts;
  let now = Date.now();
  const requests: URLSearchParams[] = [];
  const options: {
    error: string;
    scope: string;
    pending: boolean;
    description?: string;
    page: string;
    subject: string;
    /** Runs when a secret was written, before the write returns. */
    written?: () => Promise<void>;
  } = {
    error: "",
    scope: "https://mail.google.com/",
    pending: false,
    page: "https://microsoft.com/devicelogin",
    subject: "owner",
  };
  let deviceScope = "";
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const tenant = "9188040d-6c67-4c5b-b112-36a304b66dad";
  const server = createServer(async (req, res) => {
    if (accounts.oauth.http(req, res)) return;
    const send = (data: object, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    };
    if (req.url === "/v1/userinfo")
      return send({ sub: options.subject, email: "owner@gmail.com", email_verified: true });
    if (req.url?.endsWith("/keys"))
      return send({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "k" }] });
    if (req.url?.endsWith("/devicecode")) {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      deviceScope = new URLSearchParams(raw).get("scope") ?? "";
      const service = deviceScope.includes("graph.microsoft.com") ? "calendar" : "mail";
      return send({
        device_code: "device-" + service,
        user_code: "TEST-" + service,
        verification_uri: options.page,
        expires_in: 60,
        interval: 5,
      });
    }
    if (!req.url?.endsWith("/token")) return send({}, 404);
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const form = new URLSearchParams(raw);
    requests.push(form);
    if (options.error)
      return send(
        {
          error: options.error,
          error_description:
            options.description ??
            (options.error === "invalid_client" ? "AADSTS90094 admin consent required" : ""),
        },
        400,
      );
    if (options.pending) return send({ error: "authorization_pending" }, 400);
    const refresh = form.get("refresh_token");
    const ms = form.get("device_code")?.slice(7);
    const encode = (data: object) => Buffer.from(JSON.stringify(data)).toString("base64url");
    const jwt =
      encode({ alg: "RS256", kid: "k" }) +
      "." +
      encode({
        aud: "ms-client",
        email: "test@outlook.com",
        sub: options.subject,
        iss: "https://login.microsoftonline.com/" + tenant + "/v2.0",
        tid: tenant,
        exp: now / 1000 + 600,
        nbf: now / 1000 - 60,
      });
    send({
      access_token: "test-access-" + requests.length,
      expires_in: 3600,
      refresh_token: refresh ? "rotated" : ms ? "grant-" + ms : "first-grant",
      scope:
        ms === "calendar" || form.get("scope")?.includes("graph.microsoft.com")
          ? "https://graph.microsoft.com/Calendars.ReadWrite openid"
          : ms || form.get("scope")
            ? "IMAP.AccessAsUser.All SMTP.Send"
            : options.scope,
      id_token: ms
        ? jwt + "." + sign("RSA-SHA256", Buffer.from(jwt), privateKey).toString("base64url")
        : undefined,
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  const redirect = base + "/social/oauth/youtube/callback";
  const env = {
    BYCODA_SOCIAL_YOUTUBE_CLIENT_ID: "google-client",
    BYCODA_SOCIAL_YOUTUBE_CLIENT_SECRET: "google-secret",
    BYCODA_SOCIAL_YOUTUBE_REDIRECT_URI: redirect,
    BYCODA_MICROSOFT_CLIENT_ID: "ms-client",
  };
  const tested: Account[] = [];
  const test = vi.fn(async (a: Account) => {
    tested.push(a);
  });
  const vault = {
    get: async (k: string) => secrets.get(k),
    set: async (k: string, v: string) => {
      secrets.set(k, v);
      await options.written?.();
    },
    delete: async (k: string) => {
      secrets.delete(k);
    },
  };
  const open = (config: NodeJS.ProcessEnv = env) =>
    new PersonalAccounts(db, vault, test, {
      env: config,
      now: () => now,
      fetcher: async (input, init) => fetch(base + new URL(String(input)).pathname, init),
    });
  accounts = open();
  cleanup.push(() => {
    server.close();
    server.closeAllConnections();
    db.close();
  });
  const ctx = { signal: AbortSignal.timeout(10000), authorized: () => true };
  const rpc = async (input: unknown) => {
    const result = await accounts.request(input, ctx);
    return personalAccountsResponseSchema.parse(result);
  };
  const start = async (provider = "google", services = ["mail"], accountId?: string) => {
    const result = await rpc({ op: "oauth.start", provider, services, timeZone: "UTC", accountId });
    const url = new URL(result.oauth!.url!);
    const id = result.oauth!.id;
    const state = url.searchParams.get("state")!;
    const callback = (query = "code=good", key = state) =>
      fetch(redirect + "?" + new URLSearchParams({ state: key }) + "&" + query);
    return { url, id, state, callback, status: () => rpc({ op: "oauth.status", id }) };
  };
  return {
    accounts,
    open,
    ctx,
    rpc,
    start,
    requests,
    options,
    secrets,
    tested,
    redirect,
    failTest: () => test.mockRejectedValueOnce(new Error("unreachable")),
    deviceScope: () => deviceScope,
    advance: (ms: number) => {
      now += ms;
    },
  };
}
it("binds Google to exact loopback, one-use state and PKCE, with independent mail consent", async () => {
  const f = await fixture();
  const g = await f.start();
  const q = g.url.searchParams;
  expect(
    f.accounts.oauth.http(
      { url: "/social/oauth/youtube/callback?state=social" } as import("node:http").IncomingMessage,
      {} as import("node:http").ServerResponse,
    ),
  ).toBe(false);
  const wrong = {
    url: "/social/oauth/youtube/callback?state=" + g.state + "&code=bad",
    method: "GET",
    socket: { remoteAddress: "127.0.0.1", localPort: 1 },
    headers: { host: "localhost:1" },
  };
  const reply = { writeHead: vi.fn(), end: vi.fn() };
  expect(
    f.accounts.oauth.http(
      wrong as import("node:http").IncomingMessage,
      reply as unknown as import("node:http").ServerResponse,
    ),
  ).toBe(true);
  expect(reply.writeHead).toHaveBeenCalledWith(400, expect.anything());
  expect(q.get("scope")).toBe("openid email https://mail.google.com/");
  expect(q.get("redirect_uri")).toBe(f.redirect);
  expect(q.get("code_challenge_method")).toBe("S256");
  expect(q.get("include_granted_scopes")).toBe("false");
  expect((await g.callback("code=no", "personal.mismatch")).status).toBe(400);
  expect((await g.callback("code=no&state=second")).status).toBe(400);
  expect((await g.status()).oauth?.state).toBe("pending");
  expect(f.requests).toHaveLength(0);
  expect((await g.callback()).status).toBe(200);
  expect((await g.callback()).status).toBe(400);
  expect(f.secrets.size).toBe(1);
  const result = await g.status();
  expect(result).toMatchObject({
    oauth: { state: "connected" },
    accounts: [{ provider: "gmail", mail: true }],
    signIn: { google: true, microsoft: true },
  });
  expect(JSON.stringify(result)).not.toMatch(/test-access|first-grant|google-secret/);
  expect(f.requests[0].get("redirect_uri")).toBe(f.redirect);
  expect(createHash("sha256").update(f.requests[0].get("code_verifier")!).digest("base64url")).toBe(
    q.get("code_challenge"),
  );
  await g.status();
  expect(f.requests).toHaveLength(1);
  await f.rpc({ op: "remove", id: result.accounts![0].id });
  expect([...f.secrets.entries()]).toEqual([["social", "unrelated"]]);
});
it("requests Google calendar alone and never asks for YouTube or mail scopes", async () => {
  const f = await fixture();
  f.options.scope = "https://www.googleapis.com/auth/calendar";
  const g = await f.start("google", ["calendar"]);
  expect(g.url.searchParams.get("scope")).toBe("openid email " + f.options.scope);
  await g.callback();
  expect(await g.status()).toMatchObject({ accounts: [{ calendar: "caldav", mail: false }] });
  expect(f.tested[0].accessToken).toBe("test-access-1");
});
it("rejects missing consent, denied access, expired codes and cancelled flows without saving", async () => {
  const f = await fixture();
  const denied = await f.start();
  await denied.callback("error=access_denied");
  expect((await denied.status()).oauth).toMatchObject({ state: "failed", code: "consent_missing" });
  const missing = await f.start("google", ["mail", "calendar"]);
  await missing.callback();
  expect((await missing.status()).oauth?.code).toBe("consent_missing");
  const expired = await f.start();
  await expired.callback();
  f.options.error = "invalid_grant";
  expect((await expired.status()).oauth).toMatchObject({
    state: "expired",
    code: "sign_in_expired",
  });
  const cancelled = await f.start();
  await f.rpc({ op: "oauth.cancel", id: cancelled.id });
  expect((await cancelled.callback()).status).toBe(400);
  expect((await cancelled.status()).oauth?.state).toBe("expired");
  const stale = await f.start();
  f.advance(700000);
  expect((await stale.callback()).status).toBe(400);
  expect(f.secrets.size).toBe(1);
});
it("rotates once under concurrent access, persists rotation, and stops after grant revocation", async () => {
  const f = await fixture();
  const g = await f.start();
  await g.callback();
  const id = (await g.status()).accounts![0].id;
  f.secrets.delete("social");
  f.advance(3600000);
  const values = await Promise.all(
    Array.from({ length: 8 }, () => f.accounts.load(id, f.ctx.signal)),
  );
  expect(values.every((v) => v.accessToken === "test-access-2")).toBe(true);
  expect(f.requests).toHaveLength(2);
  expect(f.requests[1].get("refresh_token")).toBe("first-grant");
  const restarted = f.open();
  f.options.error = "invalid_grant";
  await expect(restarted.load(id, f.ctx.signal)).rejects.toThrow("sign_in_expired");
  expect(f.requests[2].get("refresh_token")).toBe("rotated");
  await expect(f.open().load(id, f.ctx.signal)).rejects.toThrow("sign_in_expired");
  expect(f.requests).toHaveLength(3);
  expect(await restarted.list()).toMatchObject([{ needsSignIn: true, credentialSaved: false }]);
  f.options.error = "";
  const reconnect = await f.start();
  await reconnect.callback();
  expect((await reconnect.status()).accounts).toMatchObject([
    { id, needsSignIn: false, credentialSaved: true },
  ]);
});
it("polls Microsoft device codes at the returned interval and verifies the identity", async () => {
  const f = await fixture();
  const m = await f.start("microsoft");
  expect(m.url.hostname).toBe("microsoft.com");
  expect((await m.status()).oauth?.state).toBe("pending");
  expect(f.requests).toHaveLength(0);
  f.options.pending = true;
  f.advance(5000);
  await m.status();
  f.options.pending = false;
  expect((await m.status()).oauth?.state).toBe("pending");
  f.advance(5000);
  expect(await m.status()).toMatchObject({
    oauth: { state: "connected" },
    accounts: [{ provider: "outlook", mail: true }],
  });
  expect(f.tested[0].address).toBe("test@outlook.com");
  expect(f.deviceScope()).not.toContain("Calendars");
  const denied = await f.start("microsoft");
  f.options.error = "invalid_client";
  f.advance(5000);
  expect((await denied.status()).oauth?.code).toBe("admin_consent_required");
  const expired = await f.start("microsoft");
  f.advance(61000);
  expect((await expired.status()).oauth?.state).toBe("expired");
});
it("hides missing clients, rejects external redirects and disallows pasted tokens", async () => {
  const f = await fixture();
  expect(await f.open({}).request({ op: "list" }, f.ctx)).toMatchObject({
    signIn: { google: false, microsoft: false },
  });
  expect(
    f.open({
      BYCODA_SOCIAL_YOUTUBE_CLIENT_ID: "id",
      BYCODA_SOCIAL_YOUTUBE_CLIENT_SECRET: "secret",
      BYCODA_SOCIAL_YOUTUBE_REDIRECT_URI: "https://example.com/social/oauth/youtube/callback",
    }).oauth.signIn.google,
  ).toBe(false);
  await expect(
    f.rpc({
      op: "add",
      account: {
        provider: "gmail",
        address: "a@example.com",
        timeZone: "UTC",
        refreshToken: "bad",
        calendar: { kind: "ics", url: "https://example.com/a" },
      },
    }),
  ).rejects.toThrow();
});
it("asks Microsoft for calendar access only when chosen and takes one code per service", async () => {
  const f = await fixture();
  const calendar = await f.start("microsoft", ["calendar"]);
  expect(f.deviceScope()).toContain("https://graph.microsoft.com/Calendars.ReadWrite");
  expect(f.deviceScope()).not.toContain("outlook.office.com");
  f.advance(5000);
  expect(await calendar.status()).toMatchObject({
    oauth: { state: "connected" },
    accounts: [{ provider: "outlook", mail: false, calendar: "caldav" }],
  });
  expect(f.tested[0]).toMatchObject({ graphToken: "test-access-1", calendar: { kind: "graph" } });
  expect(f.tested[0].accessToken).toBeUndefined();

  const both = await f.start("microsoft", ["calendar", "mail"]);
  expect(f.deviceScope()).not.toContain("graph.microsoft.com");
  f.advance(5000);
  const second = {
    id: both.id,
    state: "pending",
    url: "https://microsoft.com/devicelogin",
    userCode: "TEST-calendar",
    service: "calendar",
  };
  const half = await both.status();
  expect(half.oauth).toEqual(second);
  expect(half.accounts).toMatchObject([{ mail: false }, { mail: true }]);
  expect(half.accounts![1].calendar).toBeUndefined();
  expect(f.deviceScope()).not.toContain("outlook.office.com");
  expect((await both.status()).oauth).toEqual(second);
  f.advance(5000);
  const result = await both.status();
  expect(result.oauth).toEqual({ id: both.id, state: "connected" });
  expect(result.accounts).toHaveLength(2);
  expect(f.tested[1]).toMatchObject({ accessToken: "test-access-2", calendar: undefined });
  expect(f.tested[2]).toMatchObject({ graphToken: "test-access-3", mail: undefined });
  const id = result.accounts!.find((a) => a.mail)!.id;
  expect(JSON.parse(f.secrets.get("personal." + id)!).oauth).toMatchObject({
    services: ["mail", "calendar"],
    refresh: { mail: "grant-mail", calendar: "grant-calendar" },
  });
  f.advance(3600000);
  const before = f.requests.length;
  const loaded = await Promise.all([
    f.accounts.load(id, f.ctx.signal, "mail"),
    f.accounts.load(id, f.ctx.signal, "calendar"),
  ]);
  expect(loaded[0].accessToken).toBeTruthy();
  expect(loaded[0].graphToken).toBeUndefined();
  expect(loaded[1].graphToken).toBeTruthy();
  expect(loaded[1].accessToken).toBeUndefined();
  const scopes = f.requests.slice(before).map((form) => form.get("scope"));
  expect(scopes).toHaveLength(2);
  expect(scopes[0]).toContain("IMAP.AccessAsUser.All");
  expect(scopes[0]).not.toContain("graph.microsoft.com");
  expect(scopes[1]).toContain("graph.microsoft.com");
  expect(f.requests.slice(before).map((form) => form.get("refresh_token"))).toEqual([
    "grant-mail",
    "grant-calendar",
  ]);
  expect(JSON.stringify([half, result])).not.toMatch(/test-access|grant-|rotated/);
});
it("keeps the first Microsoft service when the second is cancelled or fails", async () => {
  const f = await fixture();
  const half = async () => {
    f.options.error = "";
    f.options.subject = "owner";
    const both = await f.start("microsoft", ["mail", "calendar"]);
    f.advance(5000);
    expect((await both.status()).oauth).toMatchObject({ state: "pending", service: "calendar" });
    f.advance(5000);
    return both;
  };
  const missing = (code: string) => ({ state: "connected", service: "calendar", code });
  const cancelled = await half();
  const reply = await f.rpc({ op: "oauth.cancel", id: cancelled.id });
  expect(reply.oauth).toEqual({ id: cancelled.id, ...missing("cancelled") });
  expect(reply.accounts).toMatchObject([{ mail: true, needsSignIn: false }]);
  expect((await cancelled.status()).oauth).toMatchObject(missing("cancelled"));
  const denied = await half();
  f.options.error = "authorization_declined";
  expect((await denied.status()).oauth).toMatchObject(missing("consent_missing"));
  const other = await half();
  f.options.subject = "somebody-else";
  const refused = await other.status();
  expect(refused.oauth).toMatchObject(missing("different_account"));
  expect(refused.accounts!.every((a) => a.mail && !a.calendar)).toBe(true);
  const late = await half();
  f.advance(60_000);
  expect((await late.status()).oauth).toMatchObject(missing("sign_in_expired"));
  const removed = await half();
  const { accounts } = await f.rpc({ op: "list" });
  await f.rpc({ op: "remove", id: accounts!.at(-1)!.id });
  expect((await removed.status()).oauth?.state).toBe("failed");
});
it("ends a sign-in at once when its account is removed", async () => {
  const g = await fixture();
  const scope = "https://mail.google.com/ https://www.googleapis.com/auth/calendar";
  g.options.scope = scope;
  const first = await g.start();
  await first.callback();
  const [{ id: target }] = (await first.status()).accounts!;
  const more = await g.start("google", ["calendar"], target);
  await g.rpc({ op: "remove", id: target });
  expect((await more.status()).oauth).toMatchObject({ state: "failed", code: "account_missing" });
  expect((await more.callback()).status).toBe(400);

  const f = await fixture();
  const both = await f.start("microsoft", ["mail", "calendar"]);
  f.advance(5000);
  const [saved] = (await both.status()).accounts!;
  await f.rpc({ op: "remove", id: saved.id });
  // No time passes, so nothing is asked from Microsoft here.
  const { oauth, accounts } = await both.status();
  expect(oauth).toMatchObject({ id: both.id, state: "failed" });
  expect(oauth?.url ?? oauth?.userCode).toBeUndefined();
  expect(accounts).toEqual([]);
});
it("undoes the last write of a sign-in that is cancelled during it", async () => {
  const f = await fixture();
  const cancelDuringWrite = (id: string) => {
    let reply: ReturnType<typeof f.rpc> | undefined;
    f.options.written = async () => {
      f.options.written = undefined;
      reply = f.rpc({ op: "oauth.cancel", id });
      await new Promise((resolve) => setTimeout(resolve, 20));
    };
    return () => reply!;
  };
  const both = await f.start("microsoft", ["mail", "calendar"]);
  f.advance(5000);
  const [{ id }] = (await both.status()).accounts!;
  const before = f.secrets.get("personal." + id);
  const cancelled = cancelDuringWrite(both.id);
  f.advance(5000);
  const missing = { state: "connected", service: "calendar", code: "cancelled" };
  const status = await both.status();
  for (const reply of [status, await cancelled()]) {
    expect(reply.oauth).toMatchObject(missing);
    expect(reply.accounts).toMatchObject([{ id, mail: true }]);
    expect(reply.accounts![0].calendar).toBeUndefined();
  }
  expect(f.secrets.get("personal." + id)).toBe(before);
  await f.rpc({ op: "remove", id });

  const only = await f.start("microsoft", ["mail"]);
  const stopped = cancelDuringWrite(only.id);
  f.advance(5000);
  await only.status();
  expect((await stopped()).accounts).toEqual([]);
  expect([...f.secrets.keys()]).toEqual(["social"]);
});
it.each(["google", "microsoft"])(
  "adds or repairs a service of one %s account",
  async (provider) => {
    const f = await fixture();
    f.options.scope = "https://mail.google.com/ https://www.googleapis.com/auth/calendar";
    const connect = async (services: string[], accountId?: string) => {
      const flow = await f.start(provider, services, accountId);
      if (provider === "google") await flow.callback();
      let result = await rpcStatus(flow);
      if (result.oauth?.state === "pending") result = await rpcStatus(flow);
      return result;
    };
    const rpcStatus = (flow: { status: () => ReturnType<typeof f.rpc> }) => {
      f.advance(5000);
      return flow.status();
    };
    const [{ id }] = (await connect(["mail"])).accounts!;
    const stored = () => f.secrets.get("personal." + id)!;
    const before = stored();

    f.options.subject = "somebody-else";
    const other = await connect(["calendar"], id);
    expect(other.oauth).toMatchObject({ state: "failed", code: "different_account" });
    expect(other.accounts).toHaveLength(1);
    expect(stored()).toBe(before);
    // Nobody else's mailbox or calendar was opened to find that out.
    expect(f.tested).toHaveLength(1);

    f.options.subject = "owner";
    const added = await connect(["calendar"], id);
    expect(added.oauth).toMatchObject({ state: "connected", code: undefined });
    expect(added.accounts).toMatchObject([{ id, mail: true, calendar: "caldav" }]);
    expect(JSON.parse(stored()).oauth.refresh.mail).toBe(JSON.parse(before).oauth.refresh.mail);

    // One service lost its access. Repairing it leaves the working one as it is.
    const load = (service: "mail" | "calendar") => f.accounts.load(id, f.ctx.signal, service);
    f.advance(3600000);
    Object.assign(f.options, { error: "invalid_grant", description: "AADSTS65001 no consent" });
    await expect(load("mail")).rejects.toThrow("consent_missing");
    Object.assign(f.options, { error: "", description: undefined });
    const calendar = JSON.parse(stored()).oauth.refresh.calendar;
    const repaired = await connect(["mail"], id);
    expect(repaired.accounts).toMatchObject([
      { id, mail: true, calendar: "caldav", needsSignIn: false },
    ]);
    expect(JSON.parse(stored()).oauth.refresh.calendar).toBe(calendar);
    expect((await load("mail")).accessToken).toBeTruthy();

    // Signing in again for everything also stays in place, although nothing had failed.
    const again = await connect(["mail", "calendar"], id);
    expect(again.oauth).toMatchObject({ state: "connected", code: undefined });
    expect(again.accounts).toMatchObject([{ id, mail: true, calendar: "caldav" }]);

    // Without the account, the same person gets a new entry.
    expect((await connect(["mail"])).accounts).toHaveLength(2);
  },
);
it("keeps an account as it was when adding a service to it fails", async () => {
  const f = await fixture();
  const mail = await f.start("microsoft", ["mail"]);
  f.advance(5000);
  const [{ id }] = (await mail.status()).accounts!;
  const before = f.secrets.get("personal." + id);
  for (const end of ["cancel", "deny", "expire", "unreachable"]) {
    const flow = await f.start("microsoft", ["calendar"], id);
    f.advance(end === "expire" ? 60_000 : 5000);
    if (end === "deny") f.options.error = "authorization_declined";
    if (end === "unreachable") f.failTest();
    const reply =
      end === "cancel" ? await f.rpc({ op: "oauth.cancel", id: flow.id }) : await flow.status();
    f.options.error = "";
    expect(reply.oauth?.state).not.toBe("connected");
    expect(reply.accounts).toMatchObject([{ id, mail: true, needsSignIn: false }]);
    expect(reply.accounts![0].calendar).toBeUndefined();
    expect(f.secrets.get("personal." + id)).toBe(before);
  }
});
it("refuses to add a sign-in to an account that cannot take it", async () => {
  const f = await fixture();
  const mail = await f.start("microsoft", ["mail"]);
  f.advance(5000);
  const [{ id: microsoft }] = (await mail.status()).accounts!;
  const { accounts } = await f.rpc({
    op: "add",
    account: {
      provider: "custom",
      address: "owner@example.com",
      timeZone: "UTC",
      calendar: { kind: "ics", url: "https://example.com/a" },
    },
  });
  const password = accounts!.find((a) => a.id !== microsoft)!.id;
  const signedIn = (id: string) => accounts!.find((a) => a.id === id)!.browserSignIn;
  expect([signedIn(microsoft), signedIn(password)]).toEqual([true, undefined]);
  const start = (provider: string, id: string) => f.start(provider, ["calendar"], id);
  await expect(start("google", password)).rejects.toMatchObject({
    code: "not_supported",
    message: expect.stringContaining("app password"),
  });
  await expect(start("google", microsoft)).rejects.toMatchObject({ code: "invalid_arguments" });
  const unknown = "11111111-1111-4111-8111-111111111111";
  await expect(start("microsoft", unknown)).rejects.toMatchObject({ code: "account_missing" });
  f.secrets.set("personal." + password, "lost");
  await expect(start("google", password)).rejects.toMatchObject({ code: "unreadable" });
  const lost = (await f.accounts.list()).find((a) => a.id === password);
  expect(lost?.browserSignIn).toBeUndefined();
  await f.rpc({ op: "remove", id: microsoft });
  await expect(start("microsoft", microsoft)).rejects.toMatchObject({ code: "account_missing" });
});
it("disables only the service that lost its consent and restores it alone", async () => {
  const f = await fixture();
  const both = await f.start("microsoft", ["mail", "calendar"]);
  for (let i = 0; i < 2; i++) {
    f.advance(5000);
    await both.status();
  }
  const { id } = (await f.accounts.list())[0];
  const load = (service: "mail" | "calendar") => f.accounts.load(id, f.ctx.signal, service);
  f.advance(3600000);
  f.options.error = "invalid_grant";
  f.options.description = "AADSTS65001: The user or administrator has not consented to use this.";
  await expect(load("calendar")).rejects.toThrow("calendar: consent_missing");
  f.options.error = "";
  expect((await load("mail")).accessToken).toBeTruthy();
  await expect(load("calendar")).rejects.toThrow("calendar: consent_missing");
  expect(await f.accounts.list()).toMatchObject([{ id, mail: true, needsSignIn: true }]);
  const again = await f.start("microsoft", ["calendar"]);
  f.advance(5000);
  expect((await again.status()).accounts).toMatchObject([
    { id, mail: true, calendar: "caldav", needsSignIn: false },
  ]);
  expect((await load("calendar")).graphToken).toBeTruthy();

  // Google uses one grant for both services, so losing it ends both.
  f.options.scope = "https://mail.google.com/ https://www.googleapis.com/auth/calendar";
  const google = await f.start("google", ["mail", "calendar"]);
  await google.callback();
  const gmail = (await google.status()).accounts!.find((a) => a.provider === "gmail")!.id;
  f.advance(3600000);
  f.options.error = "invalid_grant";
  f.options.description = "Token has been expired or revoked.";
  await expect(f.accounts.load(gmail, f.ctx.signal, "calendar")).rejects.toThrow("sign_in_expired");
  expect(JSON.parse(f.secrets.get("personal." + gmail)!).oauth).toMatchObject({
    refresh: {},
    failures: { mail: "sign_in_expired", calendar: "sign_in_expired" },
  });
});
it("opens the sign-in page of known Microsoft hosts only", async () => {
  const f = await fixture();
  for (const page of [
    "https://login.live.com/oauth20_remoteconnect.srf",
    "https://login.microsoft.com/device",
  ]) {
    f.options.page = page;
    expect((await f.start("microsoft")).url.href).toBe(page);
  }
  for (const page of [
    "http://microsoft.com/devicelogin",
    "https://microsoft.com.example.com/devicelogin",
    "https://microsoft.com:8443/devicelogin",
  ]) {
    f.options.page = page;
    await expect(f.start("microsoft")).rejects.toThrow("Unexpected Microsoft sign-in URL");
  }
});
