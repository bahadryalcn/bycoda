// Sessions' sign-in requests: one per connection and scope, an atomic claim, a dismissal that
// holds, and the Host browser only as a fallback while the owner uses this computer's desktop app.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openSessionSignIn, type McpSignInFlow } from "../session-sign-in";
import type { OAuthServerRef } from "./manager";
import {
  HOST_BROWSER_FALLBACK_MS,
  HOST_DESKTOP_FRESH_MS,
  McpSignInRequests,
  SignInDismissedError,
} from "./sign-in-requests";

const TTL = 5 * 60_000;
const URL_WITH_STATE =
  "https://auth.example.test/authorize?state=state-0123456789abcdef&redirect_uri=http%3A%2F%2F127.0.0.1%3A4321%2Fcallback";
const project = (account: string): OAuthServerRef => ({
  name: "linear",
  url: "https://mcp.example.test/mcp",
  account,
});
const origin = { server: "linear", projectId: "project-1", sessionId: "session-1" };

let clock = 1_000_000;
beforeEach(() => {
  vi.useFakeTimers();
  clock = 1_000_000;
});
afterEach(() => vi.useRealTimers());

function setup(overrides: { open?: (url: string) => Promise<unknown>; pending?: number } = {}) {
  const opened: string[] = [];
  const cancelled: string[] = [];
  const started: OAuthServerRef[] = [];
  const notified: string[] = [];
  const requests = new McpSignInRequests({
    now: () => clock,
    pendingUntil: () => overrides.pending,
    start: async (ref) => {
      started.push(ref);
      return { authorizationUrl: URL_WITH_STATE };
    },
    cancel: (_ref, state) => {
      cancelled.push(state);
      return true;
    },
    open:
      overrides.open ??
      (async (url) => {
        opened.push(url);
      }),
  });
  requests.connect({ notify: (id) => notified.push(id) });
  return { requests, opened, cancelled, started, notified };
}

/** Moves both the registry clock and the timers. */
async function advance(ms: number) {
  clock += ms;
  await vi.advanceTimersByTimeAsync(ms);
}

describe("sign-in request lifecycle", () => {
  it("keeps one request per connection and scope until it expires with the OAuth deadline", async () => {
    const s = setup();
    expect(s.requests.request(project("a"), origin)).toEqual({
      state: "opened",
      expiresAt: clock + TTL,
    });
    expect(s.requests.request(project("a"), origin)).toEqual({
      state: "waiting",
      expiresAt: clock + TTL,
    });
    // Another project's sign-in is another login, so it gets its own request.
    expect(s.requests.request(project("b"), { ...origin, projectId: "project-2" }).state).toBe(
      "opened",
    );
    expect(s.requests.list()).toEqual([
      {
        id: expect.any(String),
        server: "linear",
        serverHost: "mcp.example.test",
        projectId: "project-1",
        sessionId: "session-1",
        createdAt: clock,
        expiresAt: clock + TTL,
      },
      expect.objectContaining({ projectId: "project-2" }),
    ]);
    expect(s.notified).toHaveLength(2);
    await advance(TTL);
    expect(s.requests.list()).toEqual([]);
    expect(s.requests.request(project("a"), origin).state).toBe("opened");
  });

  it("refuses more requests than the owner can reasonably answer", () => {
    const s = setup();
    for (let i = 0; i < 16; i++) s.requests.request(project(`p${i}`), origin);
    expect(() => s.requests.request(project("p16"), origin)).toThrow(/Too many MCP sign-ins/);
  });

  it("labels requests for the owner with clean, bounded text", async () => {
    const s = setup();
    s.requests.connect({
      describe: async () => ({
        projectName: "Web\u0007 app",
        projectCwd: "/work/web",
        sessionTitle: "x".repeat(400),
      }),
    });
    s.requests.request(project("a"), origin);
    await vi.advanceTimersByTimeAsync(0);
    const [view] = s.requests.list();
    expect(view.projectName).toBe("Web  app");
    expect(view.projectCwd).toBe("/work/web");
    expect([...view.sessionTitle!].length).toBeLessThanOrEqual(120);
  });

  it("names the server's host and marks a connection only repository files declare", () => {
    const s = setup();
    s.requests.request(project("a"), { ...origin, projectFileSource: true });
    s.requests.request(
      { name: "docs", url: "http://localhost:8123/mcp", account: "b" },
      { ...origin, server: "docs" },
    );
    expect(s.requests.list()).toEqual([
      expect.objectContaining({
        server: "linear",
        serverHost: "mcp.example.test",
        projectFileSource: true,
      }),
      expect.not.objectContaining({ projectFileSource: expect.anything() }),
    ]);
    expect(s.requests.list()[1]).toMatchObject({ server: "docs", serverHost: "localhost" });
  });
});

describe("claims", () => {
  it("lets exactly one device claim a request and closes it for the others", () => {
    const s = setup();
    s.requests.request(project("a"), origin);
    const [{ id }] = s.requests.list();
    expect(s.requests.claim(id, "paste")).toEqual({
      status: "claimed",
      id,
      name: "linear",
      projectId: "project-1",
      mode: "paste",
      expiresAt: clock + TTL,
    });
    expect(s.requests.claim(id, "relay")).toEqual({ status: "closed" });
    expect(s.requests.dismiss(id)).toBe(false);
    expect(s.requests.list()).toEqual([]);
    // The session keeps waiting while the claiming device signs in.
    expect(s.requests.request(project("a"), origin).state).toBe("waiting");
    expect(s.requests.claim("unknown", "relay")).toEqual({ status: "closed" });
  });

  it("closes a request when an owner starts that connection's sign-in directly", () => {
    const s = setup();
    s.requests.request(project("a"), origin);
    const [{ id }] = s.requests.list();
    s.requests.settle(project("b"));
    expect(s.requests.list()).toHaveLength(1);
    s.requests.settle(project("a"));
    expect(s.requests.list()).toEqual([]);
    expect(s.requests.claim(id, "relay")).toEqual({ status: "closed" });
  });

  it("holds a dismissal until the request would have expired", async () => {
    const s = setup();
    s.requests.request(project("a"), origin);
    const [{ id }] = s.requests.list();
    expect(s.requests.dismiss(id)).toBe(true);
    expect(s.requests.list()).toEqual([]);
    expect(() => s.requests.request(project("a"), origin)).toThrow(SignInDismissedError);
    await advance(TTL);
    expect(s.requests.request(project("a"), origin).state).toBe("opened");
  });

  it("drops the request once the connection is signed in", () => {
    const s = setup();
    s.requests.request(project("a"), origin);
    s.requests.forget(project("a"));
    expect(s.requests.list()).toEqual([]);
    expect(s.requests.request(project("a"), origin).state).toBe("opened");
  });
});

describe("Host browser fallback", () => {
  it("never opens the Host browser while this computer's desktop app is not in use", async () => {
    const s = setup();
    s.requests.request(project("a"), origin);
    await advance(HOST_BROWSER_FALLBACK_MS);
    // A window that beats without recent input is live but nobody is at it.
    s.requests.noteHostDesktop("window-1", false);
    s.requests.request(project("b"), origin);
    await advance(HOST_BROWSER_FALLBACK_MS);
    expect(s.started).toEqual([]);
    expect(s.opened).toEqual([]);
    expect(s.requests.list()).toHaveLength(2);
  });

  it("opens the Host browser when nobody claimed in time and the owner uses this computer's app", async () => {
    const s = setup();
    s.requests.request(project("a"), origin);
    s.requests.noteHostDesktop("window-1", true);
    await advance(HOST_BROWSER_FALLBACK_MS - 1);
    expect(s.opened).toEqual([]);
    s.requests.noteHostDesktop("window-1", true);
    await advance(1);
    expect(s.started).toEqual([project("a")]);
    expect(s.opened).toEqual([URL_WITH_STATE]);
    // The Host claimed it, so no device can start a second attempt.
    expect(s.requests.list()).toEqual([]);
  });

  it("treats a desktop that stopped beating as gone", async () => {
    const s = setup();
    s.requests.noteHostDesktop("window-1", true);
    s.requests.request(project("a"), origin);
    await advance(HOST_DESKTOP_FRESH_MS + 1);
    expect(s.opened).toEqual([]);
  });

  it("leaves claimed, dismissed and already open sign-ins alone", async () => {
    const s = setup();
    s.requests.noteHostDesktop("window-1", true);
    s.requests.request(project("a"), origin);
    s.requests.request(project("b"), origin);
    const [first, second] = s.requests.list();
    s.requests.claim(first.id, "relay");
    s.requests.dismiss(second.id);
    const open = setup({ pending: clock + TTL });
    open.requests.noteHostDesktop("window-1", true);
    open.requests.request(project("c"), origin);
    s.requests.noteHostDesktop("window-1", true);
    await advance(HOST_BROWSER_FALLBACK_MS);
    expect(s.opened).toEqual([]);
    expect(open.opened).toEqual([]);
  });

  it("frees its attempt and hands the request back to the devices when the browser fails", async () => {
    const s = setup({
      open: async () => {
        throw new Error("no browser");
      },
    });
    s.requests.noteHostDesktop("window-1", true);
    s.requests.request(project("a"), origin);
    await advance(HOST_BROWSER_FALLBACK_MS);
    expect(s.cancelled).toEqual(["state-0123456789abcdef"]);
    expect(s.requests.list()).toHaveLength(1);
  });
});

describe("session results", () => {
  it("tells the session only the state, never the address", () => {
    const s = setup();
    const flow: McpSignInFlow = {
      pendingUntil: () => undefined,
      request: (ref, from) => s.requests.request(ref, from),
      forget: (ref) => s.requests.forget(ref),
    };
    const base = { server: "linear", connection: "external:linear" };
    const first = openSessionSignIn(flow, project("a"), base, false, origin);
    expect(first).toEqual({ ...base, signIn: "opened", expiresAt: expect.any(String) });
    const waiting = openSessionSignIn(flow, project("a"), base, false, origin);
    expect(waiting.signIn).toBe("waiting");
    for (const result of [first, waiting])
      expect(JSON.stringify(result)).not.toMatch(/https?:|state-|authorize|project-1|session-1/);
    expect(openSessionSignIn(flow, project("a"), base, true, origin)).toEqual({
      ...base,
      signIn: "signed-in",
    });
    expect(s.requests.list()).toEqual([]);
  });

  it("reports an attempt already open in a browser as waiting", () => {
    const s = setup();
    const flow: McpSignInFlow = {
      pendingUntil: () => clock + 1_000,
      request: (ref, from) => s.requests.request(ref, from),
      forget: (ref) => s.requests.forget(ref),
    };
    const result = openSessionSignIn(
      flow,
      project("a"),
      { server: "linear", connection: "external:linear" },
      false,
      origin,
    );
    expect(result.signIn).toBe("waiting");
    expect(s.notified).toEqual([]);
  });
});
