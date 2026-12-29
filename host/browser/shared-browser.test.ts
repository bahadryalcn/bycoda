import { expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import {
  SharedBrowser,
  SessionBrowserRegistry,
  sharedBrowserUrl,
  type BrowserLoader,
} from "./shared-browser";
import { RuntimeLogsService } from "../execution/runtime-logs";
import type { BrowserProfiles } from "./browser-profiles";

type FrameResult = { data: string; leaseId?: string; documentId?: string; navigationId?: string };

it("classifies a missing page and a screenshot timeout without masking unexpected errors", async () => {
  const timeout = Object.assign(new Error("screenshot timed out"), { name: "TimeoutError" });
  const fault = new Error("unexpected capture fault");
  const page = {
    goto: vi.fn(),
    url: () => "http://localhost:3000/",
    screenshot: vi.fn().mockRejectedValueOnce(timeout).mockRejectedValueOnce(fault),
    mouse: { click: vi.fn(), wheel: vi.fn() },
    keyboard: { type: vi.fn(), press: vi.fn() },
  };
  const browser = new SharedBrowser(async () => ({
    chromium: {
      launch: async () => ({
        newContext: async () => ({ newPage: async () => page }),
        close: vi.fn(),
      }),
    },
  }));
  try {
    await expect(browser.dispatch("browser.frame", {}, "phone")).rejects.toMatchObject({
      code: "BROWSER_NO_PAGE",
      delivery: "not-sent",
    });
    const { leaseId } = await browser.dispatch("browser.claim", {}, "phone");
    await browser.dispatch("browser.open", { url: "http://localhost:3000/", leaseId }, "phone");
    await expect(browser.dispatch("browser.frame", {}, "phone")).rejects.toMatchObject({
      code: "BROWSER_FRAME_PENDING",
      retryable: true,
    });
    await expect(browser.dispatch("browser.frame", {}, "phone")).rejects.toBe(fault);
  } finally {
    await browser.close();
  }
});

it("resizes the owned session to390px, reports real frame dimensions and bounds pointer input", async () => {
  const page = {
    goto: vi.fn(),
    url: () => "http://localhost:3000/",
    setViewportSize: vi.fn(async () => {}),
    screenshot: vi.fn(async () => Buffer.from("mobile-frame")),
    mouse: { click: vi.fn(), wheel: vi.fn() },
    keyboard: { type: vi.fn(), press: vi.fn() },
  };
  const loader: BrowserLoader = async () => ({
    chromium: {
      launch: async () => ({
        newContext: async () => ({ newPage: async () => page }),
        close: vi.fn(),
      }),
    },
  });
  const browser = new SharedBrowser(loader);
  try {
    const context = { projectId: "project", sessionId: "session" };
    const claim = await browser.dispatchForSession("browser.claim", context, "agent");
    const params = { ...context, leaseId: claim.leaseId };
    await browser.dispatchForSession("browser.open", { ...params, url: page.url() }, "agent");
    const original = await browser.dispatchForSession("browser.status", context, "agent");
    const resized = await browser.dispatchForSession(
      "browser.resize",
      { ...params, width: 390, height: 844 },
      "agent",
    );
    expect(resized.viewport).toEqual({ width: 390, height: 844 });
    expect(resized.navigationId).not.toBe(original.navigationId);
    expect(page.setViewportSize).toHaveBeenCalledWith({ width: 390, height: 844 });
    expect(await browser.dispatchForSession("browser.frame", params, "agent")).toMatchObject({
      width: 390,
      height: 844,
    });
    await browser.dispatchForSession(
      "browser.input",
      { ...params, kind: "click", x: 389, y: 843 },
      "agent",
    );
    expect(page.mouse.click).toHaveBeenCalledWith(389, 843);
    await expect(
      browser.dispatchForSession(
        "browser.input",
        { ...params, kind: "click", x: 390, y: 844 },
        "agent",
      ),
    ).rejects.toThrow("position");
    await expect(
      browser.dispatchForSession(
        "browser.resize",
        { ...params, sessionId: "other", width: 390, height: 844 },
        "agent",
      ),
    ).rejects.toThrow("this session");
    await expect(
      browser.dispatchForSession("browser.resize", { ...params, width: 0, height: 844 }, "agent"),
    ).rejects.toThrow("dimensions");
    await expect(
      browser.dispatchForSession(
        "browser.resize",
        { ...params, width: 390.5, height: 844 },
        "agent",
      ),
    ).rejects.toThrow("dimensions");
  } finally {
    await browser.close();
  }
  expect((await browser.dispatch("browser.status", {}, "agent")).viewport).toEqual({
    width: 1280,
    height: 720,
  });
});

it("lets the owner explicitly take over control with a fresh lease and rejects the old controller", async () => {
  const browser = new SharedBrowser(undefined, () => 1000);
  const agent = await browser.dispatchForSession("browser.claim", {}, "agent");
  const owner = await browser.dispatch("browser.claim", {}, "desktop", { takeover: true });
  expect(owner.controlling).toBe(true);
  expect(owner.leaseId).not.toBe(agent.leaseId);
  await expect(
    browser.dispatch("browser.release", { leaseId: agent.leaseId }, "agent"),
  ).rejects.toThrow("Claim");
  await expect(
    browser.dispatchForSession("browser.claim", { takeover: true }, "agent"),
  ).rejects.toThrow("Another");
  expect(await browser.dispatch("browser.status", {}, "desktop")).toMatchObject({
    controlling: true,
    leaseId: owner.leaseId,
  });
});

it("does not grant takeover through untrusted browser parameters", async () => {
  const browser = new SharedBrowser(undefined, () => 1000);
  await browser.dispatch("browser.claim", {}, "owner");
  await expect(browser.dispatch("browser.claim", { takeover: true }, "other")).rejects.toThrow(
    "Another",
  );
});

it("loads lazily, enforces device control leases and rejects unsupported URLs/inputs", async () => {
  let now = 1_000;
  const page = {
    goto: vi.fn(),
    url: () => "http://localhost:3000/",
    screenshot: vi.fn(async () => Buffer.from("frame")),
    mouse: { click: vi.fn(), wheel: vi.fn() },
    keyboard: { type: vi.fn(), press: vi.fn() },
  };
  const close = vi.fn();
  const loader: BrowserLoader = vi.fn(async () => ({
    chromium: {
      launch: async () => ({ newContext: async () => ({ newPage: async () => page }), close }),
    },
  }));
  const browser = new SharedBrowser(loader, () => now);
  await browser.dispatch("browser.status", {}, "a");
  expect(loader).not.toHaveBeenCalled();
  const claim = await browser.dispatch("browser.claim", {}, "a");
  await expect(browser.dispatch("browser.claim", {}, "b")).rejects.toThrow("Another client");
  await expect(
    browser.dispatch("browser.open", { url: "http://localhost:3000", leaseId: claim.leaseId }, "b"),
  ).rejects.toThrow("Claim");
  await browser.dispatch(
    "browser.open",
    { url: "http://localhost:3000", leaseId: claim.leaseId },
    "a",
  );
  expect(loader).toHaveBeenCalledTimes(1);
  const shared = (await browser.dispatch("browser.frame", {}, "b")) as FrameResult;
  expect(shared.leaseId).toBeUndefined();
  expect(shared.data).toBe(Buffer.from("frame").toString("base64"));
  await expect(
    browser.dispatch("browser.input", { leaseId: claim.leaseId, kind: "click", x: -1, y: 2 }, "a"),
  ).rejects.toThrow("position");
  now += 31_000;
  const other = await browser.dispatch("browser.claim", {}, "b");
  expect(other.controlling).toBe(true);
  browser.revoke("b");
  await expect(
    browser.dispatch("browser.input", { leaseId: other.leaseId, kind: "text", text: "x" }, "b"),
  ).rejects.toThrow("Claim");
  await browser.close();
  expect(close).toHaveBeenCalledOnce();
});
it("restricts URL protocol and rejects embedded credentials", () => {
  expect(() => sharedBrowserUrl("file:///etc/passwd")).toThrow();
  expect(() => sharedBrowserUrl("https://user:secret@host.example")).toThrow(
    expect.objectContaining({ code: "BROWSER_ADDRESS_INVALID", delivery: "not-sent" }),
  );
  expect(sharedBrowserUrl("http://localhost:3000")).toBe("http://localhost:3000/");
});

it("opens browser-bar addresses without a scheme and rejects malformed ones as plain errors", () => {
  expect(sharedBrowserUrl("www.google.com")).toBe("https://www.google.com/");
  expect(sharedBrowserUrl("  example.com/path?q=1 ")).toBe("https://example.com/path?q=1");
  expect(sharedBrowserUrl("localhost:3000")).toBe("http://localhost:3000/");
  expect(sharedBrowserUrl("192.168.1.5:8080/app")).toBe("http://192.168.1.5:8080/app");
  expect(() => sharedBrowserUrl("mailto:someone@example.com")).toThrow();
  for (const input of ["", "not a url", "http://"]) {
    let failure: unknown;
    try {
      sharedBrowserUrl(input);
    } catch (error) {
      failure = error;
    }
    // A TypeError is reported to clients as an internal "Host request failed".
    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(TypeError);
  }
});

it("reads only the agent's session without acquiring or renewing browser control", async () => {
  let now = 1000;
  const page = {
    goto: vi.fn(),
    url: () => "http://localhost:3000",
    screenshot: vi.fn(async () => Buffer.from("frame")),
    mouse: { click: vi.fn(), wheel: vi.fn() },
    keyboard: { type: vi.fn(), press: vi.fn() },
  };
  const loader: BrowserLoader = async () => ({
    chromium: {
      launch: async () => ({
        newContext: async () => ({ newPage: async () => page }),
        close: vi.fn(),
      }),
    },
  });
  const browser = new SharedBrowser(loader, () => now);
  const context = { projectId: "p", sessionId: "s" };
  const claim = await browser.dispatchForSession("browser.claim", context, "agent");
  await browser.dispatchForSession(
    "browser.open",
    { ...context, leaseId: claim.leaseId, url: "http://localhost:3000" },
    "agent",
  );
  await expect(
    browser.dispatchForSession(
      "browser.frame",
      { ...context, sessionId: "other", leaseId: claim.leaseId },
      "agent",
    ),
  ).rejects.toThrow("this session");
  try {
    now += 10_000;
    expect(await browser.dispatchForSession("browser.frame", context, "agent")).toMatchObject({
      data: Buffer.from("frame").toString("base64"),
      leaseExpiresAt: claim.leaseExpiresAt,
    });
    now = claim.leaseExpiresAt!;
    const expired = await browser.dispatchForSession("browser.frame", context, "agent");
    expect(expired).toMatchObject({ controlling: false });
    expect(expired.leaseId).toBeUndefined();
    await browser.dispatchForSession("browser.status", context, "agent");
    await expect(
      browser.dispatchForSession("browser.frame", context, "agent"),
    ).resolves.toHaveProperty("data");
    for (const [method, input] of [
      ["browser.input", { kind: "click", x: 1, y: 1 }],
      ["browser.resize", { width: 800, height: 600 }],
      ["browser.close", {}],
      ["browser.annotation.start", {}],
    ] as const) {
      await expect(
        browser.dispatchForSession(
          method,
          { ...context, ...input, leaseId: claim.leaseId },
          "agent",
        ),
      ).rejects.toThrow("Claim");
    }
    const owner = await browser.dispatch("browser.claim", context, "desktop");
    const observed = await browser.dispatchForSession(
      "browser.frame",
      { ...context, leaseId: claim.leaseId },
      "agent",
    );
    expect(observed.controlling).toBe(false);
    expect(observed.leaseId).toBeUndefined();
    expect(await browser.dispatch("browser.status", context, "desktop")).toMatchObject(owner);
    await expect(
      browser.dispatchForSession(
        "browser.input",
        {
          ...context,
          leaseId: claim.leaseId,
          kind: "click",
          x: 1,
          y: 1,
        },
        "agent",
      ),
    ).rejects.toThrow("Claim");
    for (const scope of [
      { ...context, projectId: "other" },
      { ...context, threadId: "other" },
    ])
      await expect(browser.dispatchForSession("browser.frame", scope, "agent")).rejects.toThrow(
        "this session",
      );
    await browser.dispatch("browser.release", { ...context, leaseId: owner.leaseId }, "desktop");
    await expect(
      browser.dispatchForSession("browser.frame", context, "agent"),
    ).resolves.toHaveProperty("data");
  } finally {
    await browser.close();
  }
});

function logsFixture() {
  const logs = new RuntimeLogsService();
  const pages: (EventEmitter & { goto: ReturnType<typeof vi.fn>; url(): string })[] = [];
  const close = vi.fn(async () => {});
  const loader: BrowserLoader = async () => ({
    chromium: {
      launch: async () => ({
        close,
        newContext: async () => ({
          newPage: async () => {
            let currentUrl = "about:blank";
            const page = Object.assign(new EventEmitter(), {
              goto: vi.fn(async (url: string) => {
                currentUrl = url;
              }),
              url: () => currentUrl,
              screenshot: vi.fn(async () => Buffer.from("frame")),
              mouse: { click: vi.fn(), wheel: vi.fn() },
              keyboard: { type: vi.fn(), press: vi.fn() },
            });
            pages.push(page);
            return page;
          },
        }),
      }),
    },
  });
  const browser = new SharedBrowser(loader, () => 1000, { runtimeLogs: logs });
  return { logs, pages, browser, close };
}

it("bounds property inspection for large console objects before host transfer", async () => {
  const { logs, pages, browser } = logsFixture();
  const claim = await browser.dispatch("browser.claim", {}, "owner");
  await browser.dispatch(
    "browser.open",
    { leaseId: claim.leaseId, url: "https://app.test", projectId: "project" },
    "owner",
  );
  const input: Record<string, unknown> = {};
  for (let i = 0; i < 500_000; i++) input[`field${i}`] = i;
  input.status = 503;
  let inspected = 0;
  const proxy = new Proxy(input, {
    ownKeys() {
      throw new Error("must not enumerate console objects");
    },
    getOwnPropertyDescriptor(target, key) {
      inspected++;
      return Reflect.getOwnPropertyDescriptor(target, key);
    },
  });
  let captured: unknown;
  pages[0].emit("console", {
    text: () => "large diagnostic",
    type: () => "log",
    args: () => [
      {
        evaluate: async (callback: (value: unknown) => unknown) => {
          captured = callback(proxy);
          return captured;
        },
      },
    ],
  });
  await vi.waitFor(() => expect(logs.read().entries).toHaveLength(1));
  expect(captured).toMatchObject({
    status: 503,
    $capture: expect.stringContaining("other properties omitted"),
  });
  expect(inspected).toBeLessThan(50);
  await browser.close();
});

it("captures console objects, stack traces and network failures with bounded redacted values", async () => {
  const { logs, pages, browser } = logsFixture();
  const claim = await browser.dispatch("browser.claim", {}, "owner");
  await browser.dispatch(
    "browser.open",
    {
      leaseId: claim.leaseId,
      url: "https://app.test/?token=url-secret",
      projectId: "project",
      sessionId: "session",
    },
    "owner",
  );
  const page = pages[0];
  const arg = { message: "ready", token: "object-secret", large: "x".repeat(40_000) };
  page.emit("console", {
    text: () => "ready token=text-secret",
    type: () => "log",
    location: () => ({ url: "https://app.test/src/app.ts", lineNumber: 4, columnNumber: 2 }),
    args: () => [
      {
        jsonValue: async () => arg,
        evaluate: async (callback: (value: unknown) => unknown) => callback(arg),
      },
    ],
  });
  const error = new Error("page failed password=error-secret");
  error.stack = "Error: page failed\n    at render (https://app.test/view.ts:12:7)";
  page.emit("pageerror", error);
  page.emit("requestfailed", {
    url: () => "https://app.test/api?access_token=request-secret",
    method: () => "POST",
    failure: () => ({ errorText: "net::ERR_CONNECTION_REFUSED" }),
  });
  page.emit("requestfailed", {
    url: () => "https://app.test/old",
    failure: () => ({ errorText: "net::ERR_ABORTED" }),
  });
  page.emit("response", {
    url: () => "https://app.test/api",
    status: () => 500,
    statusText: () => "Server Error",
  });
  page.emit("response", { url: () => "https://app.test/okay", status: () => 200 });
  await vi.waitFor(() => expect(logs.read().entries).toHaveLength(5));
  const snapshot = logs.read({ projectId: "project", sessionId: "session" });
  expect(
    snapshot.entries.every((entry) => entry.source === "browser" && entry.timestamp === 1000),
  ).toBe(true);
  expect(snapshot.entries.find((entry) => entry.message.startsWith("ready"))).toMatchObject({
    level: "info",
    location: { file: "https://app.test/src/app.ts", line: 5, column: 3 },
    details: [{ message: "ready", token: "[REDACTED]" }],
  });
  expect(snapshot.entries.find((entry) => entry.stack)).toMatchObject({
    level: "error",
    location: { file: "https://app.test/view.ts", line: 12, column: 7 },
  });
  expect(snapshot.entries.find((entry) => entry.message.includes("ERR_ABORTED"))?.level).toBe(
    "info",
  );
  const serialized = JSON.stringify(snapshot);
  for (const secret of [
    "url-secret",
    "object-secret",
    "text-secret",
    "error-secret",
    "request-secret",
  ])
    expect(serialized).not.toContain(secret);
  expect(serialized.length).toBeLessThan(15_000);
  await browser.close();
  expect(logs.sources()[0].available).toBe(false);
  expect(page.eventNames()).toEqual([]);
});

it("fences late events and pending console values when a new conversation opens or the browser closes", async () => {
  const { logs, pages, browser, close } = logsFixture();
  const claim = await browser.dispatch("browser.claim", {}, "owner");
  const open = (projectId: string, sessionId: string) =>
    browser.dispatch(
      "browser.open",
      { leaseId: claim.leaseId, url: "https://app.test", projectId, sessionId },
      "owner",
    );
  await open("a", "one");
  const oldPage = pages[0];
  const staleErrorHandler = oldPage.listeners("pageerror")[0];
  let finishArgument!: (value: unknown) => void;
  oldPage.emit("console", {
    text: () => "old deferred",
    type: () => "log",
    args: () => [
      {
        evaluate: () =>
          new Promise((resolve) => {
            finishArgument = resolve;
          }),
      },
    ],
  });
  await open("b", "two");
  expect(close).toHaveBeenCalledTimes(1);
  expect(oldPage.eventNames()).toEqual([]);
  oldPage.emit("pageerror", new Error("old emitted"));
  staleErrorHandler(new Error("old queued"));
  finishArgument({ value: "old resolved" });
  await Promise.resolve();
  const newPage = pages[1];
  newPage.emit("console", { text: () => "current", type: () => "log" });
  expect(logs.read({ projectId: "a" }).entries).toEqual([]);
  expect(
    logs.read({ projectId: "b", sessionId: "two" }).entries.map((entry) => entry.message),
  ).toEqual(["current"]);
  const closedErrorHandler = newPage.listeners("pageerror")[0];
  await browser.close();
  closedErrorHandler(new Error("after close"));
  await Promise.resolve();
  expect(logs.read().entries.map((entry) => entry.message)).toEqual(["current"]);
});

it("closes a page created after host shutdown rather than resurrecting the browser", async () => {
  let finishPage!: (value: unknown) => void;
  const close = vi.fn(async () => {});
  const loader = (async () => ({
    chromium: {
      launch: async () => ({
        close,
        newContext: async () => ({
          newPage: () =>
            new Promise((resolve) => {
              finishPage = resolve as (value: unknown) => void;
            }),
        }),
      }),
    },
  })) as BrowserLoader;
  const browser = new SharedBrowser(loader);
  const claim = await browser.dispatch("browser.claim", {}, "owner");
  const opening = browser.dispatch(
    "browser.open",
    { leaseId: claim.leaseId, url: "https://app.test" },
    "owner",
  );
  await vi.waitFor(() => expect(finishPage).toBeTypeOf("function"));
  await browser.close();
  finishPage({ goto: vi.fn() });
  await expect(opening).rejects.toThrow("closed during startup");
  expect(close).toHaveBeenCalledTimes(1);
  expect(await browser.dispatch("browser.status", {}, "owner")).toMatchObject({ open: false });
});

it("isolates scoped browser pages and keeps document identity through input", async () => {
  let count = 0;
  let launches = 0;
  const loader: BrowserLoader = async () => ({
    chromium: {
      launch: async () => {
        launches++;
        return {
          newContext: async () => {
            const id = ++count;
            return {
              newPage: async () => ({
                goto: async () => {},
                url: () => `https://example.com/${id}`,
                screenshot: async () => Buffer.from(`frame-${id}`),
                mouse: { click: async () => {}, wheel: async () => {} },
                keyboard: { type: async () => {}, press: async () => {} },
              }),
            };
          },
          close: async () => {},
        };
      },
    },
  });
  const registry = new SessionBrowserRegistry(loader);
  try {
    const a = { projectId: "p", sessionId: "a" };
    const b = { projectId: "p", sessionId: "b" };
    const claimA = await registry.dispatch("browser.claim", a, "owner");
    const claimB = await registry.dispatch("browser.claim", b, "owner");
    const pa = { ...a, leaseId: claimA.leaseId };
    const pb = { ...b, leaseId: claimB.leaseId };
    await registry.dispatch("browser.open", { ...pa, url: "https://example.com/a" }, "owner");
    await registry.dispatch("browser.open", { ...pb, url: "https://example.com/b" }, "owner");
    const before = (await registry.dispatch("browser.frame", pa, "owner")) as FrameResult;
    await registry.dispatch("browser.input", { ...pa, kind: "click", x: 1, y: 1 }, "owner");
    const after = (await registry.dispatch("browser.frame", pa, "owner")) as FrameResult;
    expect(launches).toBe(1);
    expect(before.data).not.toBe(
      ((await registry.dispatch("browser.frame", pb, "owner")) as FrameResult).data,
    );
    expect(after.documentId).toBe(before.documentId);
    expect(after.navigationId).not.toBe(before.navigationId);
    await registry.dispatch("browser.release", pa, "owner");
    const observedA = (await registry.dispatchForSession(
      "browser.frame",
      a,
      "agent",
    )) as FrameResult;
    const observedB = (await registry.dispatchForSession(
      "browser.frame",
      b,
      "agent",
    )) as FrameResult;
    expect(observedA.data).toBe(before.data);
    expect(observedB.data).not.toBe(observedA.data);
    await expect(
      registry.dispatchForSession("browser.frame", { ...a, projectId: "other" }, "agent"),
    ).rejects.toThrow("this session");
    await expect(registry.dispatch("browser.status", { sessionId: "a" }, "owner")).rejects.toThrow(
      "validated project",
    );
  } finally {
    await registry.close();
  }
});

it("deduplicates acknowledged input and rejects stale document coordinates", async () => {
  const click = vi.fn(async () => {});
  const loader: BrowserLoader = async () => ({
    chromium: {
      launch: async () => ({
        newContext: async () => ({
          newPage: async () => ({
            goto: async () => {},
            url: () => "https://example.com/",
            screenshot: async () => Buffer.from("frame"),
            mouse: { click, wheel: async () => {} },
            keyboard: { type: async () => {}, press: async () => {} },
          }),
        }),
        close: async () => {},
      }),
    },
  });
  const browser = new SharedBrowser(loader);
  try {
    const claim = await browser.dispatch("browser.claim", {}, "owner");
    const opened = await browser.dispatch(
      "browser.open",
      { leaseId: claim.leaseId, url: "https://example.com/" },
      "owner",
    );
    const input = {
      leaseId: claim.leaseId,
      kind: "click",
      x: 1,
      y: 1,
      documentId: opened.documentId,
      requestId: "one",
    };
    await browser.dispatch("browser.input", input, "owner");
    await browser.dispatch("browser.input", input, "owner");
    expect(click).toHaveBeenCalledTimes(1);
    await expect(browser.dispatch("browser.input", { ...input, x: 2 }, "owner")).rejects.toThrow(
      "reused",
    );
    await expect(
      browser.dispatch(
        "browser.input",
        { ...input, requestId: "two", documentId: "stale" },
        "owner",
      ),
    ).rejects.toThrow("document changed");
  } finally {
    await browser.close();
  }
});

it("isolates paired-owner presentation namespaces from native session browsers", async () => {
  const loader: BrowserLoader = async () => ({
    chromium: {
      launch: async () => ({
        newContext: async () => ({
          newPage: async () => ({
            goto: async () => {},
            url: () => "https://example.com",
            screenshot: async () => Buffer.from("frame"),
            mouse: { click: async () => {}, wheel: async () => {} },
            keyboard: { type: async () => {}, press: async () => {} },
          }),
        }),
        close: async () => {},
      }),
    },
  });
  const registry = new SessionBrowserRegistry(loader);
  try {
    const scope = { ownerPresentationScope: "origin", projectId: "p", sessionId: "s" };
    const claim = await registry.dispatch("browser.claim", scope, "owner-a");
    await registry.dispatch(
      "browser.open",
      { ...scope, leaseId: claim.leaseId, url: "https://example.com" },
      "owner-a",
    );
    expect((await registry.dispatch("browser.status", scope, "owner-b")).open).toBe(false);
    expect(
      (await registry.dispatch("browser.status", { projectId: "p", sessionId: "s" }, "owner-a"))
        .open,
    ).toBe(false);
    await expect(registry.dispatchForSession("browser.status", scope, "agent")).rejects.toThrow(
      "unavailable to agents",
    );
  } finally {
    await registry.close();
  }
});

it("frees registry capacity when closing owner-only scopes without a sessionId", async () => {
  const loader: BrowserLoader = async () => ({
    chromium: {
      launch: async () => ({
        newContext: async () => ({
          newPage: async () => ({
            goto: async () => {},
            url: () => "https://example.com",
            screenshot: async () => Buffer.from("frame"),
            mouse: { click: async () => {}, wheel: async () => {} },
            keyboard: { type: async () => {}, press: async () => {} },
          }),
        }),
        close: async () => {},
      }),
    },
  });
  const fixedNow = () => 1_700_000_000_000;
  const registry = new SessionBrowserRegistry(loader, fixedNow);
  try {
    const otherScope = { ownerPresentationScope: "scope-0" };
    const otherClaim = await registry.dispatch("browser.claim", otherScope, "owner-b");
    await registry.dispatch(
      "browser.open",
      { ...otherScope, leaseId: otherClaim.leaseId, url: "https://example.com" },
      "owner-b",
    );

    for (let i = 0; i < 17; i++) {
      const scope = { ownerPresentationScope: `scope-${i}` };
      const claim = await registry.dispatch("browser.claim", scope, "owner-a");
      await registry.dispatch(
        "browser.open",
        { ...scope, leaseId: claim.leaseId, url: "https://example.com" },
        "owner-a",
      );
      await registry.dispatch("browser.close", { ...scope, leaseId: claim.leaseId }, "owner-a");
    }

    expect((await registry.dispatch("browser.status", otherScope, "owner-b")).open).toBe(true);
  } finally {
    await registry.close();
  }
});

it("streams live frames beside a pending operation and falls back to screenshots without CDP", async () => {
  let paint: ((frame: { data: string; sessionId: number }) => void) | undefined;
  const session = {
    send: vi.fn(async () => undefined),
    on: (_event: string, listener: typeof paint) => {
      paint = listener;
    },
    detach: vi.fn(async () => {}),
  };
  let releaseClick: (() => void) | undefined;
  const page = {
    goto: vi.fn(),
    url: () => "http://localhost:3000/",
    screenshot: vi.fn(async () => Buffer.from("still")),
    context: () => ({ newCDPSession: async () => session }),
    mouse: {
      click: vi.fn(() => new Promise<void>((resolve) => (releaseClick = resolve))),
      wheel: vi.fn(),
    },
    keyboard: { type: vi.fn(), press: vi.fn() },
  };
  const loader = (async () => ({
    chromium: {
      launch: async () => ({
        newContext: async () => ({ newPage: async () => page }),
        close: vi.fn(),
      }),
    },
  })) as unknown as BrowserLoader;
  const browser = new SharedBrowser(loader);
  try {
    const claim = await browser.dispatch("browser.claim", {}, "owner");
    const params = { leaseId: claim.leaseId };
    await browser.dispatch("browser.open", { ...params, url: page.url() }, "owner");
    const click = browser.dispatch(
      "browser.input",
      { ...params, kind: "click", x: 1, y: 1 },
      "owner",
    );
    // A viewer without the lease reads while the click still holds the operation gate.
    const read = browser.dispatch("browser.frame", { after: 0, waitMs: 2000 }, "viewer");
    await vi.waitFor(() => expect(paint).toBeDefined());
    paint!({ data: "AAAA", sessionId: 1 });
    const frame = (await read) as { data?: string; frameSequence?: number; controlling: boolean };
    expect(frame).toMatchObject({ data: "AAAA", width: 1280, height: 720, controlling: false });
    expect(page.screenshot).not.toHaveBeenCalled();
    releaseClick!();
    await click;
    // No repaint: the read returns the caller's cursor so it knows the Host streams.
    expect(
      await browser.dispatch("browser.frame", { after: frame.frameSequence, waitMs: 0 }, "viewer"),
    ).toMatchObject({ frameSequence: frame.frameSequence, open: true });
    await expect(browser.dispatch("browser.frame", { after: -1 }, "viewer")).rejects.toThrow(
      "Invalid browser frame cursor",
    );
    // The plain read keeps its screenshot path.
    expect(await browser.dispatch("browser.frame", {}, "viewer")).toMatchObject({
      data: Buffer.from("still").toString("base64"),
    });
  } finally {
    await browser.close();
  }
  expect(session.detach).toHaveBeenCalled();
});

it("reports who holds the browser without exposing owner fingerprints or other lease ids", async () => {
  let now = 1000;
  const browser = new SharedBrowser(undefined, () => now);
  expect((await browser.dispatch("browser.status", {}, "desktop")).heldBy).toBeUndefined();
  const agent = await browser.dispatchForSession(
    "browser.claim",
    { projectId: "project", sessionId: "session-1" },
    "agent",
  );
  const observed = await browser.dispatch("browser.status", {}, "phone");
  expect(observed.heldBy).toEqual({ kind: "session", sessionId: "session-1" });
  expect(observed.leaseId).toBeUndefined();
  expect(JSON.stringify(observed)).not.toContain(String(agent.leaseId));
  const owner = await browser.dispatch("browser.claim", {}, "desktop", { takeover: true });
  expect(owner.heldBy).toEqual({ kind: "controller" });
  now = owner.leaseExpiresAt!;
  expect((await browser.dispatch("browser.status", {}, "phone")).heldBy).toBeUndefined();
});

function pooledChromium() {
  const processes: { disconnect: () => void; close: ReturnType<typeof vi.fn> }[] = [];
  const pages: Record<string, (() => void)[]>[] = [];
  const loader = (async () => ({
    chromium: {
      launch: async () => {
        const disconnected: (() => void)[] = [];
        const close = vi.fn(async () => {});
        processes.push({ disconnect: () => disconnected.forEach((fn) => fn()), close });
        return {
          on: (_event: "disconnected", listener: () => void) => disconnected.push(listener),
          newContext: async () => ({
            close: async () => {},
            newPage: async () => {
              const handlers: Record<string, (() => void)[]> = {};
              pages.push(handlers);
              return {
                goto: async () => {},
                url: () => "https://example.com",
                screenshot: async () => Buffer.from("frame"),
                mouse: { click: async () => {}, wheel: async () => {} },
                keyboard: { type: async () => {}, press: async () => {} },
                on: (event: string, listener: () => void) =>
                  (handlers[event] ??= []).push(listener),
                off: () => {},
              };
            },
          }),
          close,
        };
      },
    },
  })) as unknown as BrowserLoader;
  return { loader, processes, pages };
}

async function openSession(registry: SessionBrowserRegistry, sessionId: string) {
  const scope = { projectId: "p", sessionId };
  const claim = await registry.dispatch("browser.claim", scope, "owner");
  const params = { ...scope, leaseId: claim.leaseId };
  await registry.dispatch("browser.open", { ...params, url: "https://example.com" }, "owner");
  return params;
}

it("observes only the session page without allocating slots or keeping it alive", async () => {
  vi.useFakeTimers();
  const { loader } = pooledChromium();
  const registry = new SessionBrowserRegistry(loader);
  try {
    for (let i = 0; i < 20; i++) expect(registry.sessionActivity("p", String(i)).open).toBe(false);
    await openSession(registry, "s");
    expect(registry.sessionActivity("other", "s").open).toBe(false);
    expect(registry.sessionActivity("p", "s")).not.toHaveProperty("leaseId");
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    expect(registry.sessionActivity("p", "s")).toMatchObject({ open: true, heldBy: undefined });
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(registry.sessionActivity("p", "s").open).toBe(false);
  } finally {
    await registry.close();
    vi.useRealTimers();
  }
});

it("launches a fresh pooled Chromium after the shared process disconnects or a page crashes", async () => {
  const { loader, processes, pages } = pooledChromium();
  // The crash listener is attached with the runtime-log capture, as in the Host composition.
  const registry = new SessionBrowserRegistry(loader, Date.now, {
    runtimeLogs: new RuntimeLogsService(),
  });
  try {
    const a = await openSession(registry, "a");
    expect(processes).toHaveLength(1);
    processes[0].disconnect();
    await openSession(registry, "b");
    expect(processes).toHaveLength(2);
    // The crashed page is dropped so the owning session opens a new one instead of a dead page.
    pages[0].crash.forEach((fn) => fn());
    await vi.waitFor(async () =>
      expect(await registry.dispatch("browser.status", a, "owner")).toMatchObject({ open: false }),
    );
  } finally {
    await registry.close();
  }
});

it("closes the pooled Chromium after bounded idle without closing it under a live context", async () => {
  vi.useFakeTimers();
  try {
    const { loader, processes } = pooledChromium();
    const registry = new SessionBrowserRegistry(loader);
    const a = await openSession(registry, "a");
    const b = await openSession(registry, "b");
    await registry.dispatch("browser.close", a, "owner");
    // Past the 2 minute pool idle, yet inside the 5 minute idle close of session b itself.
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    expect(processes[0].close).not.toHaveBeenCalled();
    // The 30 second control lease lapsed meanwhile, so session b claims again to close.
    const reclaim = await registry.dispatch(
      "browser.claim",
      { projectId: "p", sessionId: "b" },
      "owner",
    );
    await registry.dispatch("browser.close", { ...b, leaseId: reclaim.leaseId }, "owner");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(processes[0].close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(processes[0].close).toHaveBeenCalledTimes(1);
    await openSession(registry, "c");
    expect(processes).toHaveLength(2);
    await registry.close();
  } finally {
    vi.useRealTimers();
  }
});

it("passes an optional validated JPEG quality to one-shot browser frames", async () => {
  const page = {
    goto: vi.fn(),
    url: () => "http://localhost:3000/",
    screenshot: vi.fn(async () => Buffer.from("frame")),
  };
  const loader = (async () => ({
    chromium: {
      launch: async () => ({
        newContext: async () => ({ newPage: async () => page }),
        close: vi.fn(),
      }),
    },
  })) as unknown as BrowserLoader;
  const browser = new SharedBrowser(loader);
  const claim = await browser.dispatch("browser.claim", {}, "agent");
  const params = { leaseId: claim.leaseId };
  await browser.dispatch("browser.open", { ...params, url: page.url() }, "agent");
  const qualities = async () => page.screenshot.mock.calls.map((call: any[]) => call[0].quality);

  await browser.dispatch("browser.frame", params, "agent");
  await browser.dispatch("browser.frame", { ...params, quality: 30 }, "agent");
  expect(await qualities()).toEqual([65, 30]);
  for (const quality of [10, 50.5])
    await expect(
      browser.dispatch("browser.frame", { ...params, quality }, "agent"),
    ).rejects.toThrow("Invalid browser frame quality");
  expect(page.screenshot).toHaveBeenCalledTimes(2);
});

type Handler = (value: any) => void;
const scope = { projectId: "p", sessionId: "s" };
const START = "http://localhost:3000/";

/** A page that records its listeners so tests can raise page dialogs. */
function interactivePage(extra: Record<string, unknown> = {}) {
  const handlers: Record<string, Handler[]> = {};
  const page: any = {
    goto: vi.fn(async () => {}),
    url: () => START,
    title: vi.fn(async () => "Page title"),
    screenshot: vi.fn(async () => Buffer.from("frame")),
    emulateMedia: vi.fn(async () => {}),
    evaluate: vi.fn(async () => false),
    mouse: { click: vi.fn(async () => {}), wheel: vi.fn(), move: vi.fn() },
    keyboard: { type: vi.fn(), press: vi.fn() },
    on: (event: string, listener: Handler) => {
      (handlers[event] ??= []).push(listener);
    },
    off: vi.fn(),
    ...extra,
  };
  const newPage = vi.fn(async () => page);
  const close = vi.fn(async () => {});
  const loader = (async () => ({
    chromium: {
      launch: async () => ({ newContext: async () => ({ newPage }), close }),
    },
  })) as unknown as BrowserLoader;
  const raise = (type: string, message = "Are you sure?", defaultValue = "") => {
    const dialog = {
      type: () => type,
      message: () => message,
      defaultValue: () => defaultValue,
      accept: vi.fn(async () => {}),
      dismiss: vi.fn(async () => {}),
    };
    for (const listener of handlers.dialog ?? []) listener(dialog);
    return dialog;
  };
  return { page, newPage, close, loader, raise };
}
async function agentSession(browser: SharedBrowser) {
  const claim = await browser.dispatchForSession("browser.claim", scope, "agent");
  const params = { ...scope, leaseId: claim.leaseId };
  await browser.dispatchForSession("browser.open", { ...params, url: START }, "agent");
  return params;
}
const agentCall = (browser: SharedBrowser, method: string, params: Record<string, unknown>) =>
  browser.dispatchForSession(method, params, "agent") as Promise<Record<string, any>>;

it("holds a page dialog for an agent lease, refuses page work and answers it", async () => {
  const f = interactivePage();
  const browser = new SharedBrowser(f.loader);
  try {
    const params = await agentSession(browser);
    await agentCall(browser, "browser.frame", params);
    const dialog = f.raise("prompt", "Name?", "anon");
    const { dialog: shown } = await agentCall(browser, "browser.status", scope);
    expect(shown).toMatchObject({ type: "prompt", message: "Name?", defaultValue: "anon" });
    expect(dialog.accept).not.toHaveBeenCalled();
    expect(dialog.dismiss).not.toHaveBeenCalled();
    for (const [method, extra] of [
      ["browser.read", {}],
      ["browser.input", { kind: "click", x: 1, y: 1 }],
      ["browser.resize", { width: 390, height: 844 }],
      ["browser.open", { url: START }],
      ["browser.appearance", { colorScheme: "dark" }],
      ["browser.wait", { text: "x" }],
    ] as const)
      await expect(agentCall(browser, method, { ...params, ...extra })).rejects.toThrow(
        "BROWSER_DIALOG_PENDING",
      );
    expect(f.page.mouse.click).not.toHaveBeenCalled();
    expect(f.page.emulateMedia).not.toHaveBeenCalled();
    // The last picture is still returned, with the dialog, and the blocked page is not asked to paint.
    const frame = await agentCall(browser, "browser.frame", params);
    expect(frame).toMatchObject({ data: Buffer.from("frame").toString("base64"), dialog: shown });
    expect(f.page.screenshot).toHaveBeenCalledTimes(1);

    const answer = (extra: Record<string, unknown>, caller = "agent") =>
      browser.dispatchForSession(
        "browser.dialog",
        { ...params, dialogId: shown.id, accept: true, ...extra },
        caller,
      );
    await expect(answer({ dialogId: "other" })).rejects.toThrow("BROWSER_DIALOG_GONE");
    await expect(answer({ accept: "yes" })).rejects.toThrow("accept must be true or false");
    await expect(answer({ promptText: "x".repeat(4097) })).rejects.toThrow("4096");
    await expect(answer({}, "someone-else")).rejects.toThrow("Claim browser control");
    await expect(answer({ leaseId: "stale" })).rejects.toThrow("Claim browser control");
    expect(dialog.accept).not.toHaveBeenCalled();
    expect(await answer({ promptText: "Bob" })).toMatchObject({ dialog: null });
    expect(dialog.accept).toHaveBeenCalledWith("Bob");
    await expect(answer({})).rejects.toThrow("BROWSER_DIALOG_GONE");
    f.page.evaluate = vi.fn(async () => ({ title: "T", text: "", elements: [] }));
    await expect(agentCall(browser, "browser.read", params)).resolves.toBeDefined();

    // Dismissing answers false and sends no text.
    const next = f.raise("confirm");
    const { dialog: second } = await agentCall(browser, "browser.status", scope);
    await answer({ dialogId: second.id, accept: false, promptText: "ignored" });
    expect(next.dismiss).toHaveBeenCalledOnce();
    expect(next.accept).not.toHaveBeenCalled();
  } finally {
    await browser.close();
  }
});

it("bounds the dialog message and replaces an older dialog with a newer one", async () => {
  const f = interactivePage();
  const browser = new SharedBrowser(f.loader);
  try {
    await agentSession(browser);
    const first = f.raise("alert", "a".repeat(5000));
    const { dialog } = await agentCall(browser, "browser.status", scope);
    expect(dialog.message.length).toBeLessThanOrEqual(2000);
    const second = f.raise("confirm", "again");
    expect(first.dismiss).toHaveBeenCalledOnce();
    expect((await agentCall(browser, "browser.status", scope)).dialog).toMatchObject({
      type: "confirm",
      message: "again",
    });
    expect(second.dismiss).not.toHaveBeenCalled();
  } finally {
    await browser.close();
  }
});

it("dismisses dialogs at once unless the lease holder is an agent or asked for dialogs", async () => {
  const f = interactivePage();
  const browser = new SharedBrowser(f.loader);
  try {
    const claim = await browser.dispatch("browser.claim", {}, "panel");
    const params = { leaseId: claim.leaseId };
    await browser.dispatch("browser.open", { ...params, url: START }, "panel");
    const ignored = f.raise("alert");
    expect(ignored.dismiss).toHaveBeenCalledOnce();
    expect((await browser.dispatch("browser.status", {}, "panel")).dialog).toBeNull();

    await browser.dispatch("browser.claim", { dialogs: true }, "panel");
    const held = f.raise("confirm");
    expect(held.dismiss).not.toHaveBeenCalled();
    expect((await browser.dispatch("browser.status", {}, "panel")).dialog).toMatchObject({
      type: "confirm",
    });
    // A page that is leaving is always allowed to leave.
    const leaving = f.raise("beforeunload");
    expect(leaving.accept).toHaveBeenCalledOnce();
    expect(leaving.dismiss).not.toHaveBeenCalled();
    expect(held.dismiss).not.toHaveBeenCalled();
    // Releasing control dismisses what is still open.
    await browser.dispatch("browser.release", params, "panel");
    expect(held.dismiss).toHaveBeenCalledOnce();
    expect((await browser.dispatch("browser.status", {}, "panel")).dialog).toBeNull();
  } finally {
    await browser.close();
  }
});

it("dismisses a held dialog when another client takes over without dialogs or the page closes", async () => {
  const f = interactivePage();
  const browser = new SharedBrowser(f.loader);
  try {
    const claim = await browser.dispatch("browser.claim", { dialogs: true }, "panel");
    await browser.dispatch("browser.open", { leaseId: claim.leaseId, url: START }, "panel");
    const held = f.raise("confirm");
    await browser.dispatch("browser.claim", {}, "other", { takeover: true });
    expect(held.dismiss).toHaveBeenCalledOnce();

    const again = await browser.dispatch("browser.claim", { dialogs: true }, "other");
    const closing = f.raise("alert");
    expect((await browser.dispatch("browser.status", {}, "other")).dialog).not.toBeNull();
    await browser.dispatch("browser.close", { leaseId: again.leaseId }, "other");
    expect(closing.dismiss).toHaveBeenCalledOnce();
  } finally {
    await browser.close();
  }
});

it("dismisses an unanswered dialog after 120 seconds", async () => {
  vi.useFakeTimers();
  const f = interactivePage();
  const browser = new SharedBrowser(f.loader);
  try {
    await agentSession(browser);
    const dialog = f.raise("confirm");
    await vi.advanceTimersByTimeAsync(119_999);
    expect(dialog.dismiss).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(dialog.dismiss).toHaveBeenCalledOnce();
    expect((await agentCall(browser, "browser.status", scope)).dialog).toBeNull();
  } finally {
    await browser.close();
    vi.useRealTimers();
  }
});

it("dismisses a held dialog when the lease expires without a release", async () => {
  vi.useFakeTimers();
  const f = interactivePage();
  const browser = new SharedBrowser(f.loader);
  try {
    await agentSession(browser);
    const dialog = f.raise("confirm");
    await vi.advanceTimersByTimeAsync(30_001);
    expect(dialog.dismiss).not.toHaveBeenCalled();
    expect((await agentCall(browser, "browser.status", scope)).dialog).toBeNull();
    expect(dialog.dismiss).toHaveBeenCalledOnce();
  } finally {
    await browser.close();
    vi.useRealTimers();
  }
});

it("returns the status with the dialog when an action opens one instead of hanging", async () => {
  const f = interactivePage();
  f.page.mouse.click = vi.fn(() => new Promise<void>(() => {}));
  const browser = new SharedBrowser(f.loader);
  try {
    const params = await agentSession(browser);
    const pending = agentCall(browser, "browser.input", { ...params, kind: "click", x: 5, y: 5 });
    await vi.waitFor(() => expect(f.page.mouse.click).toHaveBeenCalled());
    f.raise("alert", "Saved!");
    await expect(pending).resolves.toMatchObject({ dialog: { type: "alert", message: "Saved!" } });
    // The gate is free again, so the dialog can be answered and input continues.
    const { dialog } = await agentCall(browser, "browser.status", scope);
    await agentCall(browser, "browser.dialog", { ...params, dialogId: dialog.id, accept: true });
    f.page.mouse.click = vi.fn(async () => {});
    await expect(
      agentCall(browser, "browser.input", { ...params, kind: "click", x: 5, y: 5 }),
    ).resolves.toMatchObject({ dialog: null });
  } finally {
    await browser.close();
  }
});

it("returns the dialog from a navigation that its dialog blocks", async () => {
  const f = interactivePage();
  const browser = new SharedBrowser(f.loader);
  try {
    const params = await agentSession(browser);
    f.page.goto = vi.fn(() => new Promise<void>(() => {}));
    const pending = agentCall(browser, "browser.open", { ...params, url: START });
    await vi.waitFor(() => expect(f.page.goto).toHaveBeenCalled());
    f.raise("alert", "On load");
    await expect(pending).resolves.toMatchObject({ dialog: { message: "On load" } });
  } finally {
    await browser.close();
  }
});

it("does not hang a matched wait when a dialog blocks reading the title", async () => {
  const f = interactivePage({ evaluate: vi.fn(async () => true) });
  f.page.title = vi.fn(() => new Promise<string>(() => {}));
  const browser = new SharedBrowser(f.loader);
  try {
    await agentSession(browser);
    const pending = agentCall(browser, "browser.wait", {
      ...scope,
      text: "Saved",
      timeoutMs: 5000,
    });
    await vi.waitFor(() => expect(f.page.title).toHaveBeenCalled());
    f.raise("alert", "blocks the title");
    await expect(pending).resolves.toMatchObject({
      matched: false,
      dialog: { message: "blocks the title" },
    });
  } finally {
    await browser.close();
  }
});

it("waits outside the operation gate, without a lease, until every condition holds", async () => {
  let found = false;
  const f = interactivePage({ evaluate: vi.fn(async () => found) });
  const browser = new SharedBrowser(f.loader);
  try {
    const params = await agentSession(browser);
    const pending = agentCall(browser, "browser.wait", {
      ...scope,
      text: "Saved",
      urlIncludes: "localhost",
      timeoutMs: 5000,
    });
    await vi.waitFor(() => expect(f.page.evaluate).toHaveBeenCalled());
    // A busy gate would answer BROWSER_BUSY to both of these.
    await expect(agentCall(browser, "browser.status", scope)).resolves.toBeDefined();
    await expect(
      agentCall(browser, "browser.input", { ...params, kind: "click", x: 1, y: 1 }),
    ).resolves.toBeDefined();
    found = true;
    await expect(pending).resolves.toMatchObject({
      matched: true,
      url: START,
      title: "Page title",
    });
    // Only the owning conversation can wait on its page.
    await expect(
      agentCall(browser, "browser.wait", { ...scope, sessionId: "x", text: "a" }),
    ).rejects.toThrow("Open a browser for this session");
  } finally {
    await browser.close();
  }
});

it("fails a wait naming only the conditions that are unmet", async () => {
  const f = interactivePage({ evaluate: vi.fn(async () => true) });
  const browser = new SharedBrowser(f.loader);
  try {
    await agentSession(browser);
    const failure = agentCall(browser, "browser.wait", {
      ...scope,
      text: "present",
      urlIncludes: "/done",
      timeoutMs: 30,
    });
    await expect(failure).rejects.toThrow(
      'BROWSER_WAIT_TIMEOUT: Not met after 30ms: urlIncludes "/done"',
    );
    await expect(failure).rejects.not.toThrow("text");
    await expect(
      agentCall(browser, "browser.wait", { ...scope, text: "present", timeoutMs: 30 }),
    ).resolves.toMatchObject({ matched: true });
  } finally {
    await browser.close();
  }
});

it("validates wait conditions and the timeout", async () => {
  const f = interactivePage();
  const browser = new SharedBrowser(f.loader);
  try {
    await agentSession(browser);
    const wait = (extra: Record<string, unknown>) =>
      agentCall(browser, "browser.wait", { ...scope, ...extra });
    await expect(wait({})).rejects.toThrow("at least one of text, ref or urlIncludes");
    for (const timeoutMs of [0, 30_001, 1.5, "5"])
      await expect(wait({ text: "a", timeoutMs })).rejects.toThrow("timeoutMs");
    await expect(wait({ text: "" })).rejects.toThrow("text must be");
    await expect(wait({ text: "x".repeat(501) })).rejects.toThrow("text must be");
    await expect(wait({ ref: "button" })).rejects.toThrow("ref must be");
    await expect(wait({ urlIncludes: "" })).rejects.toThrow("urlIncludes must be");
  } finally {
    await browser.close();
  }
});

it("stops waiting with the dialog when the page opens one, and when the browser closes", async () => {
  const f = interactivePage();
  const browser = new SharedBrowser(f.loader);
  try {
    const params = await agentSession(browser);
    const interrupted = agentCall(browser, "browser.wait", {
      ...scope,
      text: "never",
      timeoutMs: 5000,
    });
    await vi.waitFor(() => expect(f.page.evaluate).toHaveBeenCalled());
    f.raise("confirm", "Leave?");
    await expect(interrupted).resolves.toMatchObject({
      matched: false,
      dialog: { message: "Leave?" },
    });
    const { dialog } = await agentCall(browser, "browser.status", scope);
    await agentCall(browser, "browser.dialog", { ...params, dialogId: dialog.id, accept: false });

    const closed = agentCall(browser, "browser.wait", { ...scope, text: "never", timeoutMs: 5000 });
    const outcome = expect(closed).rejects.toThrow("closed while waiting");
    await agentCall(browser, "browser.close", params);
    await outcome;
  } finally {
    await browser.close();
  }
});

it("sets the page color scheme under the lease and reports it in the status", async () => {
  const f = interactivePage();
  const browser = new SharedBrowser(f.loader);
  try {
    const params = await agentSession(browser);
    expect((await agentCall(browser, "browser.status", scope)).colorScheme).toBe("system");
    expect(
      await agentCall(browser, "browser.appearance", { ...params, colorScheme: "dark" }),
    ).toMatchObject({
      colorScheme: "dark",
    });
    expect(f.page.emulateMedia).toHaveBeenLastCalledWith({ colorScheme: "dark" });
    await agentCall(browser, "browser.appearance", { ...params, colorScheme: "light" });
    expect(f.page.emulateMedia).toHaveBeenLastCalledWith({ colorScheme: "light" });
    // It stays across navigation and is cleared with null.
    await agentCall(browser, "browser.open", { ...params, url: START });
    expect((await agentCall(browser, "browser.status", scope)).colorScheme).toBe("light");
    await agentCall(browser, "browser.appearance", { ...params, colorScheme: "system" });
    expect(f.page.emulateMedia).toHaveBeenLastCalledWith({ colorScheme: null });
    for (const colorScheme of ["auto", "", undefined, 1])
      await expect(
        agentCall(browser, "browser.appearance", { ...params, colorScheme }),
      ).rejects.toThrow("light, dark or system");
    await expect(
      agentCall(browser, "browser.appearance", {
        ...params,
        leaseId: "stale",
        colorScheme: "dark",
      }),
    ).rejects.toThrow("Claim browser control");
    expect(f.page.emulateMedia).toHaveBeenCalledTimes(3);
    await agentCall(browser, "browser.appearance", { ...params, colorScheme: "dark" });
    await agentCall(browser, "browser.close", params);
    expect((await agentCall(browser, "browser.status", scope)).colorScheme).toBe("system");
  } finally {
    await browser.close();
  }
});

function scriptProfiles(enabled: boolean, profile?: { id: string; storage: object }) {
  return {
    resolve: vi.fn(async () => profile),
    agentScriptsEnabled: vi.fn(async () => enabled),
    liveFrameRate: vi.fn(async () => undefined),
    agentProfiles: vi.fn(async () =>
      profile ? [{ id: profile.id, name: "Imported", agents: true }] : [],
    ),
  } as unknown as BrowserProfiles;
}
const scripted = (f: ReturnType<typeof interactivePage>, profiles: BrowserProfiles) =>
  new SharedBrowser(f.loader, Date.now, { profiles });

it("refuses page scripts while the owner switch is off", async () => {
  const f = interactivePage({ evaluate: vi.fn(async () => ({ text: "1", truncated: false })) });
  const profiles = scriptProfiles(false);
  const browser = scripted(f, profiles);
  try {
    const params = await agentSession(browser);
    await expect(
      agentCall(browser, "browser.evaluate", { ...params, expression: "1" }),
    ).rejects.toThrow(
      "BROWSER_SCRIPTS_OFF: The owner turned off agent page scripts in Settings > Conversation tools > Browser.",
    );
    expect(f.page.evaluate).not.toHaveBeenCalled();
    // Without a stored switch at all the answer is the same.
    const bare = new SharedBrowser(f.loader);
    const bareParams = await agentSession(bare);
    await expect(
      agentCall(bare, "browser.evaluate", { ...bareParams, expression: "1" }),
    ).rejects.toThrow("BROWSER_SCRIPTS_OFF");
    await bare.close();
  } finally {
    await browser.close();
  }
});

it("refuses page scripts outside the isolated profile whatever the address", async () => {
  const f = interactivePage({ evaluate: vi.fn(async () => ({ text: "1", truncated: false })) });
  const browser = scripted(
    f,
    scriptProfiles(true, { id: "imported", storage: { cookies: [], origins: [] } }),
  );
  try {
    const params = await agentSession(browser);
    expect(await agentCall(browser, "browser.status", scope)).toMatchObject({
      profileId: "imported",
    });
    await expect(
      agentCall(browser, "browser.evaluate", { ...params, expression: "1" }),
    ).rejects.toThrow("BROWSER_SCRIPTS_PROFILE");
    expect(f.page.evaluate).not.toHaveBeenCalled();
  } finally {
    await browser.close();
  }
});

it("runs a page script in the isolated profile and bounds the result", async () => {
  const outcomes: unknown[] = [
    { text: '{"a":1}', truncated: false },
    { text: "x".repeat(10), truncated: true },
    { text: "é".repeat(60_000), truncated: false },
    "unreadable",
  ];
  const f = interactivePage({ evaluate: vi.fn(async () => outcomes.shift()) });
  const browser = scripted(f, scriptProfiles(true));
  try {
    const params = await agentSession(browser);
    const run = (extra: Record<string, unknown> = {}) =>
      agentCall(browser, "browser.evaluate", { ...params, expression: "({a:1})", ...extra });
    expect(await run()).toMatchObject({ result: '{"a":1}', open: true });
    // Source text goes through the protocol (not an in-page eval), so a page CSP cannot block it.
    const source = f.page.evaluate.mock.lastCall[0] as string;
    expect(f.page.evaluate.mock.lastCall).toHaveLength(1);
    expect(source).toContain("({a:1})");
    expect(source).toContain("await (");
    expect(source).toContain("slice(0, 65536)");
    expect(source).not.toContain("eval(");
    expect(await run({ awaitPromise: false })).toMatchObject({
      result: "x".repeat(10),
      truncated: true,
    });
    expect(f.page.evaluate.mock.lastCall[0]).not.toContain("await (");
    const big = await run();
    expect(Buffer.byteLength(big.result)).toBeLessThanOrEqual(65_536);
    expect(big.truncated).toBe(true);
    await expect(run()).rejects.toThrow("unreadable script result");
  } finally {
    await browser.close();
  }
});

it("validates page script parameters before running anything", async () => {
  const f = interactivePage();
  const browser = scripted(f, scriptProfiles(true));
  try {
    const params = await agentSession(browser);
    const run = (extra: Record<string, unknown>) =>
      agentCall(browser, "browser.evaluate", { ...params, ...extra });
    for (const expression of [undefined, "", "   ", "a".repeat(16_001), "1\0", 5])
      await expect(run({ expression })).rejects.toThrow("expression must be");
    await expect(run({ expression: "1", awaitPromise: "yes" })).rejects.toThrow("awaitPromise");
    await expect(run({ expression: "1", leaseId: "stale" })).rejects.toThrow(
      "Claim browser control",
    );
    expect(f.page.evaluate).not.toHaveBeenCalled();
  } finally {
    await browser.close();
  }
});

it("keeps page scripts and uploads out of owner clients and Rooms", async () => {
  const f = interactivePage({ evaluate: vi.fn(async () => ({ text: "1", truncated: false })) });
  const profiles = scriptProfiles(true);
  const browser = scripted(f, profiles);
  const registry = new SessionBrowserRegistry(
    (async () => ({
      chromium: {
        launch: async () => ({
          newContext: async () => ({ newPage: async () => f.page }),
          close: vi.fn(),
        }),
      },
    })) as unknown as BrowserLoader,
    Date.now,
    { profiles },
  );
  try {
    const claim = await browser.dispatch("browser.claim", {}, "owner");
    await browser.dispatch("browser.open", { leaseId: claim.leaseId, url: START }, "owner");
    const owner = (method: string, extra: Record<string, unknown>) =>
      browser.dispatch(method, { leaseId: claim.leaseId, ...extra }, "owner");
    await expect(owner("browser.evaluate", { expression: "1" })).rejects.toThrow(
      "BROWSER_AGENT_ONLY",
    );
    await expect(
      owner("browser.input", { kind: "upload", ref: "e1", paths: ["/x"] }),
    ).rejects.toThrow("BROWSER_AGENT_ONLY");
    // The upload root is the Host's to set; an owner request cannot supply one.
    await expect(
      owner("browser.input", { kind: "click", x: 1, y: 1, uploadRoot: "/" }),
    ).rejects.toThrow("BROWSER_AGENT_ONLY");
    expect(f.page.evaluate).not.toHaveBeenCalled();
    expect(f.page.mouse.click).not.toHaveBeenCalled();

    const room = {
      threadId: "t",
      environmentId: "e",
      projectId: "p",
      roomProjectCwd: "/project",
      leaseId: "l",
    };
    for (const [method, extra] of [
      ["browser.evaluate", { expression: "1" }],
      ["browser.input", { kind: "upload", ref: "e1", paths: ["/x"] }],
      ["browser.input", { kind: "click", x: 1, y: 1, uploadRoot: "/" }],
    ] as const)
      await expect(
        registry.dispatchForRoom(method, { ...room, ...extra }, "assistant"),
      ).rejects.toThrow("unavailable in a Room");
    expect(f.page.evaluate).not.toHaveBeenCalled();
  } finally {
    await browser.close();
    await registry.close();
  }
});

it("answers a script that opens a dialog with the dialog, and refuses scripts while one is open", async () => {
  const f = interactivePage({ evaluate: vi.fn(() => new Promise(() => {})) });
  const browser = scripted(f, scriptProfiles(true));
  try {
    const params = await agentSession(browser);
    const pending = agentCall(browser, "browser.evaluate", { ...params, expression: "alert(1)" });
    await vi.waitFor(() => expect(f.page.evaluate).toHaveBeenCalled());
    f.raise("alert", "from the script");
    const result = await pending;
    expect(result).toMatchObject({ dialog: { message: "from the script" } });
    expect(result).not.toHaveProperty("result");
    await expect(
      agentCall(browser, "browser.evaluate", { ...params, expression: "1" }),
    ).rejects.toThrow("BROWSER_DIALOG_PENDING");
  } finally {
    await browser.close();
  }
});

it("disposes and recreates the page when a script runs past 15 seconds", async () => {
  vi.useFakeTimers();
  const f = interactivePage({ evaluate: vi.fn(() => new Promise(() => {})) });
  const browser = scripted(f, scriptProfiles(true));
  try {
    const params = await agentSession(browser);
    const pending = agentCall(browser, "browser.evaluate", { ...params, expression: "for(;;);" });
    const outcome = expect(pending).rejects.toThrow(
      "BROWSER_SCRIPT_TIMEOUT: The script ran longer than 15 s. The page was disposed and a blank page was recreated",
    );
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(f.newPage).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await outcome;
    expect(f.newPage).toHaveBeenCalledTimes(2);
    expect((await agentCall(browser, "browser.status", scope)).open).toBe(true);
  } finally {
    await browser.close();
    vi.useRealTimers();
  }
});

it("still recreates the page when a script opened a dialog and keeps running past 15 seconds", async () => {
  vi.useFakeTimers();
  const f = interactivePage({ evaluate: vi.fn(() => new Promise(() => {})) });
  const browser = scripted(f, scriptProfiles(true));
  try {
    const params = await agentSession(browser);
    const pending = agentCall(browser, "browser.evaluate", {
      ...params,
      expression: "alert(1); for(;;);",
    });
    await vi.advanceTimersByTimeAsync(0);
    f.raise("alert", "then loops");
    await expect(pending).resolves.toMatchObject({ dialog: { message: "then loops" } });
    expect(f.newPage).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(f.newPage).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.newPage).toHaveBeenCalledTimes(2);
  } finally {
    await browser.close();
    vi.useRealTimers();
  }
});

it("keeps the operation gate busy while an ordinary page script is pending", async () => {
  vi.useFakeTimers();
  let finish!: (value: unknown) => void;
  const f = interactivePage({
    evaluate: vi.fn(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    ),
  });
  const browser = scripted(f, scriptProfiles(true));
  try {
    const params = await agentSession(browser);
    const pending = agentCall(browser, "browser.evaluate", { ...params, expression: "1 + 1" });
    await vi.advanceTimersByTimeAsync(0);
    await expect(agentCall(browser, "browser.status", scope)).rejects.toMatchObject({
      code: "BROWSER_BUSY",
    });
    finish({ text: "2", truncated: false });
    await expect(pending).resolves.toMatchObject({ result: "2" });
    expect((await agentCall(browser, "browser.status", scope)).open).toBe(true);
  } finally {
    await browser.close();
    vi.useRealTimers();
  }
});

it("serializes detached runaway recovery behind an active same-page operation and skips stale generations", async () => {
  vi.useFakeTimers();
  let releaseClick!: () => void;
  const f = interactivePage({
    evaluate: vi.fn(() => new Promise(() => {})),
  });
  f.page.mouse.click = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        releaseClick = resolve;
      }),
  );
  const browser = scripted(f, scriptProfiles(true));
  try {
    const params = await agentSession(browser);
    const pendingEval = agentCall(browser, "browser.evaluate", {
      ...params,
      expression: "alert(1); for(;;);",
    });
    await vi.advanceTimersByTimeAsync(0);
    f.raise("alert", "then loops");
    const { dialog } = await pendingEval;
    await agentCall(browser, "browser.dialog", { ...params, dialogId: dialog.id, accept: true });

    const pendingClick = agentCall(browser, "browser.input", {
      ...params,
      kind: "click",
      x: 10,
      y: 10,
    });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(f.close).not.toHaveBeenCalled();
    expect(f.newPage).toHaveBeenCalledTimes(1);

    releaseClick();
    await pendingClick;
    await vi.waitFor(() => expect(f.newPage).toHaveBeenCalledTimes(2));
    expect(f.close).toHaveBeenCalledTimes(1);

    // If the page generation already changed before release, detached recovery does nothing.
    const nextEval = agentCall(browser, "browser.evaluate", {
      ...params,
      expression: "alert(2); for(;;);",
    });
    await vi.advanceTimersByTimeAsync(0);
    f.raise("alert", "then closed");
    const { dialog: secondDialog } = await nextEval;
    await agentCall(browser, "browser.dialog", {
      ...params,
      dialogId: secondDialog.id,
      accept: true,
    });
    await agentCall(browser, "browser.close", params);
    expect(f.close).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(f.close).toHaveBeenCalledTimes(2);
    expect(f.newPage).toHaveBeenCalledTimes(2);
  } finally {
    await browser.close();
    vi.useRealTimers();
  }
});

it("preempts a stuck operation when detached runaway recovery cannot drain and isolates its late settlement", async () => {
  vi.useFakeTimers();
  let releaseClick!: () => void;
  let releaseResize!: () => void;
  const f = interactivePage({
    evaluate: vi.fn(() => new Promise(() => {})),
  });
  f.page.mouse.click = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        releaseClick = resolve;
      }),
  );
  f.page.setViewportSize = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        releaseResize = resolve;
      }),
  );
  const browser = scripted(f, scriptProfiles(true));
  try {
    const params = await agentSession(browser);
    const firstEval = agentCall(browser, "browser.evaluate", {
      ...params,
      expression: "alert(1); for(;;);",
    });
    await vi.advanceTimersByTimeAsync(0);
    f.raise("alert", "loops after dialog");
    const { dialog: firstDialog } = await firstEval;
    await agentCall(browser, "browser.dialog", {
      ...params,
      dialogId: firstDialog.id,
      accept: true,
    });

    const stuckClick = agentCall(browser, "browser.input", {
      ...params,
      kind: "click",
      x: 10,
      y: 10,
      requestId: "stuck-click-1",
    });
    const stuckClickOutcome = expect(stuckClick).rejects.toThrow("BROWSER_SCRIPT_TIMEOUT:");
    await vi.advanceTimersByTimeAsync(15_000);
    await vi.advanceTimersByTimeAsync(2_000);
    await stuckClickOutcome;
    expect(f.close).toHaveBeenCalledTimes(1);
    expect(f.newPage).toHaveBeenCalledTimes(2);
    const afterClickRecovery = await agentCall(browser, "browser.status", scope);
    expect(afterClickRecovery.open).toBe(true);

    // Late settlement of the stuck click must not record a receipt or wedge the new page.
    releaseClick();
    await Promise.resolve();
    await Promise.resolve();
    f.page.mouse.click = vi.fn(async () => {});
    const retryClick = await agentCall(browser, "browser.input", {
      ...params,
      kind: "click",
      x: 10,
      y: 10,
      requestId: "stuck-click-1",
    });
    expect(f.page.mouse.click).toHaveBeenCalledTimes(1);
    expect(retryClick.documentId).toBe(afterClickRecovery.documentId);

    // Repeat with a stuck setViewportSize whose late settlement must not overwrite the new page's viewport or documentId.
    const secondEval = agentCall(browser, "browser.evaluate", {
      ...params,
      expression: "alert(2); for(;;);",
    });
    await vi.advanceTimersByTimeAsync(0);
    f.raise("alert", "loops before resize");
    const { dialog: secondDialog } = await secondEval;
    await agentCall(browser, "browser.dialog", {
      ...params,
      dialogId: secondDialog.id,
      accept: true,
    });

    const stuckResize = agentCall(browser, "browser.resize", {
      ...params,
      width: 390,
      height: 844,
    });
    const stuckResizeOutcome = expect(stuckResize).rejects.toThrow("BROWSER_SCRIPT_TIMEOUT:");
    await vi.advanceTimersByTimeAsync(15_000);
    await vi.advanceTimersByTimeAsync(2_000);
    await stuckResizeOutcome;
    expect(f.close).toHaveBeenCalledTimes(2);
    expect(f.newPage).toHaveBeenCalledTimes(3);
    const afterResizeRecovery = await agentCall(browser, "browser.status", scope);
    expect(afterResizeRecovery.open).toBe(true);
    expect(afterResizeRecovery.viewport).toEqual({ width: 1280, height: 720 });

    releaseResize();
    await Promise.resolve();
    await Promise.resolve();
    const afterLateResize = await agentCall(browser, "browser.status", scope);
    expect(afterLateResize.viewport).toEqual({ width: 1280, height: 720 });
    expect(afterLateResize.documentId).toBe(afterResizeRecovery.documentId);
  } finally {
    await browser.close();
    vi.useRealTimers();
  }
});

it("reports a dialog raised during a read or a resize instead of holding the gate", async () => {
  const f = interactivePage();
  const browser = new SharedBrowser(f.loader);
  try {
    const params = await agentSession(browser);
    f.page.setViewportSize = vi.fn(() => new Promise<void>(() => {}));
    const resizing = agentCall(browser, "browser.resize", { ...params, width: 390, height: 844 });
    await vi.waitFor(() => expect(f.page.setViewportSize).toHaveBeenCalled());
    f.raise("alert", "while resizing");
    await expect(resizing).resolves.toMatchObject({ dialog: { message: "while resizing" } });
    const { dialog } = await agentCall(browser, "browser.status", scope);
    await agentCall(browser, "browser.dialog", { ...params, dialogId: dialog.id, accept: true });

    f.page.evaluate = vi.fn(() => new Promise(() => {}));
    const reading = agentCall(browser, "browser.read", params);
    await vi.waitFor(() => expect(f.page.evaluate).toHaveBeenCalled());
    f.raise("alert", "while reading");
    await expect(reading).resolves.toMatchObject({ dialog: { message: "while reading" } });
    // The gate is free: status answers rather than BROWSER_BUSY.
    await expect(agentCall(browser, "browser.status", scope)).resolves.toMatchObject({
      dialog: { message: "while reading" },
    });
  } finally {
    await browser.close();
  }
});

it("dismisses a held dialog when the holder's access is revoked", async () => {
  const f = interactivePage();
  const browser = new SharedBrowser(f.loader);
  try {
    await agentSession(browser);
    const held = f.raise("confirm");
    browser.revoke("someone-else");
    expect(held.dismiss).not.toHaveBeenCalled();
    browser.revoke("agent");
    await vi.waitFor(() => expect(held.dismiss).toHaveBeenCalledOnce());
    expect((await agentCall(browser, "browser.status", scope)).dialog).toBeNull();
  } finally {
    await browser.close();
  }
});

it("enables browser downloads by default, captures page downloads, and respects the owner toggle", async () => {
  const { EventEmitter } = await import("node:events");
  const { mkdtemp, readFile, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { BrowserProfiles } = await import("./browser-profiles");

  const dir = await mkdtemp(join(tmpdir(), "bycoda-shared-browser-downloads-"));
  const downloadsDir = join(dir, "downloads");
  const profiles = new BrowserProfiles(dir);
  const emitter = new EventEmitter();
  const newContext = vi.fn(async () => ({
    newPage: async () => ({
      goto: async () => {},
      url: () => "https://flow.google.com/",
      screenshot: async () => Buffer.from("frame"),
      mouse: { click: vi.fn(), wheel: vi.fn() },
      keyboard: { type: vi.fn(), press: vi.fn() },
      on: (event: string, listener: (value: any) => void) => {
        emitter.on(event, listener);
      },
      off: (event: string, listener: (value: any) => void) => {
        emitter.off(event, listener);
      },
    }),
  }));
  const loader: BrowserLoader = async () => ({
    chromium: { launch: async () => ({ newContext, close: vi.fn(async () => {}) }) },
  });
  const browser = new SharedBrowser(loader, Date.now, { profiles, downloadsDir });
  try {
    const claim = await browser.dispatch("browser.claim", {}, "owner");
    await browser.dispatch(
      "browser.open",
      { leaseId: claim.leaseId, url: "https://flow.google.com/" },
      "owner",
    );
    expect(newContext).toHaveBeenLastCalledWith(expect.objectContaining({ acceptDownloads: true }));

    const downloadHandle = {
      suggestedFilename: () => "veo-clip.mp4",
      url: () => "https://flow.google.com/downloads/veo-clip.mp4",
      saveAs: vi.fn(async (targetPath: string) => {
        await writeFile(targetPath, "mp4-bytes", "utf8");
      }),
      cancel: vi.fn(async () => {}),
    };
    emitter.emit("download", downloadHandle);
    await vi.waitFor(() => expect(browser.recentDownloads()).toHaveLength(1));
    const [captured] = browser.listDownloads();
    expect(captured).toMatchObject({
      filename: "veo-clip.mp4",
      status: "completed",
      sizeBytes: 9,
    });
    expect(await readFile(captured!.path, "utf8")).toBe("mp4-bytes");
    expect(await browser.dispatch("browser.status", {}, "owner")).toMatchObject({
      downloads: [expect.objectContaining({ filename: "veo-clip.mp4", status: "completed" })],
    });

    // Disabling browser downloads blocks subsequent downloads on the open page and new contexts.
    await profiles.update("setBrowserDownloads", false);
    const blockedHandle = {
      suggestedFilename: () => "blocked-clip.mp4",
      url: () => "https://flow.google.com/downloads/blocked-clip.mp4",
      saveAs: vi.fn(async () => {}),
      cancel: vi.fn(async () => {}),
    };
    emitter.emit("download", blockedHandle);
    await vi.waitFor(() => expect(browser.recentDownloads()).toHaveLength(2));
    expect(blockedHandle.cancel).toHaveBeenCalledOnce();
    expect(blockedHandle.saveAs).not.toHaveBeenCalled();
    expect(browser.recentDownloads(1)[0]).toMatchObject({
      filename: "blocked-clip.mp4",
      status: "blocked",
    });

    await browser.close();
    expect(emitter.eventNames()).toEqual([]);

    const reopenedClaim = await browser.dispatch("browser.claim", {}, "owner");
    await browser.dispatch(
      "browser.open",
      { leaseId: reopenedClaim.leaseId, url: "https://flow.google.com/" },
      "owner",
    );
    expect(newContext).toHaveBeenLastCalledWith(
      expect.objectContaining({ acceptDownloads: false }),
    );
  } finally {
    await browser.close();
    await rm(dir, { recursive: true, force: true });
  }
});
