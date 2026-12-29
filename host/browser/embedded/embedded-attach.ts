import { mkdtemp, rm } from "node:fs/promises";
import type { IncomingMessage, Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import { DEVICE_PROOF_REFUSAL_HEADERS, type DeviceProofGate } from "../../security/device-proof";
import { requestIngress } from "../../security/ingress";
import { hostHeaderAllowed, rejectUpgrade } from "../../transport/ws/server-helpers";
import { embeddedHello, EmbeddedLink, type EmbeddedHello } from "./embedded-link";

const PATH = "/ws-embedded-browser";
const PROTOCOL = "bycoda.embedded-browser.v1";
/** One DevTools reply, such as a full-size screenshot, is a single message. */
const MAX_MESSAGE_BYTES = 64 * 1024 * 1024;
const MAX_CONNECTIONS = 16;
const HELLO_MS = 3000;
const AUTHORITY_MS = 1000;

export type EmbeddedScope = {
  projectId?: string;
  sessionId?: string;
  ownerPresentationScope?: string;
};

function scopeOf(url: string): EmbeddedScope | undefined {
  if (url.length > 2048) return undefined;
  const scope: Record<string, string> = {};
  for (const [key, value] of new URL(url, "http://browser.invalid").searchParams) {
    if (
      !["projectId", "sessionId", "ownerPresentationScope"].includes(key) ||
      key in scope ||
      !value ||
      value.length > 512
    )
      return undefined;
    scope[key] = value;
  }
  // One page belongs to exactly one conversation or one owner view; there is no unscoped page.
  const conversation = !!scope.projectId && !!scope.sessionId && !scope.ownerPresentationScope;
  const owner = !!scope.ownerPresentationScope && !scope.projectId && !scope.sessionId;
  return conversation || owner ? scope : undefined;
}

export function isEmbeddedBrowserUpgrade(url: string | undefined) {
  return url === PATH || url?.startsWith(`${PATH}?`) === true;
}

/**
 * Accepts this computer's desktop app, which offers one native page for one scope.
 * It grants the Host control of that page, so nothing but the local desktop may connect.
 */
export function attachEmbeddedBrowser(options: {
  server: Server;
  environmentId: string;
  mobileIngressSecret?: string;
  proof?: DeviceProofGate;
  /** True only for the credential of this computer's desktop app, and for a scope it may use. */
  authorized(token: string, scope: EmbeddedScope): Promise<boolean>;
  attach(
    scope: EmbeddedScope,
    token: string,
    link: EmbeddedLink,
    hello: EmbeddedHello,
  ): Promise<void>;
}) {
  const server = new WebSocketServer({
    noServer: true,
    perMessageDeflate: false,
    maxPayload: MAX_MESSAGE_BYTES,
  });
  const pending = new Set<Duplex>();
  let closing = false;

  function serve(socket: WebSocket, token: string, scope: EmbeddedScope) {
    let link: EmbeddedLink | undefined;
    let started = false;
    let checking = false;
    const helloTimer = setTimeout(() => socket.terminate(), HELLO_MS);
    const authority = setInterval(() => {
      if (checking) return;
      checking = true;
      options
        .authorized(token, scope)
        .catch(() => false)
        .then((allowed) => {
          checking = false;
          if (!allowed) socket.terminate();
        })
        .catch(() => undefined);
    }, AUTHORITY_MS);
    authority.unref();
    socket.on("close", () => {
      clearTimeout(helloTimer);
      clearInterval(authority);
      link?.end();
    });
    const start = async (hello: EmbeddedHello) => {
      const downloads = await mkdtemp(join(tmpdir(), "bycoda-embedded-"));
      const discard = () => {
        rm(downloads, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(
          () => undefined,
        );
      };
      if (socket.readyState !== WebSocket.OPEN) return discard();
      socket.once("close", discard);
      link = new EmbeddedLink(
        hello,
        {
          send: (message) =>
            socket.send(message, (error) => {
              if (error) socket.terminate();
            }),
          close: () => socket.close(),
        },
        downloads,
      );
      await options.attach(scope, token, link, hello);
    };
    socket.on("message", (data, binary) => {
      if (binary) return socket.terminate();
      const raw = (data as Buffer).toString("utf8");
      if (started) return link?.receive(raw);
      started = true;
      clearTimeout(helloTimer);
      const hello = embeddedHello(raw);
      if (!hello) return socket.terminate();
      start(hello).catch((error: unknown) => {
        // A page the person closed meanwhile is no failure.
        if (!link?.closed) console.error("Could not attach an embedded browser page:", error);
        link?.close("refused");
        socket.terminate();
      });
    });
  }

  function upgrade(request: IncomingMessage, socket: Duplex, head: Buffer) {
    if (!isEmbeddedBrowserUpgrade(request.url)) return;
    const token = request.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
    if (!token) return rejectUpgrade(socket, 401);
    const scope = scopeOf(request.url!);
    if (
      closing ||
      !scope ||
      request.method !== "GET" ||
      request.headers.origin !== undefined ||
      // Every forwarder reaches this listener from loopback, so the ingress decides, not the address.
      requestIngress(request, options.mobileIngressSecret) !== "direct" ||
      request.headers["sec-websocket-protocol"] !== PROTOCOL ||
      request.headers["x-bycoda-environment"] !== options.environmentId ||
      !hostHeaderAllowed(request, options.server)
    )
      return rejectUpgrade(socket, 400);
    if (pending.size + server.clients.size >= MAX_CONNECTIONS) return rejectUpgrade(socket, 429);
    pending.add(socket);
    const timer = setTimeout(() => socket.destroy(), HELLO_MS);
    timer.unref();
    socket.on("error", () => socket.destroy());
    socket.once("close", () => {
      clearTimeout(timer);
      pending.delete(socket);
    });
    void (async () => {
      if (!(await options.authorized(token, scope))) return rejectUpgrade(socket, 401);
      const proof = await options.proof?.(request, token);
      if (proof && !proof.ok) return rejectUpgrade(socket, 401, DEVICE_PROOF_REFUSAL_HEADERS);
      if (closing || socket.destroyed) return socket.destroy();
      server.handleUpgrade(request, socket, head, (client) => {
        clearTimeout(timer);
        pending.delete(socket);
        client.on("error", () => client.terminate());
        serve(client, token, scope);
      });
    })().catch(() => rejectUpgrade(socket, 400));
  }

  options.server.on("upgrade", upgrade);
  return () => {
    closing = true;
    options.server.off("upgrade", upgrade);
    for (const socket of pending) socket.destroy();
    for (const client of server.clients) client.terminate();
    server.close();
  };
}
