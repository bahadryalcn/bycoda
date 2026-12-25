import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import {
  clients,
  deviceUrl,
  GrantError,
  identity,
  ordered,
  post,
  redeem,
  refreshScope,
  refused,
  scopes,
  type Client,
  type Grant,
  type OAuthPorts,
  type Service,
  type Start,
  type Tokens,
} from "./provider";
import type { Authority } from "../accounts";
import { ConnectionFailure, PersonalError } from "../errors";

type State = "pending" | "connected" | "failed" | "expired";
type Flow = {
  id: string;
  op: Start;
  client: Client;
  expires: number;
  state: State;
  code?: string;
  stateKey?: string;
  verifier?: string;
  authorization?: string;
  device?: string;
  /** Microsoft only: the service of the current code, and later the one that is missing. */
  service?: Service;
  /** Services that still need their own code. */
  rest: Service[];
  url?: string;
  userCode?: string;
  /** The account of a service that this sign-in already connected. */
  accountId?: string;
  next: number;
  interval: number;
  /** The running step of this sign-in. It never rejects. */
  work?: Promise<void>;
  abort: AbortController;
};
const prefix = "personal.";
export type AccessTokens = Partial<Record<Service, string>>;
type Save = (
  record: Grant,
  access: AccessTokens,
  signal: AbortSignal,
  /** Adds the services to this account when the same person signed in. */
  accountId?: string,
) => Promise<string>;
const services = ["mail", "calendar"] as const;
const cacheKey = (id: string, service: Service) => id + ":" + service;
/** Microsoft names its page in the answer, and it differs between accounts. */
const microsoftHosts = [
  "microsoft.com",
  "www.microsoft.com",
  "login.microsoftonline.com",
  "login.microsoft.com",
  "login.live.com",
];

export class PersonalOAuth {
  private readonly flows = new Map<string, Flow>();
  private readonly cache = new Map<string, { access: string; until: number }>();
  private readonly refreshing = new Map<string, Promise<string>>();
  private readonly turns = new Map<string, Promise<unknown>>();
  private readonly fetcher: typeof fetch;
  private readonly now: () => number;
  private readonly configured: ReturnType<typeof clients>;
  constructor(ports: OAuthPorts = {}) {
    this.configured = clients(ports.env ?? process.env);
    this.fetcher = ports.fetcher ?? fetch;
    this.now = ports.now ?? Date.now;
  }
  get signIn() {
    return { google: !!this.configured.google, microsoft: !!this.configured.microsoft };
  }
  private finish(flow: Flow, state: State, code?: string) {
    // A connected service stays connected. The code and service then say what is missing.
    flow.state = flow.accountId ? "connected" : state;
    flow.code = code;
    if (!code) flow.service = undefined;
    flow.url = flow.userCode = undefined;
    flow.authorization = flow.verifier = flow.device = flow.stateKey = undefined;
    flow.abort.abort();
  }
  private report({ id, state, code, url, userCode, service }: Flow) {
    return { id, state, code, url, userCode, service };
  }
  /** Gets a code for one service. A Microsoft token is for one resource, and so is its code. */
  private async device(flow: Flow, service: Service, signal: AbortSignal) {
    const device = z
      .object({
        device_code: z.string().min(1),
        user_code: z.string().min(1).max(64),
        verification_uri: z.url(),
        interval: z.number().positive().default(5),
        expires_in: z.number().positive(),
      })
      .parse(
        await post(this.fetcher, deviceUrl, signal, {
          client_id: flow.client.id,
          scope: scopes("microsoft", [service]).join(" "),
        }),
      );
    const link = new URL(device.verification_uri);
    if (
      link.protocol !== "https:" ||
      !microsoftHosts.includes(link.hostname) ||
      link.port ||
      link.username ||
      link.password
    )
      throw new PersonalError("Unexpected Microsoft sign-in URL.");
    signal.throwIfAborted();
    flow.device = device.device_code;
    flow.url = link.href;
    flow.userCode = device.user_code;
    flow.interval = Math.max(1000, device.interval * 1000);
    flow.next = this.now() + flow.interval;
    flow.expires = this.now() + Math.min(900000, device.expires_in * 1000);
  }
  private expire() {
    for (const [id, f] of this.flows) {
      if (f.expires <= this.now() && f.state === "pending")
        this.finish(f, "expired", "sign_in_expired");
      if (f.expires + 60000 <= this.now()) this.flows.delete(id);
    }
  }
  async start(op: Start, signal: AbortSignal) {
    this.expire();
    if (this.flows.size >= 32) throw new PersonalError("Too many pending sign-ins.");
    const client = this.configured[op.provider];
    if (!client)
      throw new PersonalError(
        "oauth_required: Configure the provider client first.",
        "not_supported",
      );
    const id = randomUUID();
    const flow: Flow = {
      id,
      op,
      client,
      state: "pending",
      expires: this.now() + 600000,
      next: 0,
      rest: [],
      interval: 5000,
      abort: new AbortController(),
    };
    const state = "pending" as const;
    if (op.provider === "google") {
      flow.stateKey = prefix + randomBytes(32).toString("base64url");
      flow.verifier = randomBytes(48).toString("base64url");
      const url = new URL(client.authorize!);
      url.search = new URLSearchParams({
        client_id: client.id,
        redirect_uri: client.redirect!,
        response_type: "code",
        scope: scopes(op.provider, op.services).join(" "),
        state: flow.stateKey,
        access_type: "offline",
        prompt: "consent",
        include_granted_scopes: "false",
        code_challenge: createHash("sha256").update(flow.verifier).digest("base64url"),
        code_challenge_method: "S256",
      }).toString();
      this.flows.set(id, flow);
      return { id, state, url: url.href };
    }
    [flow.service, ...flow.rest] = ordered(op.services);
    await this.device(flow, flow.service, signal);
    this.flows.set(id, flow);
    return { id, state, url: flow.url!, userCode: flow.userCode, service: flow.service };
  }
  // Called immediately before Social's callback handler. No account mutation until
  // the owner polls status, with fresh authority, from the settings connection.
  http(req: IncomingMessage, res: ServerResponse) {
    if (!req.url?.startsWith("/social/oauth/youtube/callback?")) return false;
    const url = new URL(req.url, "http://localhost");
    const state = url.searchParams.get("state");
    if (!state?.startsWith(prefix)) return false;
    this.expire();
    const flow = [...this.flows.values()].find((f) => f.stateKey === state);
    const redirect = flow?.client.redirect;
    const accepted =
      flow &&
      redirect &&
      req.method === "GET" &&
      ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "") &&
      "http://" + req.headers.host + url.pathname === redirect &&
      req.socket.localPort === Number(new URL(redirect).port || 80) &&
      url.searchParams.getAll("state").length === 1 &&
      url.searchParams.getAll("code").length <= 1;
    if (accepted) {
      flow.stateKey = undefined;
      const error = url.searchParams.get("error");
      const code = url.searchParams.get("code");
      if (error || !code || code.length > 4096)
        this.finish(flow, "failed", refused(error ?? "access_denied"));
      else flow.authorization = code;
    }
    res.writeHead(accepted ? 200 : 400, {
      "Cache-Control": "no-store",
      "Content-Type": "text/plain; charset=utf-8",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    });
    res.end(accepted ? "Return to Bycoda to finish signing in." : "Invalid or expired sign-in.");
    return true;
  }
  /**
   * Returns the outcome when a service is connected and stays so. It waits for a running step, which
   * either undoes its last write or had finished before.
   */
  async cancel(id: string) {
    const f = this.flows.get(id);
    if (f?.state === "pending") {
      this.finish(f, "expired", f.accountId ? "cancelled" : "sign_in_expired");
      await f.work;
      if (this.current(f) === "connected") return this.report(f);
    }
    this.flows.delete(id);
  }
  /** Other steps change the state while one waits, which the type checker cannot see. */
  private current = (flow: Flow): State => flow.state;
  /** Ends every sign-in that belongs to a removed account. */
  removed(accountId: string) {
    this.forget(accountId);
    for (const flow of this.flows.values()) {
      if (flow.accountId !== accountId && flow.op.accountId !== accountId) continue;
      flow.accountId = undefined;
      this.finish(flow, "failed", "account_missing");
    }
  }
  async status(id: string, ctx: Authority, save: Save) {
    this.expire();
    const f = this.flows.get(id);
    if (!f) return { id, state: "expired" as const, code: "sign_in_expired" };
    if (
      f.state === "pending" &&
      !f.work &&
      (f.authorization || (f.device && this.now() >= f.next))
    ) {
      f.work = this.advance(f, ctx, save);
      await f.work;
      f.work = undefined;
    }
    return this.report(f);
  }
  /** Redeems the current code, saves its service, and asks for the next code when one is left. */
  private async advance(f: Flow, ctx: Authority, save: Save) {
    f.next = this.now() + f.interval;
    const signal = AbortSignal.any([
      ctx.signal,
      f.abort.signal,
      AbortSignal.timeout(Math.max(1, Math.ceil(f.expires - this.now()))),
    ]);
    try {
      const chosen = f.service ? [f.service] : ordered(f.op.services);
      const grant = await redeem(
        this.fetcher,
        f.client,
        { provider: f.op.provider, services: chosen },
        f.device
          ? { grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: f.device }
          : {
              grant_type: "authorization_code",
              code: f.authorization!,
              code_verifier: f.verifier!,
              redirect_uri: f.client.redirect!,
            },
        signal,
      );
      if (!grant.refresh_token) throw new GrantError("consent_missing");
      const { address, subject } = await identity(
        this.fetcher,
        f.op.provider,
        f.client,
        grant,
        signal,
        this.now(),
      );
      signal.throwIfAborted();
      const refresh: Grant["refresh"] = {};
      const access: AccessTokens = {};
      for (const service of chosen) {
        refresh[service] = grant.refresh_token;
        access[service] = grant.access_token;
      }
      const accountId = await save(
        {
          provider: f.op.provider,
          services: chosen,
          timeZone: f.op.timeZone,
          address,
          subject,
          refresh,
          failures: {},
          clientId: f.client.id,
        },
        access,
        signal,
        f.accountId ?? f.op.accountId,
      );
      for (const service of chosen) this.remember(cacheKey(accountId, service), grant);
      const following = f.rest.shift();
      if (following) {
        Object.assign(f, { accountId, service: following });
        f.device = f.url = f.userCode = undefined;
        await this.device(f, following, signal);
      } else this.finish(f, "connected");
    } catch (error) {
      // The account of the first service was removed meanwhile, so nothing is connected.
      if (error instanceof PersonalError && error.code === "account_missing")
        f.accountId = undefined;
      const code =
        error instanceof GrantError
          ? error.code
          : error instanceof ConnectionFailure
            ? error.failure.code
            : "unavailable";
      // A cancelled sign-in already has its outcome.
      if (f.state !== "pending") return;
      if (f.device && code === "slow_down") f.next = this.now() + (f.interval += 5000);
      else if (!(f.device && code === "authorization_pending")) {
        if (code === "sign_in_expired" || this.now() >= f.expires)
          this.finish(f, "expired", "sign_in_expired");
        else this.finish(f, "failed", code);
      }
    }
  }
  forget(id: string) {
    for (const service of services) this.cache.delete(cacheKey(id, service));
  }
  /** The server no longer takes this token, so the next access asks the provider again. */
  reject(id: string, token: string) {
    for (const [key, entry] of this.cache)
      if (key.startsWith(id + ":") && entry.access === token) this.cache.delete(key);
  }
  private remember(key: string, t: Tokens) {
    this.cache.set(key, {
      access: t.access_token,
      until: this.now() + Math.min(t.expires_in, 3600) * 1000 - 60000,
    });
  }
  /** Changes of one stored grant take turns, because each one may replace a refresh token. */
  exclusive<T>(id: string, run: () => Promise<T>): Promise<T> {
    const previous = this.turns.get(id) ?? Promise.resolve();
    const turn: Promise<T> = previous.then(run, run).finally(() => {
      if (this.turns.get(id) === turn) this.turns.delete(id);
    });
    this.turns.set(id, turn);
    return turn;
  }
  async access(
    id: string,
    service: Service,
    read: () => Promise<Grant>,
    write: (g: Grant) => Promise<void>,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted();
    const key = cacheKey(id, service);
    const cached = this.cache.get(key);
    if (cached && cached.until > this.now()) return cached.access;
    let flight = this.refreshing.get(key);
    if (!flight) {
      flight = this.exclusive(id, () => this.refresh(key, service, read, write)).finally(() =>
        this.refreshing.delete(key),
      );
      this.refreshing.set(key, flight);
    }
    return new Promise<string>((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      flight.then(
        (v) => {
          signal.removeEventListener("abort", abort);
          resolve(v);
        },
        (e) => {
          signal.removeEventListener("abort", abort);
          reject(e);
        },
      );
    });
  }
  private async refresh(
    key: string,
    service: Service,
    read: () => Promise<Grant>,
    write: (g: Grant) => Promise<void>,
  ) {
    const grant = await read();
    const stage = service === "mail" ? "mail_read" : "calendar";
    const refresh = grant.refresh[service];
    const failure = grant.failures[service];
    if (failure || !refresh)
      throw new ConnectionFailure({ stage, code: failure ?? "sign_in_expired" });
    // Google issues one token for both services, so both change together.
    const sharing = services.filter((s) => grant.refresh[s] === refresh);
    const all = <T>(value: T) => Object.fromEntries(sharing.map((s) => [s, value]));
    const client = this.configured[grant.provider];
    if (!client || client.id !== grant.clientId)
      throw new ConnectionFailure({ stage, code: "oauth_required" });
    try {
      const t = await redeem(
        this.fetcher,
        client,
        { provider: grant.provider, services: [service] },
        {
          grant_type: "refresh_token",
          refresh_token: refresh,
          ...(grant.provider === "microsoft" ? { scope: refreshScope(service) } : {}),
        },
        AbortSignal.timeout(15000),
      );
      if (t.refresh_token && t.refresh_token !== refresh)
        await write({ ...grant, refresh: { ...grant.refresh, ...all(t.refresh_token) } });
      this.remember(key, t);
      return t.access_token;
    } catch (error) {
      const code = error instanceof GrantError ? error.code : "unavailable";
      if (code === "sign_in_expired") {
        // The grant itself is gone, for every service that uses it.
        await write({
          ...grant,
          refresh: { ...grant.refresh, ...all(undefined) },
          failures: { ...grant.failures, ...all(code) },
        });
        throw new ConnectionFailure({ stage, code });
      }
      if (code === "consent_missing" || code === "admin_consent_required") {
        await write({ ...grant, failures: { ...grant.failures, [service]: code } });
        throw new ConnectionFailure({ stage, code });
      }
      throw new ConnectionFailure({ stage, code: "unavailable" });
    }
  }
}
