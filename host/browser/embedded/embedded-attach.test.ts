import { createServer } from "node:http";
import { existsSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { attachEmbeddedBrowser, type EmbeddedScope } from "./embedded-attach";
import type { EmbeddedHello, EmbeddedLink } from "./embedded-link";

const PROTOCOL = "bycoda.embedded-browser.v1";
const token = "a".repeat(43);
const hello = { type: "hello", id: "native-1", address: "https://example.com/" };
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

async function host(options: { authorized?: () => Promise<boolean> } = {}) {
  const server = createServer();
  const attached: { scope: EmbeddedScope; link: EmbeddedLink; hello: EmbeddedHello }[] = [];
  const authorized = vi.fn(options.authorized ?? (async () => true));
  const close = attachEmbeddedBrowser({
    server,
    environmentId: "env",
    mobileIngressSecret: "ingress-secret",
    authorized,
    attach: async (scope, _token, link, received) => {
      attached.push({ scope, link, hello: received });
    },
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => {
    close();
    server.close();
  });
  const { port } = server.address() as AddressInfo;
  const connect = ({
    query = "projectId=p&sessionId=s",
    protocol = PROTOCOL,
    headers = {},
  }: { query?: string; protocol?: string; headers?: Record<string, string> } = {}) =>
    new WebSocket(`ws://127.0.0.1:${port}/ws-embedded-browser?${query}`, protocol, {
      headers: { authorization: `Bearer ${token}`, "x-bycoda-environment": "env", ...headers },
    });
  return { attached, authorized, connect };
}

const outcome = (socket: WebSocket) =>
  new Promise<number | "open">((resolve) => {
    socket.on("error", () => {});
    socket.once("open", () => resolve("open"));
    socket.once("unexpected-response", (_request, response) => resolve(response.statusCode ?? 0));
  });
const closed = (socket: WebSocket) => new Promise((resolve) => socket.once("close", resolve));

it("admits only a direct, scoped connection of the authorized desktop", async () => {
  const { attached, authorized, connect } = await host();
  const refused: [Parameters<typeof connect>[0], number][] = [
    [{ headers: { authorization: "Bearer short" } }, 401],
    [{ headers: { origin: "http://localhost:3000" } }, 400],
    [{ headers: { "x-bycoda-environment": "other" } }, 400],
    [{ headers: { "x-bycoda-mobile-ingress": "ingress-secret" } }, 400],
    [{ protocol: "bycoda.browser-frames.v1" }, 400],
    [{ query: "" }, 400],
    [{ query: "projectId=p" }, 400],
    [{ query: "projectId=p&sessionId=s&ownerPresentationScope=v" }, 400],
    [{ query: "projectId=p&sessionId=s&sessionId=t" }, 400],
    [{ query: "projectId=p&sessionId=s&extra=1" }, 400],
  ];
  for (const [options, status] of refused)
    expect(await outcome(connect(options)), JSON.stringify(options)).toBe(status);
  expect(authorized).not.toHaveBeenCalled();
  expect(attached).toEqual([]);

  authorized.mockResolvedValueOnce(false);
  expect(await outcome(connect())).toBe(401);

  const socket = connect();
  expect(await outcome(socket)).toBe("open");
  socket.send(JSON.stringify(hello));
  await vi.waitFor(() => expect(attached).toHaveLength(1));
  expect(attached[0]!.scope).toEqual({ projectId: "p", sessionId: "s" });
  expect(attached[0]!.hello).toEqual({ id: "native-1", address: "https://example.com/" });
  socket.terminate();
});

it("ends a page whose credential lost its authority", async () => {
  let allowed = true;
  const { attached, connect } = await host({ authorized: async () => allowed });
  const socket = connect({ query: "ownerPresentationScope=view" });
  await outcome(socket);
  socket.send(JSON.stringify(hello));
  await vi.waitFor(() => expect(attached).toHaveLength(1));
  const ended = vi.fn();
  attached[0]!.link.listeners.ended = ended;
  allowed = false;
  await closed(socket);
  await vi.waitFor(() => expect(ended).toHaveBeenCalledOnce());
  expect(attached[0]!.link.closed).toBe(true);
});

it("drops a connection that does not introduce a page", async () => {
  const { attached, connect } = await host();
  for (const first of ["not json", JSON.stringify({ type: "opened" }), Buffer.from([1])]) {
    const socket = connect();
    await outcome(socket);
    socket.send(first);
    await closed(socket);
  }
  expect(attached).toEqual([]);
});

it("tells a page that outlived a connection where files go, and removes the folder after it", async () => {
  const { attached, connect } = await host();
  const socket = connect();
  const messages: any[] = [];
  socket.on("message", (data) => messages.push(JSON.parse(String(data))));
  await outcome(socket);
  const page = {
    url: "https://example.com/",
    title: "",
    targetId: "T",
    userAgent: "agent",
    viewport: { width: 10, height: 10 },
    shown: true,
  };
  socket.send(JSON.stringify({ ...hello, page }));
  await vi.waitFor(() => expect(messages).toHaveLength(1));
  const { type, downloads } = messages[0];
  expect(type).toBe("downloads");
  expect(existsSync(downloads)).toBe(true);
  expect(attached[0]!.link.page.shown).toBe(true);
  socket.terminate();
  await vi.waitFor(() => expect(existsSync(downloads)).toBe(false));
});
