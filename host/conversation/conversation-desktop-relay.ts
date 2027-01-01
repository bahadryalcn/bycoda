import { randomUUID, randomBytes } from "node:crypto";
import { SecretInputAnswerParamsSchema } from "../../src/shared/model/host-contracts/secrets-input";
import { AsyncResource } from "node:async_hooks";
import type { RuntimeLogSubjectPrincipal } from "../execution/runtime-log-tools";
import { isRoomWorkspaceAction } from "../assistant/room/assistant-room-workspace";
import { AwakeClock } from "../../src/shared/lib/time/awakeClock";
import { DESKTOP_TAKE_WAIT_MS } from "../../src/shared/model/host-contracts/native-services";
import { ChangeSignal } from "../changeSignal";
import { createLogger } from "../diagnostics/logger";
import { VoiceToolError } from "../voice/voice-tool-error";
import { remainingVoiceCallBudgetMs } from "../voice/voice-call-budget";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";

const log = createLogger("host.desktop-relay");

/** Raised when the relay rejects a request before any desktop has received or queued it. */
export class DesktopRelayPreDeliveryError extends Error {
  readonly preDelivery = true;
  constructor(message: string) {
    super(message);
    this.name = "DesktopRelayPreDeliveryError";
  }
}

/** The desktop took the request and answered it with this error, so nothing is still running. */
export class DesktopRelayAnswerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DesktopRelayAnswerError";
  }
}

/** True when a failed request cannot still take effect. A timeout or a lost desktop is unknown. */
export function isDesktopRelayOutcomeKnown(error: unknown): boolean {
  return (
    error instanceof DesktopRelayPreDeliveryError ||
    error instanceof DesktopRelayAnswerError ||
    (error instanceof VoiceToolError && error.code === "DESKTOP_RELAY_BUSY")
  );
}

/** A capture that took longer than this end to end is reported with where the time went. */
const SLOW_CAPTURE_MS = 1_000;

/**
 * How long the desktop may stay silent before the relay counts as offline. A desktop that holds
 * its take open (`DESKTOP_TAKE_WAIT_MS`) beats at least that often; older desktops poll at most every
 * 15 s when idle and back off to 30 s after failures. Either way the window covers the gap plus latency.
 */
export const DESKTOP_RELAY_STALE_MS = 45_000;
const CLAIM_SWEEP_MS = 5_000;
/** Every other request may take this long end to end. */
const REQUEST_TIMEOUT_MS = 240_000;
/**
 * A privacy capture is only worth its proof: the desktop asks the Host for a challenge that lives
 * 30 s, so an answer later than that is refused anyway. A capture that is not answered by then
 * fails here instead of holding its caller, and a relay slot, for the full request timeout.
 */
export const CAPTURE_REQUEST_MS = 30_000;
/** Prefix of the finish error the desktop sends for a request it refused for capacity. */
const BUSY_PREFIX = "[DESKTOP_RELAY_BUSY]";
const CANCELLED = "Desktop relay request was cancelled by its caller.";
const CAPTURE_ACTIONS = new Set(["privacy.scope.capture", "privacy.account.capture"]);
/**
 * The app is committing its privacy policy, or has just been told to: after a Host restart, an
 * enrollment or a changed project list. A capture has no effect, so it is asked for again until
 * the policy is in force instead of failing the owner's request.
 */
const CAPTURE_NOT_READY =
  /NATIVE_(?:ADMISSION_UNENROLLED|VISIBILITY_UNQUALIFIED)|^Privacy (?:transition|protection is) pending|^Privacy scope changed|^Room (?:privacy protection is not confirmed|account privacy changed)/;
const CAPTURE_RETRY_MS = [250, 500, 1_000, 2_000, 4_000];
async function captureWhenReady(
  first: Promise<unknown>,
  ask: () => Promise<unknown>,
  reconnecting: (error: unknown) => boolean,
  signal?: AbortSignal,
): Promise<unknown> {
  let answer = first;
  for (const delay of CAPTURE_RETRY_MS)
    try {
      return await answer;
    } catch (error) {
      if (
        !reconnecting(error) &&
        !(error instanceof DesktopRelayAnswerError && CAPTURE_NOT_READY.test(error.message))
      )
        throw error;
      await new Promise((resolve) => setTimeout(resolve, delay));
      if (signal?.aborted) throw new Error(CANCELLED, { cause: error });
      answer = Promise.resolve().then(ask);
    }
  return answer;
}
/**
 * Requests whose native prompt a Full access coding session skips. Native asks the Host with
 * `<action>.permission`; the answer comes from the caller-supplied `fullAccess`, never from input.
 */
export const SESSION_FULL_ACCESS_ACTIONS = new Set([
  "servers.ssh.execute",
  "tasks.write.authorize",
  "inbox.write.authorize",
  "sessionMail.search",
  "sessionMail.read",
]);
const PERMISSION_QUERY = ".permission";

type TakeOptions = {
  /** Hold an empty claim open for up to this long; clamped to `DESKTOP_TAKE_WAIT_MS`. */
  waitMs?: number;
  signal?: AbortSignal;
  /** Rechecked while held, so revoked owner authority ends the wait. */
  authorized?: () => boolean | Promise<boolean>;
};

/** Owner-authenticated desktop relay. Requests expire without replaying mutations. */
export class ConversationDesktopRelay {
  constructor(
    private readonly environmentId?: string,
    private readonly requireAssistantApproval?: (operation: unknown) => Promise<boolean>,
    /** How long after its own start a Host still expects the app that it has not heard from yet. */
    private readonly reconnectMs = 0,
  ) {}
  private readonly startedAt = monotonicNow();
  /** Polls are aged on a clock that skips Host sleep, so waking never reads as a silent desktop. */
  private readonly clock = new AwakeClock();
  private lastSeen = 0;
  health() {
    return {
      ageMs: this.lastSeen ? this.clock.now() - this.lastSeen : null,
      pending: this.pending.size,
    };
  }
  /** Last poll per desktop (on `clock`); a claimed request is only as alive as the desktop that claimed it. */
  private readonly ownerSeen = new Map<string, number>();
  /** This device runs the desktop app: it collects desktop requests right now. */
  isDesktop(owner: string): boolean {
    const seen = this.ownerSeen.get(owner);
    return seen !== undefined && this.clock.now() - seen <= DESKTOP_RELAY_STALE_MS;
  }
  private sweeper: ReturnType<typeof setTimeout> | undefined;
  /** Wakes held takes when a request is queued, so delivery does not wait for the next poll. */
  private readonly arrivals = new ChangeSignal();
  private pending = new Map<
    string,
    {
      request: Record<string, unknown>;
      claimed: string | false;
      /** Monotonic stamps for the stage timing of a slow privacy capture. */
      queuedAt: number;
      claimedAt?: number;
      expectedOwner?: string;
      authorized: () => boolean | Promise<boolean>;
      fullAccess?: () => boolean | Promise<boolean>;
      resolve: (value: unknown, owner: string) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
      secretSignature?: string;
    }
  >();
  call(
    action: string,
    input: Record<string, unknown>,
    cwd: string,
    principal: RuntimeLogSubjectPrincipal & { targetProjectCwd?: string },
    authorized: () => boolean | Promise<boolean> = () => true,
    fullAccess?: () => boolean | Promise<boolean>,
    /** Ends the request when its caller no longer needs it, also after a desktop claimed it. */
    signal?: AbortSignal,
    /** Shorter wait for a caller that still needs time after the answer. */
    timeoutMs?: number,
  ): Promise<unknown> {
    if (
      principal.kind === "assistant-thread" &&
      ![
        "desktop.act.authorize",
        "management.write.authorize",
        "mcp.call.authorize",
        "mcp.connection.authorize",
      ].includes(action)
    )
      throw new Error("This desktop relay action requires a coding session.");
    return this.enqueue(
      action,
      input,
      {
        cwd,
        ...(principal.kind === "session"
          ? {
              sessionId: principal.sessionId,
              ...(action === "management.write.authorize" && principal.targetProjectCwd
                ? { targetProjectCwd: principal.targetProjectCwd }
                : {}),
            }
          : { threadId: principal.threadId, projectId: principal.projectId }),
      },
      authorized,
      undefined,
      principal.kind === "session" && SESSION_FULL_ACCESS_ACTIONS.has(action)
        ? fullAccess
        : undefined,
      false,
      signal,
      timeoutMs,
    );
  }
  callAssistantThread(
    action: string,
    input: Record<string, unknown>,
    source: {
      threadId: string;
      environmentId: string;
      projectId?: string;
      targetProjectCwd?: string;
      targetDeviceHash?: string;
    },
    authorized: () => boolean | Promise<boolean>,
    options: { signal?: AbortSignal; timeoutMs?: number } = {},
  ): Promise<unknown> {
    if (action === "assistant.background.effect") {
      if (
        source.environmentId !== this.environmentId ||
        !source.threadId ||
        source.projectId ||
        source.targetProjectCwd ||
        source.targetDeviceHash
      )
        throw new Error("Invalid background Room source.");
      return this.enqueue(action, input, { threadId: source.threadId }, authorized);
    }
    if (action === "inbox.room.execute" && !source.projectId && !source.targetProjectCwd) {
      if (
        source.environmentId !== this.environmentId ||
        !source.threadId ||
        source.targetDeviceHash
      )
        throw new Error("Invalid Global Room Inbox source.");
      return this.enqueue(action, input, { threadId: source.threadId }, authorized);
    }
    if (
      action === "ui.tools.open" ||
      action === "ui.tools.status" ||
      action === "inbox.room.execute"
    ) {
      if (
        source.environmentId !== this.environmentId ||
        !source.threadId ||
        !source.projectId ||
        !source.targetProjectCwd ||
        !source.targetDeviceHash ||
        !/^[a-f0-9]{64}$/.test(source.targetDeviceHash)
      )
        throw new Error("Invalid Room browser panel source or target.");
      return this.enqueue(
        action,
        input,
        {
          threadId: source.threadId,
          projectId: source.projectId,
          targetProjectCwd: source.targetProjectCwd,
        },
        authorized,
        source.targetDeviceHash,
      );
    }
    if (
      action === "observations.native.projectBaseline" ||
      action === "observations.native.projectComplete"
    ) {
      if (
        source.environmentId !== this.environmentId ||
        !source.threadId ||
        !source.projectId ||
        !source.targetProjectCwd ||
        !source.targetDeviceHash ||
        !/^[a-f0-9]{64}$/.test(source.targetDeviceHash)
      )
        throw new Error("Invalid Native session observation source.");
      return this.enqueue(
        action,
        input,
        {
          threadId: source.threadId,
          projectId: source.projectId,
          targetProjectCwd: source.targetProjectCwd,
        },
        authorized,
        source.targetDeviceHash,
      );
    }
    if (
      action === "observations.native.complete" ||
      action === "observations.native.baseline" ||
      action === "privacy.scope.capture" ||
      action === "privacy.account.capture" ||
      action === "voice.generation.retire" ||
      action === "voice.generation.status" ||
      action === "voice.generation.source" ||
      action === "assistant.notification.deliver" ||
      action === "assistant.notification.status" ||
      action === "workspace.operation.status" ||
      action === "workspace.operation.execute"
    ) {
      const workspaceOperation =
        action === "workspace.operation.status" || action === "workspace.operation.execute";
      if (
        source.environmentId !== this.environmentId ||
        !source.threadId ||
        (action === "privacy.scope.capture" &&
          (!source.projectId ||
            !source.targetProjectCwd ||
            (source.targetDeviceHash !== undefined &&
              !/^[a-f0-9]{64}$/.test(source.targetDeviceHash)))) ||
        (action === "privacy.account.capture" &&
          (source.projectId ||
            source.targetProjectCwd ||
            (source.targetDeviceHash !== undefined &&
              !/^[a-f0-9]{64}$/.test(source.targetDeviceHash)))) ||
        (workspaceOperation &&
          (!source.projectId ||
            !source.targetProjectCwd ||
            !source.targetDeviceHash ||
            !/^[a-f0-9]{64}$/.test(source.targetDeviceHash))) ||
        (action !== "privacy.scope.capture" &&
          action !== "privacy.account.capture" &&
          !workspaceOperation &&
          (source.projectId ||
            source.targetProjectCwd ||
            !source.targetDeviceHash ||
            !/^[a-f0-9]{64}$/.test(source.targetDeviceHash)))
      )
        throw new Error("Invalid native Room source or target.");
      const ask = () =>
        this.enqueue(
          action,
          input,
          {
            threadId: source.threadId,
            ...(source.projectId ? { projectId: source.projectId } : {}),
            ...(source.targetProjectCwd ? { targetProjectCwd: source.targetProjectCwd } : {}),
          },
          authorized,
          source.targetDeviceHash,
          undefined,
          false,
          options.signal,
        );
      if (!CAPTURE_ACTIONS.has(action)) return ask();
      // The app that ran before the Host restarted is on its way back.
      const reconnecting = (error: unknown) =>
        error instanceof DesktopRelayPreDeliveryError &&
        elapsedSince(this.startedAt) < this.reconnectMs &&
        (source.targetDeviceHash ? !this.ownerSeen.has(source.targetDeviceHash) : !this.lastSeen);
      // Asked for here, so an offline or full relay still refuses at once.
      let first: Promise<unknown>;
      try {
        first = ask();
      } catch (error) {
        if (!reconnecting(error)) throw error;
        first = Promise.reject(error);
      }
      return captureWhenReady(first, ask, reconnecting, options.signal);
    }
    if (
      source.environmentId !== this.environmentId ||
      !source.threadId ||
      !(
        isRoomWorkspaceAction(action) ||
        [
          "delegation.grants",
          "delegation.call",
          "preferences.read",
          "preferences.patch",
          "preferences.status",
          "providerManagement.read",
          "providerManagement.quotaRefresh",
          "providerManagement.status",
          "organization.read",
          "organization.patch",
          "organization.status",
          "servers.list",
          "servers.get",
          "servers.ssh.execute",
          "servers.ssh.status",
          "servers.ssh.cancel",
          "servers.ssh.save",
          "servers.ssh.remove",
          "management.write.authorize",
          "desktop.act.authorize",
          "mcp.call.authorize",
          "mcp.connection.authorize",
        ].includes(action)
      )
    )
      throw new Error("Unsupported global assistant desktop operation.");
    // A project thread's desktop approval names its project folder through `call`.
    if (
      (action === "desktop.act.authorize" || action.startsWith("mcp.")) &&
      (source.projectId || source.targetProjectCwd)
    )
      throw new Error("Invalid global desktop approval source.");
    if (
      source.targetProjectCwd &&
      (!source.projectId || !(action.startsWith("organization.") || isRoomWorkspaceAction(action)))
    )
      throw new Error("Invalid assistant desktop target.");
    return this.enqueue(
      action,
      input,
      {
        threadId: source.threadId,
        ...(source.projectId ? { projectId: source.projectId } : {}),
        ...(source.targetProjectCwd ? { targetProjectCwd: source.targetProjectCwd } : {}),
      },
      authorized,
      source.targetDeviceHash,
      undefined,
      false,
      options.signal,
      options.timeoutMs,
    );
  }
  private enqueue(
    action: string,
    input: Record<string, unknown>,
    source: Record<string, unknown>,
    authorized: () => boolean | Promise<boolean>,
    expectedOwner?: string,
    fullAccess?: () => boolean | Promise<boolean>,
    policyPrepared = false,
    signal?: AbortSignal,
    waitMs = REQUEST_TIMEOUT_MS,
  ): Promise<unknown> {
    if (signal?.aborted) throw new Error(CANCELLED);
    // A request aimed at one device is only reachable while that device polls; an untargeted one
    // can be claimed by any desktop, so any poll counts.
    const seen = expectedOwner ? (this.ownerSeen.get(expectedOwner) ?? 0) : this.lastSeen;
    if (this.clock.now() - seen > DESKTOP_RELAY_STALE_MS)
      throw new DesktopRelayPreDeliveryError(
        "Desktop relay is offline. Open the updated bycoda desktop connected to this host.",
      );
    this.failStaleClaims();
    if (this.pending.size >= 64) throw new DesktopRelayPreDeliveryError("Desktop relay is busy.");
    if (
      !policyPrepared &&
      source.threadId &&
      action === "management.write.authorize" &&
      this.requireAssistantApproval
    ) {
      const requireApproval = this.requireAssistantApproval;
      return requireApproval(input.operation).then((required) =>
        this.enqueue(
          action,
          { ...input, requireOwnerApproval: required },
          source,
          async () =>
            (await authorized()) && (required || !(await requireApproval(input.operation))),
          expectedOwner,
          fullAccess,
          true,
          signal,
          waitMs,
        ),
      );
    }
    const id = randomUUID();
    // Inside a voice call the captures share its Host budget, so two in a row end before the
    // client stops waiting; an exhausted budget fails at once, before anything was asked.
    const callBudgetMs = CAPTURE_ACTIONS.has(action) ? remainingVoiceCallBudgetMs() : undefined;
    if (callBudgetMs !== undefined && callBudgetMs <= 0)
      throw new VoiceToolError(
        "DESKTOP_RELAY_TIMEOUT",
        "The voice call ran out of time before the desktop was asked.",
        true,
      );
    const timeoutMs = CAPTURE_ACTIONS.has(action)
      ? Math.min(CAPTURE_REQUEST_MS, callBudgetMs ?? CAPTURE_REQUEST_MS)
      : Math.min(waitMs, REQUEST_TIMEOUT_MS);
    return new Promise((resolve, reject) => {
      const deadline = Date.now() + timeoutMs;
      // The caller giving up ends the request wherever it is: still queued, or already claimed.
      // A claimed one then fails the desktop's own authority check instead of finishing.
      const onAbort = () => {
        const entry = this.pending.get(id);
        if (!entry) return;
        clearTimeout(entry.timer);
        this.pending.delete(id);
        entry.reject(new Error(CANCELLED));
      };
      const detach = () => signal?.removeEventListener("abort", onAbort);
      const timer = setTimeout(() => {
        const entry = this.pending.get(id);
        this.pending.delete(id);
        detach();
        const claimed = !!entry?.claimed;
        log.warn(
          `desktop relay timeout action=${action} claimed=${claimed} queuedMs=${
            entry ? (entry.claimedAt ?? monotonicNow()) - entry.queuedAt : timeoutMs
          } desktopMs=${entry?.claimedAt === undefined ? "none" : elapsedSince(entry.claimedAt)}`,
        );
        reject(
          new VoiceToolError(
            "DESKTOP_RELAY_TIMEOUT",
            "Desktop relay timed out. Check the desktop connection; inspect state before retrying mutations.",
            !claimed,
          ),
        );
      }, timeoutMs);
      this.pending.set(id, {
        request: {
          id,
          action,
          input,
          ...source,
          environmentId: this.environmentId,
          deadline,
        },
        claimed: false,
        queuedAt: monotonicNow(),
        expectedOwner,
        authorized: AsyncResource.bind(authorized),
        fullAccess: fullAccess && AsyncResource.bind(fullAccess),
        resolve: (value, owner) => {
          detach();
          resolve(
            action === "observations.native.complete" ||
              action === "observations.native.baseline" ||
              action === "observations.native.projectBaseline" ||
              action === "observations.native.projectComplete" ||
              action === "privacy.scope.capture" ||
              action === "privacy.account.capture" ||
              action === "voice.generation.retire" ||
              action === "voice.generation.status" ||
              action === "voice.generation.source" ||
              action === "assistant.notification.deliver" ||
              action === "assistant.notification.status" ||
              action === "workspace.operation.status" ||
              action === "workspace.operation.execute"
              ? {
                  relayId: id,
                  envelope: value,
                  ...(action === "privacy.scope.capture" || action === "privacy.account.capture"
                    ? { deviceHash: owner }
                    : {}),
                }
              : value,
          );
        },
        reject: (error) => {
          detach();
          reject(error);
        },
        timer,
        ...(action === "secrets.input.authorize"
          ? { secretSignature: randomBytes(32).toString("hex") }
          : {}),
      });
      signal?.addEventListener("abort", onAbort, { once: true });
      this.arrivals.notify();
    });
  }
  /** Metadata only, scoped to the open session. Values never enter this registry. */
  async secretInputs(
    sessionId: string,
    ownerAuthorized: () => boolean | Promise<boolean> = () => true,
  ) {
    const requests = [];
    for (const [id, entry] of this.pending) {
      if (!entry.secretSignature || entry.request.sessionId !== sessionId) continue;
      if (
        !(await entry.authorized()) ||
        this.pending.get(id) !== entry ||
        Number(entry.request.deadline) <= Date.now()
      )
        continue;
      const input = entry.request.input as { name: string; purpose: string };
      requests.push({
        id,
        signature: entry.secretSignature,
        sessionId,
        kind: "secret" as const,
        remote: true as const,
        title: "Secret request",
        message: input.purpose,
        fieldLabel: input.name,
        confirmLabel: "Save secret",
        cancelLabel: "Cancel",
        deadline: Number(entry.request.deadline),
      });
      if (requests.length === 24) break;
    }
    if (!(await ownerAuthorized())) throw new Error("Device authorization was revoked");
    return { requests };
  }

  /** Owner transport admits callers; consume once after rechecking original session authority. */
  async answerSecretInput(
    raw: unknown,
    ownerAuthorized: () => boolean | Promise<boolean> = () => true,
  ) {
    const parsed = SecretInputAnswerParamsSchema.safeParse(raw);
    if (!parsed.success) throw new Error("Invalid secret answer.");
    const answer = parsed.data;
    if ("value" in answer && Buffer.byteLength(answer.value, "utf8") > 8192)
      throw new Error("Invalid secret answer.");
    const entry = this.pending.get(answer.id);
    const current = () =>
      entry &&
      this.pending.get(answer.id) === entry &&
      entry.secretSignature === answer.signature &&
      Number(entry.request.deadline) > Date.now();
    if (
      !current() ||
      !entry ||
      !(await entry.authorized()) ||
      !(await ownerAuthorized()) ||
      !(await entry.authorized()) ||
      !current()
    )
      throw new Error("Secret request expired, unknown or already answered.");
    clearTimeout(entry.timer);
    this.pending.delete(answer.id);
    entry.resolve("value" in answer ? { value: answer.value } : { cancelled: true }, "phone");
    return { accepted: true as const };
  }

  /** A claimed request cannot be re-offered, so one whose desktop went silent fails now, not at its deadline. */
  private failStaleClaims() {
    const now = this.clock.now();
    for (const [id, entry] of this.pending) {
      if (
        !entry.claimed ||
        now - (this.ownerSeen.get(entry.claimed) ?? 0) <= DESKTOP_RELAY_STALE_MS
      )
        continue;
      clearTimeout(entry.timer);
      this.pending.delete(id);
      entry.reject(
        new Error(
          "Desktop disconnected while handling this request. Check the desktop connection; inspect state before retrying mutations.",
        ),
      );
    }
    if (this.sweeper) clearTimeout(this.sweeper);
    this.sweeper = undefined;
    if ([...this.pending.values()].some((entry) => entry.claimed)) {
      // Nothing else wakes the relay once the desktop is gone, so a claim re-checks itself.
      this.sweeper = setTimeout(() => this.failStaleClaims(), CLAIM_SWEEP_MS);
      this.sweeper.unref();
    }
  }
  /**
   * Claims the requests waiting for `owner`. With `waitMs`, an empty claim is held until a request
   * arrives, the wait ends, the caller aborts or authority is revoked; each hold is also a heartbeat.
   * Without it the claim returns at once, as older desktops expect.
   */
  async take(owner = "desktop", options: TakeOptions = {}) {
    this.clock.start();
    this.lastSeen = this.clock.now();
    this.ownerSeen.set(owner, this.lastSeen);
    const waitMs =
      typeof options.waitMs === "number" && Number.isFinite(options.waitMs)
        ? Math.min(Math.max(0, options.waitMs), DESKTOP_TAKE_WAIT_MS)
        : 0;
    const deadline = Date.now() + waitMs;
    const { signal, authorized } = options;
    const cancelled = async () => signal?.aborted === true || !(await (authorized?.() ?? true));
    for (;;) {
      // Read the version before claiming, so a request queued during the claim still wakes the wait.
      const version = this.arrivals.version;
      const requests = await this.claim(owner);
      if (requests.length || Date.now() >= deadline || (await cancelled())) return requests;
      await this.arrivals.wait(deadline, cancelled, version, signal);
    }
  }
  private async claim(owner: string) {
    this.failStaleClaims();
    const requests: Record<string, unknown>[] = [];
    for (const [id, entry] of this.pending)
      if (
        !entry.claimed &&
        (!entry.expectedOwner || entry.expectedOwner === owner) &&
        requests.length < 8
      ) {
        const authorized = await entry.authorized();
        if (this.pending.get(id) !== entry || entry.claimed) continue;
        if (!authorized) {
          clearTimeout(entry.timer);
          this.pending.delete(id);
          entry.reject(new Error("Session authority revoked."));
          continue;
        }
        entry.claimed = owner;
        entry.claimedAt = monotonicNow();
        requests.push(entry.request);
      }
    if (requests.length && !this.sweeper) this.failStaleClaims();
    return requests;
  }
  /** Native owner rechecks after a dialog and immediately before an effect. */
  async authorize(id: string, action: string, owner = "desktop") {
    // Private native policy query; legacy callers retain the one-field reply.
    const base = action.endsWith(PERMISSION_QUERY) ? action.slice(0, -PERMISSION_QUERY.length) : "";
    const permissionQuery = SESSION_FULL_ACCESS_ACTIONS.has(base);
    const requestedAction = permissionQuery ? base : action;
    const entry = this.pending.get(id);
    if (!entry) return { authorized: false };
    const deadline = entry.request.deadline;
    const current = () =>
      this.pending.get(id) === entry &&
      entry.claimed === owner &&
      (entry.request.action === requestedAction ||
        (entry.request.action === "inbox.room.execute" && action === "inbox.room.scope")) &&
      typeof deadline === "number" &&
      deadline > Date.now();
    if (!current() || !(await entry.authorized()) || !current()) return { authorized: false };
    if (!permissionQuery) return { authorized: true };
    const fullAccess = entry.fullAccess ? (await entry.fullAccess()) === true : false;
    if (!current() || !(await entry.authorized()) || !current()) return { authorized: false };
    return { authorized: true, fullAccess };
  }
  async authorizeBackgroundCallback(
    id: string,
    owner: string,
    input: {
      environmentId: string;
      threadId: string;
      operationId: string;
      operationHash: string;
      challenge: string;
    },
  ) {
    const entry = this.pending.get(id);
    const matches = () => {
      if (
        !entry ||
        this.pending.get(id) !== entry ||
        entry.request.threadId !== input.threadId ||
        input.environmentId !== this.environmentId
      )
        return false;
      const payload = entry.request.input as {
        sourceJson?: unknown;
        operationHash?: unknown;
        challenge?: unknown;
      };
      if (
        !payload ||
        typeof payload.sourceJson !== "string" ||
        payload.operationHash !== input.operationHash ||
        payload.challenge !== input.challenge
      )
        return false;
      try {
        const source = JSON.parse(payload.sourceJson) as {
          operationId?: unknown;
          threadId?: unknown;
          environmentId?: unknown;
        };
        return (
          source.operationId === input.operationId &&
          source.threadId === input.threadId &&
          source.environmentId === input.environmentId
        );
      } catch {
        return false;
      }
    };
    return (
      matches() &&
      (await this.authorize(id, "assistant.background.effect", owner)).authorized &&
      matches()
    );
  }
  async finish(id: string, value: unknown, error?: string, owner = "desktop") {
    const entry = this.pending.get(id);
    if (!entry || entry.claimed !== owner)
      throw new Error("Desktop request expired, unknown or owned by another device.");
    const authorized = await entry.authorized();
    if (this.pending.get(id) !== entry || Number(entry.request.deadline) <= Date.now())
      throw new Error("Desktop request expired, unknown or owned by another device.");
    clearTimeout(entry.timer);
    this.pending.delete(id);
    const totalMs = elapsedSince(entry.queuedAt);
    if (CAPTURE_ACTIONS.has(String(entry.request.action)) && totalMs >= SLOW_CAPTURE_MS)
      log.warn("slow privacy capture", {
        action: String(entry.request.action),
        totalMs,
        // Waiting for the desktop to pick the request up, versus the desktop working on it.
        queuedMs: entry.claimedAt === undefined ? totalMs : entry.claimedAt - entry.queuedAt,
        desktopMs: entry.claimedAt === undefined ? 0 : elapsedSince(entry.claimedAt),
        failed: !!error,
      });
    if (!authorized) entry.reject(new Error("Session authority revoked."));
    else if (error?.startsWith(BUSY_PREFIX))
      // The desktop refused before starting, so nothing ran and the caller may retry.
      entry.reject(
        new VoiceToolError("DESKTOP_RELAY_BUSY", error.slice(BUSY_PREFIX.length).trim(), true),
      );
    else if (error) entry.reject(new DesktopRelayAnswerError(error));
    else entry.resolve(value, owner);
    return { accepted: true };
  }
  close() {
    clearTimeout(this.sweeper);
    this.sweeper = undefined;
    this.clock.stop();
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error("Host stopped."));
    }
    this.pending.clear();
  }
}
