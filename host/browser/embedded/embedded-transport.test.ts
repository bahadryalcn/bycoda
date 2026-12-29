import { expect, it, vi } from "vitest";
import { EmbeddedLink, embeddedHello } from "./embedded-link";
import { EmbeddedTransport } from "./embedded-transport";

const page = {
  url: "https://example.com/",
  title: "Example",
  targetId: "TARGET",
  browserContextId: "CONTEXT",
  product: "Edg/159.0.1.2",
  userAgent: "Mozilla/5.0 Edg/159",
  viewport: { width: 900, height: 600 },
  shown: true,
};

/** A desktop that answers DevTools commands the way WebView2 does for one page. */
function desktop(answer?: (message: any) => unknown) {
  const sent: any[] = [];
  let sessions = 0;
  const link: EmbeddedLink = new EmbeddedLink(
    { id: "id", address: page.url, page: { ...page } },
    {
      send: (raw) => {
        const message = JSON.parse(raw);
        sent.push(message);
        if (message.type !== "cdp") return;
        const result =
          answer?.(message) ??
          (message.method === "Target.attachToTarget" ? { sessionId: `S${++sessions}` } : {});
        link.receive(JSON.stringify({ type: "result", id: message.id, result }));
      },
      close: () => {},
    },
    "unused",
  );
  const transport = new EmbeddedTransport(link);
  const received: any[] = [];
  transport.onmessage = (message) => received.push(message);
  link.listeners.event = (event) => transport.event(event);
  const event = (method: string, params: unknown, sessionId?: string) =>
    link.receive(JSON.stringify({ type: "event", method, params, sessionId }));
  return { link, transport, sent, received, event };
}

it("presents the native page as a browser with one page on its own session", async () => {
  const { transport, received, sent } = desktop();
  transport.send({ id: 1, method: "Browser.getVersion" });
  // Playwright registers the reply after send returned; an answer inside send would be lost.
  expect(received).toEqual([]);
  transport.send({ id: 2, method: "Target.setAutoAttach", params: { autoAttach: true } });
  await vi.waitFor(() => expect(received).toHaveLength(3));
  expect(received[0]).toMatchObject({ id: 1, result: { product: "Edg/159.0.1.2" } });
  expect(received[1]).toMatchObject({
    method: "Target.attachedToTarget",
    params: { sessionId: "S1", targetInfo: { targetId: "TARGET", type: "page" } },
  });
  expect(received[2]).toEqual({ id: 2, result: {} });
  expect(transport.pageSessionId).toBe("S1");
  transport.send({ id: 3, sessionId: "S1", method: "Page.enable" });
  await vi.waitFor(() => expect(received.at(-1)).toEqual({ id: 3, sessionId: "S1", result: {} }));
  expect(sent.at(-1)).toMatchObject({ type: "cdp", method: "Page.enable", sessionId: "S1" });
});

it("never reaches another conversation's page or the native browser itself", async () => {
  const { transport, received, sent } = desktop();
  transport.send({ id: 1, method: "Target.attachToTarget", params: { targetId: "OTHER" } });
  transport.send({ id: 2, method: "Target.createTarget", params: { url: "about:blank" } });
  transport.send({ id: 3, method: "Browser.setDownloadBehavior", params: { behavior: "allow" } });
  transport.send({ id: 4, method: "Storage.getCookies" });
  await vi.waitFor(() => expect(received).toHaveLength(4));
  for (const message of received) expect(message.error).toBeDefined();
  expect(sent.filter(({ type }) => type === "cdp")).toEqual([]);
});

it("passes on only events of its own sessions, including frames attached under them", async () => {
  const { transport, received, event } = desktop();
  transport.send({ id: 1, method: "Target.setAutoAttach" });
  await vi.waitFor(() => expect(received).toHaveLength(2));
  received.length = 0;
  event("Page.frameNavigated", { of: "another connection" }, "S9");
  event("Page.frameNavigated", { of: "no session" });
  event("Target.attachedToTarget", { sessionId: "FRAME" }, "S1");
  event("Runtime.enable", {}, "FRAME");
  event("Target.detachedFromTarget", { sessionId: "FRAME" }, "S1");
  event("Runtime.enable", {}, "FRAME");
  await vi.waitFor(() => expect(received).toHaveLength(3));
  expect(received.map((message) => message.sessionId)).toEqual(["S1", "FRAME", "S1"]);
});

it("lets Playwright react to a message before it hands over the next one", async () => {
  const { transport, event } = desktop();
  transport.send({ id: 1, method: "Target.setAutoAttach" });
  await vi.waitFor(() => expect(transport.pageSessionId).toBe("S1"));
  const order: string[] = [];
  transport.onmessage = ({ method }: any) => {
    order.push(method);
    void Promise.resolve().then(() => order.push(`after ${method}`));
  };
  event("Page.frameNavigated", {}, "S1");
  event("Runtime.executionContextCreated", {}, "S1");
  await vi.waitFor(() => expect(order).toHaveLength(4));
  expect(order).toEqual([
    "Page.frameNavigated",
    "after Page.frameNavigated",
    "Runtime.executionContextCreated",
    "after Runtime.executionContextCreated",
  ]);
});

it("detaches its sessions on close and answers nothing afterwards", async () => {
  const { transport, received, sent } = desktop();
  const closed = vi.fn();
  transport.onclose = closed;
  transport.send({ id: 1, method: "Target.setAutoAttach" });
  await vi.waitFor(() => expect(received).toHaveLength(2));
  transport.send({ id: 2, method: "Browser.close" });
  await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce());
  expect(sent.at(-1)).toMatchObject({
    method: "Target.detachFromTarget",
    params: { sessionId: "S1" },
  });
  const count = received.length;
  transport.send({ id: 3, sessionId: "S1", method: "Page.enable" });
  await Promise.resolve();
  expect(received).toHaveLength(count);
});

it("keeps the Host running when Playwright refuses a message", async () => {
  const { transport, received } = desktop();
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  transport.onmessage = async () => {
    throw new Error("Assertion error");
  };
  transport.send({ id: 1, method: "Browser.getVersion" });
  await vi.waitFor(() => expect(logged).toHaveBeenCalledOnce());
  expect(received).toEqual([]);
  logged.mockRestore();
});

it("fails waiting commands as soon as the desktop is gone", async () => {
  const link = new EmbeddedLink(
    { id: "id", address: page.url, page },
    { send: () => {}, close: () => {} },
    "unused",
  );
  const ended = vi.fn();
  link.listeners.ended = ended;
  const call = link.call("Page.enable");
  const opening = link.open({ profile: { kind: "private" }, persistentIds: [] });
  link.end();
  await expect(call).rejects.toThrow("closed");
  await expect(opening).rejects.toThrow("closed");
  expect(ended).toHaveBeenCalledOnce();
});

it("accepts only a complete hello", () => {
  const hello = { type: "hello", id: "id", address: "https://example.com" };
  expect(embeddedHello(JSON.stringify(hello))).toEqual({
    id: "id",
    address: "https://example.com",
  });
  expect(embeddedHello(JSON.stringify({ ...hello, page }))?.page).toMatchObject({
    targetId: "TARGET",
  });
  for (const broken of [
    "no json",
    "null",
    JSON.stringify({ ...hello, type: "event" }),
    JSON.stringify({ ...hello, address: 5 }),
    JSON.stringify({ ...hello, page: { url: "https://example.com" } }),
  ])
    expect(embeddedHello(broken)).toBeUndefined();
});
