import { randomUUID } from "node:crypto";
import type { EmbeddedEvent, EmbeddedLink } from "./embedded-link";

type Message = {
  id?: number;
  method?: string;
  params?: any;
  sessionId?: string;
  result?: unknown;
  error?: { code: number; message: string };
};
/** The transport object Playwright's `connectOverCDP` accepts in place of an address. */
export type CdpTransport = {
  send(message: object): void;
  close(): void;
  onmessage?: (message: object) => void;
  onclose?: (reason?: string) => void;
};

/**
 * Lets Playwright drive one embedded page as if it were a browser with a single tab.
 *
 * The desktop offers DevTools for the page only, so this answers the browser-level commands itself
 * and forwards everything that names a page session. Each connection attaches its own real session,
 * so emulation, enabled domains and bindings end with it and never leak into the next connection.
 */
export class EmbeddedTransport implements CdpTransport {
  onmessage?: (message: object) => void;
  onclose?: (reason?: string) => void;
  /** Session of the page Playwright drives, for commands that must share its emulation state. */
  pageSessionId?: string;
  private closed = false;
  private readonly sessions = new Set<string>();
  private readonly browserSessions = new Set<string>();

  constructor(private readonly link: EmbeddedLink) {}

  send(message: object) {
    // Playwright registers the reply callback after `send` returns; an answer must come later.
    queueMicrotask(() => this.route(message as Message));
  }

  /** Forwards a page event. Events of other connections' sessions are unknown to Playwright. */
  event({ method, params, sessionId }: EmbeddedEvent) {
    if (!sessionId || !this.known(sessionId)) return;
    if (method === "Target.attachedToTarget") {
      const child = (params as { sessionId?: unknown })?.sessionId;
      if (typeof child === "string") this.sessions.add(child);
    }
    this.deliver({ method, params, sessionId });
    if (method === "Target.detachedFromTarget") {
      const child = (params as { sessionId?: unknown })?.sessionId;
      if (typeof child === "string") this.sessions.delete(child);
    }
  }

  private known(sessionId: string) {
    return this.sessions.has(sessionId);
  }

  /**
   * One message per task, in order. Several can arrive in one, and Playwright only listens for a
   * page's script contexts after its reaction to the message before them ran.
   */
  private deliver(message: Message) {
    if (!this.closed) setImmediate(() => this.hand(message));
  }

  private hand(message: Message) {
    if (this.closed) return;
    // Playwright handles messages in an async function, and asserts on ones it does not expect.
    // Neither a throw nor a rejection may end the Host process.
    try {
      Promise.resolve(this.onmessage?.(message) as unknown).catch((error: unknown) =>
        console.error("Embedded browser message was refused:", error),
      );
    } catch (error) {
      console.error("Embedded browser message was refused:", error);
    }
  }

  private route(message: Message) {
    const { id, method = "", params, sessionId } = message;
    if (this.closed || id === undefined) return;
    const answer = (outcome: Pick<Message, "result" | "error">) =>
      this.deliver({ id, ...(sessionId ? { sessionId } : {}), ...outcome });
    if (sessionId && !this.browserSessions.has(sessionId)) {
      this.link.forward({ method, params, sessionId }, answer);
      return;
    }
    this.browserCommand(method, params ?? {}).then(
      (result) => {
        answer({ result });
        if (method === "Browser.close") setImmediate(() => this.close());
      },
      (error: unknown) =>
        answer({
          error: { code: -32000, message: error instanceof Error ? error.message : String(error) },
        }),
    );
  }

  private async attach() {
    const { sessionId } = await this.link.call<{ sessionId: string }>("Target.attachToTarget", {
      targetId: this.link.page.targetId,
      flatten: true,
    });
    if (this.closed) {
      this.detach(sessionId);
      throw new Error("The connection closed.");
    }
    this.sessions.add(sessionId);
    return sessionId;
  }

  private detach(sessionId: string) {
    this.sessions.delete(sessionId);
    this.link.forward({ method: "Target.detachFromTarget", params: { sessionId } }, () => {});
  }

  private async browserCommand(method: string, params: Record<string, any>): Promise<unknown> {
    const { page } = this.link;
    switch (method) {
      case "Browser.getVersion":
        return {
          protocolVersion: "1.3",
          product: page.product,
          revision: "",
          userAgent: page.userAgent,
          jsVersion: "",
        };
      case "Target.setAutoAttach": {
        if (this.pageSessionId) return {};
        const sessionId = await this.attach();
        this.pageSessionId = sessionId;
        this.deliver({
          method: "Target.attachedToTarget",
          params: {
            sessionId,
            waitingForDebugger: false,
            targetInfo: {
              targetId: page.targetId,
              type: "page",
              title: page.title,
              url: page.url,
              attached: true,
              canAccessOpener: false,
              browserContextId: page.browserContextId,
            },
          },
        });
        return {};
      }
      case "Target.getTargetInfo":
        return {
          targetInfo: {
            targetId: "browser",
            type: "browser",
            title: "",
            url: "",
            attached: true,
            canAccessOpener: false,
          },
        };
      case "Target.attachToBrowserTarget": {
        const sessionId = `browser-${randomUUID()}`;
        this.browserSessions.add(sessionId);
        return { sessionId };
      }
      case "Target.attachToTarget":
        // Pages of other conversations live in the same native browser process.
        if (params.targetId !== page.targetId) throw new Error("Only this page can be attached.");
        return { sessionId: await this.attach() };
      case "Target.detachFromTarget":
        if (!this.browserSessions.delete(params.sessionId) && this.known(params.sessionId))
          this.detach(params.sessionId);
        return {};
      case "Browser.close":
        return {};
      default:
        throw new Error(`Not supported on an embedded page: ${method}`);
    }
  }

  /** Ends this connection only; the native page keeps running. */
  close() {
    if (this.closed) return;
    this.closed = true;
    if (this.pageSessionId) this.detach(this.pageSessionId);
    for (const sessionId of this.sessions) this.detach(sessionId);
    this.onclose?.();
  }
}
