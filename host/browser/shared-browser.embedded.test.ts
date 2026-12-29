import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { BrowserProfiles } from "./browser-profiles";
import { EmbeddedLink, type EmbeddedHello } from "./embedded/embedded-link";
import { SessionBrowserRegistry } from "./shared-browser";
import { RuntimeLogsService } from "../execution/runtime-logs";

const scope = { projectId: "p", sessionId: "s" };
const info = {
  title: "",
  targetId: "T",
  browserContextId: "C",
  product: "Edg/159",
  userAgent: "agent",
  viewport: { width: 900, height: 600 },
  shown: false,
};
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** A page as Playwright shows it; `events` stands for what the real one emits. */
function fakePage(start = "about:blank") {
  const events = new EventEmitter();
  let url = start;
  return Object.assign(events, {
    goto: vi.fn(async (next: string) => {
      url = next;
    }),
    url: () => url,
    title: async () => "",
    setViewportSize: vi.fn(async () => {}),
    screenshot: vi.fn(async () => Buffer.from("frame")),
    evaluate: vi.fn(async () => undefined),
    mouse: { click: vi.fn(), wheel: vi.fn(), move: vi.fn() },
    keyboard: { type: vi.fn(), press: vi.fn() },
  });
}

/** The desktop's side of the connection, with the replies the native page gives. */
function desktop(hello: Partial<EmbeddedHello> = {}) {
  const sent: any[] = [];
  const directory = mkdtempSync(join(tmpdir(), "embedded-test-"));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  const complete = { id: "native", address: "https://panel.example/", ...hello };
  const link: EmbeddedLink = new EmbeddedLink(
    complete,
    {
      send: (raw) => {
        const message = JSON.parse(raw);
        sent.push(message);
        if (message.type === "open")
          say({ type: "opened", ...info, url: message.url ?? message.address ?? link.page.url });
        if (message.type === "cdp")
          say({ type: "result", id: message.id, result: { sessionId: "S", identifier: "1" } });
      },
      close: () => {},
    },
    directory,
  );
  const say = (message: object) => link.receive(JSON.stringify(message));
  const of = (type: string) => sent.filter((message) => message.type === type);
  return { link, hello: complete, sent, say, of, directory };
}

function setup(options: { storage?: object } = {}) {
  let now = 1_000_000;
  const hostPages: ReturnType<typeof fakePage>[] = [];
  const nativePages: ReturnType<typeof fakePage>[] = [];
  const launch = vi.fn(async () => ({
    newContext: async () => ({
      newPage: async () => {
        const page = Object.assign(fakePage(), {
          context: () => ({ storageState: async () => options.storage }),
        });
        hostPages.push(page);
        return page;
      },
      close: vi.fn(),
    }),
    close: vi.fn(),
  }));
  const connectOverCDP = vi.fn(async (transport: any) => {
    transport.send({ id: 1, method: "Target.setAutoAttach" });
    await vi.waitFor(() => expect(transport.pageSessionId).toBe("S"));
    const page = fakePage("https://native.example/");
    nativePages.push(page);
    const close = async () => {
      await new Promise((resolve) => setImmediate(resolve));
      transport.close();
    };
    return { contexts: () => [{ pages: () => [page] }], close };
  });
  const data = mkdtempSync(join(tmpdir(), "embedded-test-"));
  const profiles = new BrowserProfiles(data);
  const registry = new SessionBrowserRegistry(
    async () => ({ chromium: { launch, connectOverCDP } }) as any,
    () => now,
    { profiles, downloadsDir: join(data, "downloads"), runtimeLogs: new RuntimeLogsService() },
  );
  cleanups.push(async () => {
    await registry.close();
    rmSync(data, { recursive: true, force: true });
  });
  return {
    launch,
    profiles,
    connectOverCDP,
    hostPages,
    nativePages,
    advance: (ms: number) => (now += ms),
    agent: (method: string, params: object = {}) =>
      registry.dispatchForSession(method, { ...scope, ...params }, "agent") as Promise<any>,
    person: (method: string, params: object = {}, more?: { takeover: boolean }) =>
      registry.dispatch(method, { ...scope, ...params }, "person", more) as Promise<any>,
    attach: (side: ReturnType<typeof desktop>) =>
      registry.attachEmbedded(scope, "person", side.link, side.hello),
  };
}

it("lets an agent use the page the person sees, and locks the person out only meanwhile", async () => {
  const host = setup();
  const native = desktop();
  await host.attach(native);
  expect(native.of("open")).toMatchObject([
    { profile: { kind: "private" }, url: "https://panel.example/", persistentIds: [] },
  ]);
  expect(await host.person("browser.status")).toMatchObject({
    open: true,
    surface: "embedded",
    embeddedId: "native",
    url: "https://panel.example/",
    viewport: info.viewport,
  });
  // Looking at a page that nobody drives starts no DevTools connection.
  expect(host.connectOverCDP).not.toHaveBeenCalled();

  const { leaseId } = await host.agent("browser.claim");
  expect(native.of("lock")).toMatchObject([{ locked: true }]);
  await host.agent("browser.open", { leaseId, url: "https://next.example/" });
  expect(host.nativePages[0]!.goto).toHaveBeenCalledWith(
    "https://next.example/",
    expect.anything(),
  );
  expect(host.launch).not.toHaveBeenCalled();

  const taken = await host.person("browser.claim", {}, { takeover: true });
  expect(native.of("lock").at(-1)).toMatchObject({ locked: false });
  await host.person("browser.release", { leaseId: taken.leaseId });
  await expect(
    host.agent("browser.input", { leaseId, kind: "click", x: 1, y: 1 }),
  ).rejects.toMatchObject({ code: "BROWSER_CONTROL_REQUIRED" });
});

it("moves an agent's Host page with its sign-ins into the panel", async () => {
  const cookie = { name: "sid", value: "1", domain: "a.example", path: "/", expires: -1 };
  const host = setup({ storage: { cookies: [cookie], origins: [] } });
  const { leaseId } = await host.agent("browser.claim");
  const opened = await host.agent("browser.open", { leaseId, url: "https://a.example/work" });
  expect(opened).toMatchObject({ surface: "stream" });
  expect(opened.embeddedId).toBeUndefined();

  const native = desktop();
  await host.attach(native);
  // Blank first: the sign-ins must exist before the first request.
  expect(native.of("open")[0]).toMatchObject({ address: "https://a.example/work" });
  expect(native.of("open")[0].url).toBeUndefined();
  const order = native.sent.map(({ type, method }) => method ?? type);
  expect(order.indexOf("Network.setCookies")).toBeGreaterThan(order.indexOf("open"));
  expect(order.indexOf("navigate")).toBeGreaterThan(order.indexOf("Network.setCookies"));
  expect(native.of("navigate")).toEqual([{ type: "navigate", url: "https://a.example/work" }]);
  const { cookies } = native.of("cdp").find(({ method }) => method === "Network.setCookies").params;
  expect(cookies).toEqual([{ name: "sid", value: "1", domain: "a.example", path: "/" }]);
  // The agent still holds its lease.
  expect(native.of("lock").at(-1)).toMatchObject({ locked: true });
  expect(await host.agent("browser.status")).toMatchObject({ surface: "embedded" });
});

it("keeps a defined page for the agent after the panel's page is gone", async () => {
  const host = setup();
  const native = desktop();
  await host.attach(native);
  native.say({ type: "location", url: "https://panel.example/deep" });
  const before = (await host.agent("browser.status")).documentId;
  native.link.end();
  expect(await host.person("browser.status")).toMatchObject({ open: false });
  // Looking at the closed panel opens nothing.
  await expect(host.person("browser.frame")).rejects.toMatchObject({ code: "BROWSER_NO_PAGE" });
  expect(host.launch).not.toHaveBeenCalled();

  await host.agent("browser.frame");
  expect(host.hostPages[0]!.goto).toHaveBeenCalledWith(
    "https://panel.example/deep",
    expect.anything(),
  );
  const after = await host.agent("browser.status");
  expect(after).toMatchObject({ open: true, surface: "stream" });
  expect(after.documentId).not.toBe(before);
});

it("still knows the agent's page when its connection and the native page end together", async () => {
  const host = setup();
  const native = desktop();
  await host.attach(native);
  await host.agent("browser.frame");
  host.nativePages[0]!.emit("close");
  native.link.end();
  await host.agent("browser.frame");
  expect(host.hostPages[0]!.goto).toHaveBeenCalledWith("https://panel.example/", expect.anything());
  await new Promise((resolve) => setTimeout(resolve, 5));
  await host.agent("browser.frame");
});

it("does not give a waiting agent the error of a connection to a page that is gone", async () => {
  const host = setup();
  const native = desktop();
  await host.attach(native);
  const connecting = host.agent("browser.frame");
  const waiting = host.agent("browser.read").catch((error: Error) => error.message);
  await vi.waitFor(() => expect(host.connectOverCDP).toHaveBeenCalledOnce());
  native.link.end();
  await connecting.catch(() => undefined);
  expect(await waiting).not.toMatch(/changed while connecting|closed/);
  expect(host.launch).toHaveBeenCalled();
});

it("ends the page for everyone when the agent closes it", async () => {
  const host = setup();
  const native = desktop();
  await host.attach(native);
  const { leaseId } = await host.agent("browser.claim");
  await host.agent("browser.close", { leaseId });
  expect(native.of("close")).toEqual([{ type: "close", reason: "agent" }]);
  await expect(host.agent("browser.frame")).rejects.toMatchObject({ code: "BROWSER_NO_PAGE" });
  expect(host.launch).not.toHaveBeenCalled();
});

it("gives the page to the newest window and keeps one that outlived its connection", async () => {
  const host = setup();
  const first = desktop();
  await host.attach(first);
  const second = desktop({ id: "second" });
  await host.attach(second);
  expect(first.of("close")).toEqual([{ type: "close", reason: "replaced" }]);
  expect(await host.person("browser.status")).toMatchObject({ embeddedId: "second" });

  second.link.end();
  const again = desktop({
    id: "second",
    page: { ...info, url: "https://panel.example/kept", shown: true },
  });
  await host.attach(again);
  expect(again.of("open")).toEqual([]);
  expect(await host.person("browser.status")).toMatchObject({
    embeddedId: "second",
    url: "https://panel.example/kept",
  });
});

it("returns the person's input when the agent's lease runs out", async () => {
  vi.useFakeTimers();
  try {
    const host = setup();
    const native = desktop();
    await host.attach(native);
    await host.agent("browser.claim");
    expect(native.of("lock").at(-1)).toMatchObject({ locked: true });
    host.advance(30_010);
    await vi.advanceTimersByTimeAsync(30_020);
    expect(native.of("lock").at(-1)).toMatchObject({ locked: false });
  } finally {
    vi.useRealTimers();
  }
});

it("follows the panel's size until an agent sets one, and returns to it", async () => {
  const host = setup();
  const native = desktop();
  await host.attach(native);
  native.say({ type: "viewport", width: 500, height: 400 });
  expect((await host.person("browser.status")).viewport).toEqual({ width: 500, height: 400 });
  const { leaseId } = await host.agent("browser.claim");
  const resized = await host.agent("browser.resize", { leaseId, width: 390, height: 844 });
  expect(resized).toMatchObject({ viewportEmulated: true, viewport: { width: 390, height: 844 } });
  native.say({ type: "viewport", width: 520, height: 420 });
  expect((await host.agent("browser.status")).viewport).toEqual({ width: 390, height: 844 });
  const fitted = await host.agent("browser.resize", { leaseId, fit: true });
  expect(fitted.viewport).toEqual({ width: 520, height: 420 });
  expect(fitted.viewportEmulated).toBeUndefined();
});

it("saves a file of the native page under the Host's rules and refuses a blocked type", async () => {
  const host = setup();
  const native = desktop();
  await host.attach(native);
  const [good, bad] = ["1".repeat(8), "2".repeat(8)].map(
    (id) => `${id}-0000-4000-8000-000000000000`,
  );
  writeFileSync(join(native.directory, good!), "report");
  native.say({ type: "download", guid: good, url: "https://a.example/r", filename: "report.txt" });
  native.say({ type: "downloadEnded", guid: good, completed: true });
  native.say({ type: "download", guid: bad, url: "https://a.example/x", filename: "run.exe" });
  // A name that is not a plain id could leave the folder.
  native.say({ type: "download", guid: "../../escape", url: "x", filename: "a.txt" });
  await vi.waitFor(async () => {
    const { downloads } = await host.agent("browser.status");
    expect(downloads).toHaveLength(2);
    expect(downloads).toContainEqual(
      expect.objectContaining({ filename: "report.txt", status: "completed", sizeBytes: 6 }),
    );
    expect(downloads).toContainEqual(expect.objectContaining({ status: "blocked" }));
  });
  expect(native.of("cancelDownload")).toEqual([{ type: "cancelDownload", guid: bad }]);
});

it("leaves a dialog to the person who sees it, and dismisses it when nobody can", async () => {
  const host = setup();
  const native = desktop();
  await host.attach(native);
  native.say({ type: "shown", shown: true });
  await host.agent("browser.frame");
  const dialog = () => ({
    type: () => "confirm",
    message: () => "Sure?",
    defaultValue: () => "",
    accept: vi.fn(async () => {}),
    dismiss: vi.fn(async () => {}),
  });
  const seen = dialog();
  host.nativePages[0]!.emit("dialog", seen);
  expect((await host.agent("browser.status")).dialog).toMatchObject({ message: "Sure?" });
  native.say({ type: "event", method: "Page.javascriptDialogClosed", params: {}, sessionId: "S" });
  native.say({ type: "shown", shown: false });
  expect(seen.dismiss).not.toHaveBeenCalled();

  native.say({ type: "shown", shown: true });
  const left = dialog();
  host.nativePages[0]!.emit("dialog", left);
  native.say({ type: "shown", shown: false });
  await vi.waitFor(() => expect(left.dismiss).toHaveBeenCalledOnce());
});

it("does not lose the page when the desktop cannot show it", async () => {
  const host = setup();
  const { leaseId } = await host.agent("browser.claim");
  await host.agent("browser.open", { leaseId, url: "https://a.example/work" });
  const native = desktop();
  const open = native.link.open.bind(native.link);
  native.link.open = async (options) => {
    await open(options);
    throw new Error("The embedded page did not start.");
  };
  await expect(host.attach(native)).rejects.toThrow("did not start");
  await host.agent("browser.frame");
  expect(host.hostPages).toHaveLength(2);
  expect(host.hostPages[1]!.goto).toHaveBeenCalledWith("https://a.example/work", expect.anything());
});
