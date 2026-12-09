import { randomUUID } from "node:crypto";
import { truncateGraphemes } from "../../../../src/shared/lib/text/truncate";
import { openSystemBrowser } from "../../../dev-servers/dev-server-browser";
import type { McpHub } from "../hub";
import { CALLBACK_DEADLINE_MS, oauthAttemptKey, type OAuthServerRef } from "./manager";

/** An unclaimed request may open the Host's own browser this long after it was made. */
export const HOST_BROWSER_FALLBACK_MS = 20_000;
/** How long one heartbeat of this computer's desktop app counts (the Host's desktop beat window). */
export const HOST_DESKTOP_FRESH_MS = 20_000;
const MAX_REQUESTS = 16;
const MAX_LABEL_GRAPHEMES = 120;

/**
 * Who asked: the connection's Hub name, the session's project (none for user scope) and session.
 * `projectFileSource`: a repository or project file declares the connection and the Hub does not
 * manage it, so its address is not the owner's own choice.
 */
export type SignInOrigin = {
  server: string;
  projectId?: string;
  sessionId: string;
  projectFileSource?: boolean;
};

/** What an owner device sees of a request: the server's host name, but no path, state or credential. */
export type SignInRequestView = {
  id: string;
  server: string;
  /** The host name the sign-in goes to, so the owner can tell which service asks. */
  serverHost?: string;
  /** Set when a repository or project file defines the connection; older Hosts omit it. */
  projectFileSource?: boolean;
  projectId?: string;
  projectName?: string;
  projectCwd?: string;
  sessionId: string;
  sessionTitle?: string;
  createdAt: number;
  expiresAt: number;
};

/**
 * `relay`: a desktop receives the provider's redirect on its own loopback port and relays it.
 * `paste`: a phone opens the page and the owner pastes the final callback address.
 */
export type SignInClaimMode = "relay" | "paste";
export type SignInClaim =
  | {
      status: "claimed";
      id: string;
      /** The connection to pass to `mcp.oauth.start` and `mcp.oauth.complete`. */
      name: string;
      /** The project to pass with it; absent for a user-level connection. */
      projectId?: string;
      mode: SignInClaimMode;
      expiresAt: number;
    }
  | { status: "closed" };

export type SignInRequestHooks = {
  /** Tells the owner's phones; the message names no connection and carries no address. */
  notify?: (id: string) => void;
  /** Display labels for the owner's devices. */
  describe?: (
    origin: SignInOrigin,
  ) => Promise<{ projectName?: string; projectCwd?: string; sessionTitle?: string }>;
};

export type SignInRequestsOptions = {
  now?: () => number;
  ttlMs?: number;
  fallbackMs?: number;
  /** An attempt is already open in some browser. */
  pendingUntil: (server: OAuthServerRef) => number | undefined;
  /** Starts the Host's own attempt, whose callback listener runs on this computer. */
  start: (server: OAuthServerRef) => Promise<{ authorizationUrl: string }>;
  cancel: (server: OAuthServerRef, state: string) => boolean;
  /** Opens a page in this computer's browser. */
  open: (url: string) => Promise<unknown>;
};

type Request = SignInRequestView & {
  key: string;
  ref: OAuthServerRef;
  state: "pending" | "claimed" | "dismissed";
  timer: NodeJS.Timeout;
};

export class SignInDismissedError extends Error {
  constructor(server: string) {
    super(
      `The owner dismissed the sign-in request for ${server}. Ask the user before requesting it again.`,
    );
    this.name = "SignInDismissedError";
  }
}

const label = (value: string | undefined) => {
  const clean = value?.replace(/[\p{Cc}\p{Cf}]+/gu, " ").trim();
  return clean ? truncateGraphemes(clean, MAX_LABEL_GRAPHEMES) : undefined;
};

/**
 * Sessions' MCP sign-in requests, delivered to the owner's devices. One request per connection
 * and sign-in scope (project or user) waits until it expires with the OAuth attempt deadline. The
 * first device to claim it runs the sign-in; claiming, dismissing or an owner's own start for the
 * same connection closes it everywhere. The Host's own browser opens only as a fallback, when no
 * device claimed in time and this computer's desktop app is in use (`hostDesktopPresent`).
 */
export class McpSignInRequests {
  /** Keyed by the OAuth attempt key, so one connection in one scope has one request. */
  private readonly requests = new Map<string, Request>();
  /** Desktop windows of this computer, by client ID, with their last in-use heartbeat. */
  private readonly hostWindows = new Map<string, number>();
  private hooks: SignInRequestHooks = {};
  private readonly now: () => number;

  constructor(private readonly options: SignInRequestsOptions) {
    this.now = options.now ?? Date.now;
  }

  connect(hooks: SignInRequestHooks) {
    this.hooks = hooks;
  }

  /**
   * A `sessions.desktopLive` heartbeat from this computer's own desktop credential (direct
   * loopback ingress, no browser origin, the Host's local desktop pairing). `inUse` is the
   * heartbeat's report of a focused window with recent input.
   */
  noteHostDesktop(clientId: string, inUse: boolean) {
    if (inUse) this.hostWindows.set(clientId, this.now());
    else this.hostWindows.delete(clientId);
  }

  /** The owner is at this computer's desktop app: one of its windows was in use within the beat window. */
  hostDesktopPresent(): boolean {
    for (const [clientId, at] of this.hostWindows) {
      if (this.now() - at <= HOST_DESKTOP_FRESH_MS) return true;
      // A closed window stops reporting; drop it so the map cannot grow.
      this.hostWindows.delete(clientId);
    }
    return false;
  }

  /**
   * Sends a session's request to the owner's devices, or reports the one already waiting for
   * this connection. Throws while the owner's dismissal of the last request still stands.
   */
  request(
    server: OAuthServerRef,
    origin: SignInOrigin,
  ): { state: "opened" | "waiting"; expiresAt: number } {
    this.sweep();
    const key = oauthAttemptKey(server);
    const existing = this.requests.get(key);
    if (existing?.state === "dismissed") throw new SignInDismissedError(existing.server);
    if (existing) return { state: "waiting", expiresAt: existing.expiresAt };
    if (this.requests.size >= MAX_REQUESTS)
      throw new Error("Too many MCP sign-ins are waiting for the owner. Try again later.");
    const createdAt = this.now();
    const serverHost = label(URL.parse(server.url)?.hostname);
    const request: Request = {
      id: randomUUID(),
      key,
      ref: server,
      server: origin.server,
      ...(serverHost ? { serverHost } : {}),
      ...(origin.projectFileSource ? { projectFileSource: true } : {}),
      ...(origin.projectId ? { projectId: origin.projectId } : {}),
      sessionId: origin.sessionId,
      createdAt,
      expiresAt: createdAt + (this.options.ttlMs ?? CALLBACK_DEADLINE_MS),
      state: "pending",
      timer: setTimeout(
        () => void this.fallback(request).catch(() => undefined),
        this.options.fallbackMs ?? HOST_BROWSER_FALLBACK_MS,
      ),
    };
    request.timer.unref();
    this.requests.set(key, request);
    this.hooks.notify?.(request.id);
    void this.hooks
      .describe?.(origin)
      .then(({ projectName, projectCwd, sessionTitle }) => {
        const name = label(projectName);
        const title = label(sessionTitle);
        if (name) request.projectName = name;
        if (projectCwd) request.projectCwd = projectCwd;
        if (title) request.sessionTitle = title;
      })
      .catch(() => undefined);
    return { state: "opened", expiresAt: request.expiresAt };
  }

  /** Requests still waiting for a device, oldest first. */
  list(): SignInRequestView[] {
    this.sweep();
    return [...this.requests.values()]
      .filter((request) => request.state === "pending")
      .sort((a, b) => a.createdAt - b.createdAt)
      .map(({ key: _key, ref: _ref, state: _state, timer: _timer, ...view }) => view);
  }

  /** The first claim wins; every later claim of the same request, from any device, is closed. */
  claim(id: string, mode: SignInClaimMode): SignInClaim {
    const request = this.pendingById(id);
    if (!request) return { status: "closed" };
    this.close(request, "claimed");
    return {
      status: "claimed",
      id: request.id,
      name: request.server,
      ...(request.projectId ? { projectId: request.projectId } : {}),
      mode,
      expiresAt: request.expiresAt,
    };
  }

  /** The owner declined on one device: no device shows it and the Host browser stays closed. */
  dismiss(id: string): boolean {
    const request = this.pendingById(id);
    if (!request) return false;
    this.close(request, "dismissed");
    return true;
  }

  /** An owner started this connection's sign-in directly: that device now runs it. */
  settle(server: OAuthServerRef) {
    const request = this.requests.get(oauthAttemptKey(server));
    if (request?.state === "pending") this.close(request, "claimed");
  }

  /** The connection is signed in; a request for it has nothing left to do. */
  forget(server: OAuthServerRef) {
    const key = oauthAttemptKey(server);
    const request = this.requests.get(key);
    if (!request) return;
    clearTimeout(request.timer);
    this.requests.delete(key);
  }

  private pendingById(id: string) {
    this.sweep();
    for (const request of this.requests.values())
      if (request.id === id) return request.state === "pending" ? request : undefined;
    return undefined;
  }

  private close(request: Request, state: "claimed" | "dismissed") {
    clearTimeout(request.timer);
    request.state = state;
  }

  private sweep() {
    const now = this.now();
    for (const [key, request] of this.requests) {
      if (request.expiresAt > now) continue;
      clearTimeout(request.timer);
      this.requests.delete(key);
    }
  }

  /**
   * Nobody claimed in time and the owner is at this computer's desktop app: open the page there,
   * as the Host did before requests reached devices. A failed start or open hands the request
   * back to the devices.
   */
  private async fallback(request: Request) {
    this.sweep();
    if (this.requests.get(request.key) !== request || request.state !== "pending") return;
    if (!this.hostDesktopPresent() || this.options.pendingUntil(request.ref)) return;
    this.close(request, "claimed");
    let started: { authorizationUrl: string } | undefined;
    try {
      started = await this.options.start(request.ref);
      await this.options.open(started.authorizationUrl);
    } catch {
      if (started)
        this.options.cancel(
          request.ref,
          new URL(started.authorizationUrl).searchParams.get("state") ?? "",
        );
      if (this.requests.get(request.key) === request && request.expiresAt > this.now())
        request.state = "pending";
    }
  }
}

const registries = new WeakMap<McpHub, McpSignInRequests>();

/** The Host's one registry per Hub, shared by sessions, owner RPCs and the desktop heartbeat. */
export function hubSignInRequests(hub: McpHub): McpSignInRequests {
  let registry = registries.get(hub);
  if (!registry) {
    registry = new McpSignInRequests({
      pendingUntil: (ref) => hub.oauth.pendingUntil(ref),
      start: (ref) => hub.oauth.start(ref),
      cancel: (ref, state) => hub.oauth.cancelSignIn(ref, state),
      open: (url) => openSystemBrowser(new URL(url)),
    });
    registries.set(hub, registry);
  }
  return registry;
}
