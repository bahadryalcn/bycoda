import { nativeRun, type DesktopRunner } from "./desktop-control-runner";
import { desktopCommandController, voiceDesktopSignal } from "./desktop-voice-interruption";
import { CuaDriverClient } from "./cua-driver-client";
import {
  resolveDesktopProviders,
  chatGptState,
  type PreparedDriver,
} from "./desktop-provider-order";
import { createCuaDriverRunner, CUA_DRIVER_UNSUPPORTED_ACTIONS } from "./cua-driver-runner";
import { createChatGptMacRunner } from "./chatgpt-mac-runner";
import {
  createByPilotWindows,
  filterOcrMatches,
  parseByPilotKeys,
  type ByPilotOcrInput,
  type ByPilotWindowsWorker,
} from "./bypilot-windows";
import {
  isRedacted,
  maskFields,
  maskText,
  protectedWindow,
  requireObservable,
} from "./privacy/text";
import { maskingFailed } from "./privacy/frame";
import { createByPilotMacos } from "./bypilot-macos";
import { createByPilotLinux, type LinuxHelper } from "./bypilot-linux";
import { TextRecognitionMissing } from "./linux/screen-privacy";
import { readWindowsInventory } from "./desktop-presence";
export type { DesktopRunner } from "./desktop-control-runner";
import {
  SNAPSHOT_PAGE_DEFAULT_CHARS,
  pageSnapshotText,
  parseSnapshotCursor,
  renderSnapshotTree,
  findResultSchema,
  findFilterArgs,
  parseScreenshotImage,
  observedSnapshotSchema,
} from "./desktop-snapshot-pages";
import {
  AGENT_DESKTOP_UNSUPPORTED_ACTIONS,
  desktopActArgs,
  isPhysicalOnlyDesktopAction,
  PHYSICAL_ONLY_DESKTOP_ACTIONS,
  validateDesktopAct,
} from "./desktop-act-command";
import { DesktopStatusChanges } from "./desktop-status-changes";
import { DesktopSystemPermissions, normalizeDesktopError } from "./desktop-system-permissions";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { z } from "zod";
import type { HostStore } from "../store";
import { desktopOperationAuditId, type DesktopOperationAudit } from "./desktop-control-audit";
import {
  desktopAlwaysAsks,
  isDesktopAppAllowed,
  isPlainDesktopAppName,
  normalizeDesktopConfiguration,
  sameDesktopApp,
} from "./desktop-control-permission";
import { resolveWindowsAppPath } from "./desktop-app-paths";
import { desktopAppIdentity, foldAppName, learnDesktopApps } from "./desktop-app-names";
import { manageByPilotFile, checkClipboardInput, requireClipboardFiles } from "./bypilot-files";
import { DesktopNotDelivered } from "./desktop-not-delivered";
import { OwnerTakeover, type OwnerTakeoverOptions } from "./owner-input";
import { APPEND_POSITION_UNCONFIRMED } from "./rich-text/write";
import { checkOperatorTarget, operatorReadOnly, operatorWindow } from "./operator-target";
import { guardedPointer } from "./rich-text/visual";
import { VoiceToolError } from "../voice/voice-tool-error";
import { isEarlierBundledHelper } from "../../src/shared/model/host-contracts/desktop-helper";
import {
  AGENT_DESKTOP_PROTOCOL,
  AGENT_DESKTOP_UPSTREAM_REF,
  CUA_DRIVER_RELEASE,
  DesktopControlRequestValidationSchema,
  DesktopControlResponseSchema,
  desktopProviderOrder,
  type DesktopControlConfiguration,
  type DesktopDriver,
  type DesktopControlOperation,
  type DesktopControlRequest,
  type DesktopControlResponse,
} from "../../src/shared/model/host-contracts/desktop-control";
import { hasControlCharacters } from "../../src/shared/lib/controlCharacters";
import { isoTimestamp } from "../../src/shared/lib/time/timestamps";

export type DesktopControlPrincipal = { kind: "owner" | "assistant" | "chief"; id: string };
type ByPilotBackend = Pick<
  ByPilotWindowsWorker,
  "windowAction" | "pointerAction" | "openTarget" | "close"
> & {
  listWindows(app?: string, signal?: AbortSignal): ReturnType<ByPilotWindowsWorker["listWindows"]>;
  captureScreen(
    input?: Parameters<ByPilotWindowsWorker["captureScreen"]>[0],
    signal?: AbortSignal,
  ): ReturnType<ByPilotWindowsWorker["captureScreen"]>;
  ocrScreen?(
    input?: ByPilotOcrInput,
    signal?: AbortSignal,
  ): ReturnType<ByPilotWindowsWorker["ocrScreen"]>;
  maskWindowImage?(
    image: Parameters<ByPilotWindowsWorker["maskWindowImage"]>[0],
    signal?: AbortSignal,
  ): ReturnType<ByPilotWindowsWorker["maskWindowImage"]>;
  listMonitors?(signal?: AbortSignal): ReturnType<ByPilotWindowsWorker["listMonitors"]>;
} & Partial<
    Pick<
      ByPilotWindowsWorker,
      | "listApps"
      | "installedApps"
      | "findFiles"
      | "searchFiles"
      | "monitorInventory"
      | "systemAction"
    >
  >;

export interface DesktopControlPorts {
  run?: DesktopRunner;
  /** Test seam for the cua-driver backend; defaults to its MCP stdio adapter. */
  cuaRun?: DesktopRunner;
  /** Test seam for ByPilot's native Windows/macOS engine. */
  byPilot?: ByPilotBackend;
  prepared?: (driver: DesktopDriver) => Promise<PreparedDriver | undefined>;
  /** Watches the owner's Esc and mouse while Computer use works. Absent: nothing is watched. */
  ownerInput?: OwnerTakeoverOptions["createMonitor"];
  chatState?: typeof chatGptState;
  presence?(): Promise<{ locked: boolean; supported: boolean }>;
  authorize?(principal: DesktopControlPrincipal): Promise<boolean>;
  physicalGrant?(
    principal: DesktopControlPrincipal,
    input: { requestId: string; app: string; action: string; ref: string },
  ): Promise<boolean>;
  onChange?(): void;
  /** Internal metadata-only sink; never a tool action or an input authority. */
  onOperation?(event: DesktopOperationAudit): Promise<void>;
  now?(): number;
  /** Test seam; defaults to the Host's platform. */
  platform?: NodeJS.Platform;
}
const envelopeSchema = z.object({
  version: z.literal(AGENT_DESKTOP_PROTOCOL),
  ok: z.boolean(),
  command: z.string(),
  data: z.union([z.record(z.string(), z.unknown()), z.array(z.unknown())]).optional(),
  error: z
    .object({
      code: z.string(),
      message: z.string().optional(),
      platform_detail: z.string().optional(),
      disposition: z.object({ delivery: z.string(), retry: z.string() }).optional(),
    })
    .optional(),
});
type Envelope = z.infer<typeof envelopeSchema>;
type ResolvedDesktop = DesktopControlConfiguration & { useChatGpt?: boolean };
function snapshotHelper({ driver, binaryPath, binarySha256, useChatGpt }: ResolvedDesktop) {
  return { driver, binaryPath, binarySha256, useChatGpt };
}
const stoppedBefore = () =>
  new VoiceToolError("DESKTOP_STOPPED", "A newer Stop cancelled this desktop request.", true);
const ownerCancelled = (preEffect: boolean) =>
  new VoiceToolError(
    "OWNER_CANCELLED",
    "The owner stopped this with Esc. Do not continue; wait for the owner's next request.",
    preEffect,
  );
/** Volume and media keys do not compete with the owner's mouse. Any other input does. */
const competesWithOwner = (input: DesktopControlRequest) =>
  input.op === "window" ||
  (input.op === "pointer" &&
    !(
      input.target === "screen" &&
      input.action === "press" &&
      input.keys &&
      parseByPilotKeys(input.keys).every((key) => /^(?:volume|media)_/.test(key))
    ));
/** Settings, status and Stop itself are not desktop work the owner can interrupt. */
const isDesktopWork = (op: DesktopControlRequest["op"]) =>
  !["status", "configure", "stop", "resume"].includes(op);
/** The native engine knows an app by its identity, not by every name the owner may use. */
const engineApp = (app: string) => desktopAppIdentity(app) ?? app;
/** agent-desktop writes a window handle as "w-7485"; every other part of the Host, the native
 * engine and the voice screen guide use the plain handle. Linux IDs are not handles. */
const plainWindowId = (id: string) => id.replace(/^w-(\d+)$/, "$1");
const APPS_REFRESH_MS = 10 * 60_000;
type Snapshot = {
  id: string;
  app: string;
  pid: number;
  windowId: string;
  refs: Set<string>;
  owner: string;
  configurationVersion: number;
  helper: PreparedDriver & { driver: DesktopDriver; useChatGpt?: boolean };
  createdAt: number;
  complete?: boolean;
  /** Rendered tree for paged reads; absent for find results. */
  text?: string;
};
type Receipt = {
  fingerprint: string;
  operation: DesktopControlOperation;
  audits?: { event: DesktopOperationAudit; delivered: boolean }[];
  auditPending?: boolean;
  auditAttempts?: number;
};

/** Optional CLI adapter. The binary is never installed or downloaded here.
 * Exact app observations mint short-lived ref grants. Only supported scoped
 * commands are constructed; output content is neither logged nor persisted. */
export class HostDesktopControl {
  readonly ready: Promise<void>;
  readonly statusChanges = new DesktopStatusChanges();
  private statusChanged() {
    this.statusChanges.changed();
    this.ports.onChange?.();
  }
  private tail: Promise<unknown> = Promise.resolve();
  private active?: AbortController;
  private currentAction?: { app: string; action: string };
  private halted = false;
  /** The owner pressed Stop, which also turns the switch off: Stop is the cause to report. */
  private stopRequested = false;
  private stopGeneration = 0;
  /** Esc twice cancels the work of this moment and leaves the switch on. */
  private cancelGeneration = 0;
  private readonly cancelScope = new AsyncLocalStorage<number>();
  private readonly takeover?: OwnerTakeover;
  private readonly requestAuthorities = new AsyncLocalStorage<() => boolean | Promise<boolean>>();
  private readonly physicalAuthorities = new AsyncLocalStorage<() => boolean | Promise<boolean>>();
  private readonly sensitiveAuthorities = new AsyncLocalStorage<() => boolean | Promise<boolean>>();
  private closing = false;
  private auditTimer?: ReturnType<typeof setTimeout>;
  private auditDraining?: Promise<boolean>;
  private readonly namespace = `bycoda-${randomUUID()}`;
  private readonly snapshots = new Map<string, Snapshot>();
  private helperState?: { path: string; parent: string; dev: number; ino: number };
  private readonly permissions: DesktopSystemPermissions;
  private readonly cuaClient = new CuaDriverClient();
  private readonly cuaRun: DesktopRunner;
  private readonly macChat?: ReturnType<typeof createChatGptMacRunner>;
  private readonly byPilot: ByPilotBackend;
  private appNames?: { at: number; loaded: Promise<void> };
  private readonly verifiedBinaries = new Map<
    DesktopDriver,
    { identity: string; digest: string }
  >();
  constructor(
    private readonly store: HostStore,
    private readonly ports: DesktopControlPorts = {},
  ) {
    this.permissions = new DesktopSystemPermissions(ports.run ?? nativeRun, () => this.now());
    const targetPlatform = ports.platform ?? process.platform;
    if (ports.ownerInput)
      this.takeover = new OwnerTakeover({
        platform: targetPlatform,
        createMonitor: ports.ownerInput,
        onStop: () => this.cancelWork(),
      });
    this.byPilot =
      ports.byPilot ??
      (targetPlatform === "darwin"
        ? createByPilotMacos({ platform: targetPlatform })
        : targetPlatform === "linux"
          ? createByPilotLinux({ helper: this.linuxHelper })
          : createByPilotWindows({ platform: targetPlatform }));
    if (targetPlatform === "darwin") this.macChat = createChatGptMacRunner(ports.run ?? nativeRun);
    this.cuaRun =
      ports.cuaRun ??
      createCuaDriverRunner(
        this.cuaClient,
        ports.platform,
        undefined,
        readWindowsInventory,
        this.byPilot,
      );
    this.ready = (async () => {
      await store.ready;
      await store.db.scope(() =>
        store.db
          .exec(`CREATE TABLE IF NOT EXISTS desktop_control_configuration(id INTEGER PRIMARY KEY CHECK(id=1),value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS desktop_control_receipts(id TEXT PRIMARY KEY,value TEXT NOT NULL);`),
      );
    })();
    void this.ready.then(() => this.scheduleAuditDrain()).catch(() => undefined);
  }
  private now() {
    return this.ports.now?.() ?? Date.now();
  }
  watchOperator<T>(caller: string, run: (signal: AbortSignal) => Promise<T>) {
    return this.takeover ? this.takeover.batch(caller, run) : run(new AbortController().signal);
  }
  private get platform() {
    return this.ports.platform ?? process.platform;
  }
  private owner(principal: DesktopControlPrincipal) {
    if (principal.kind !== "owner")
      throw new Error("Desktop settings require the owner's direct authority.");
  }
  private cancelWork() {
    this.cancelGeneration++;
    this.active?.abort();
    this.cuaClient.close();
    this.snapshots.clear();
    this.statusChanged();
  }
  private cancelled() {
    const at = this.cancelScope.getStore();
    return at !== undefined && at !== this.cancelGeneration;
  }
  async close() {
    this.closing = true;
    this.statusChanged();
    clearTimeout(this.auditTimer);
    this.auditTimer = undefined;
    this.halted = true;
    this.active?.abort();
    this.takeover?.close();
    await this.tail;
    this.cuaClient.close();
    this.macChat?.close();
    this.byPilot.close();
    await this.auditDraining;
    this.snapshots.clear();
    await this.clearHelperState();
  }
  private async helperStateRoot() {
    if (!this.helperState) {
      const parent = join(dirname(this.store.attachmentDir), "desktop-control-helper");
      await mkdir(parent, { recursive: true, mode: 0o700 });
      const info = await lstat(parent);
      if (!info.isDirectory() || info.isSymbolicLink())
        throw new Error("Desktop helper state must be a private real directory.");
      const canonicalParent = await realpath(parent),
        path = await mkdtemp(join(canonicalParent, `${this.namespace}-`)),
        entry = await lstat(path);
      this.helperState = { path, parent: canonicalParent, dev: entry.dev, ino: entry.ino };
    }
    const owned = this.helperState,
      entry = await lstat(owned.path),
      actual = await realpath(owned.path),
      child = relative(owned.parent, actual);
    if (
      !entry.isDirectory() ||
      entry.isSymbolicLink() ||
      entry.dev !== owned.dev ||
      entry.ino !== owned.ino ||
      actual !== owned.path ||
      child !== basename(owned.path) ||
      !child.startsWith(`${this.namespace}-`)
    )
      throw new Error("The owned desktop helper cache changed.");
    return owned.path;
  }
  private async clearHelperState() {
    if (!this.helperState) return;
    try {
      const path = await this.helperStateRoot();
      await rm(path, { recursive: true, force: false });
    } catch (error) {
      if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT"))
        throw error;
    }
    this.helperState = undefined;
  }
  private scheduleAuditDrain(delay = 0) {
    if (this.closing || this.auditTimer || !this.ports.onOperation) return;
    this.auditTimer = this.store.db.outsideScope(() =>
      setTimeout(() => {
        this.auditTimer = undefined;
        void this.drainOperationAudits()
          .then((pending) => {
            if (pending) this.scheduleAuditDrain(60000);
          })
          .catch(() => this.scheduleAuditDrain(60000));
      }, delay),
    );
    this.auditTimer.unref?.();
  }
  /** Retry audit delivery only; this never replays an app effect. */
  drainOperationAudits(): Promise<boolean> {
    if (this.auditDraining) return this.auditDraining;
    const drain = this.store.db.outsideScope(async () => {
      await this.ready;
      if (!this.ports.onOperation) return false;
      const rows = await this.store.db
        .prepare(
          "SELECT id,value FROM desktop_control_receipts WHERE json_extract(value,'$.auditPending')=1 ORDER BY coalesce(json_extract(value,'$.auditAttempts'),0),rowid LIMIT 50",
        )
        .all();
      let pending = rows.length === 50;
      for (const row of rows) {
        const receipt = JSON.parse(row.value) as Receipt;
        for (const item of receipt.audits ?? [])
          if (!item.delivered) {
            try {
              await this.ports.onOperation(structuredClone(item.event));
              await this.store.transaction(async () => {
                const live = await this.store.db
                  .prepare("SELECT value FROM desktop_control_receipts WHERE id=?")
                  .get(row.id);
                if (!live) return;
                const latest = JSON.parse(live.value) as Receipt;
                for (const audit of latest.audits ?? [])
                  if (audit.event.id === item.event.id) audit.delivered = true;
                latest.auditPending = latest.audits?.some((audit) => !audit.delivered) ?? false;
                await this.store.db
                  .prepare("UPDATE desktop_control_receipts SET value=? WHERE id=?")
                  .run(JSON.stringify(latest), row.id);
              }, "critical");
            } catch {
              pending = true;
            }
          }
        await this.store.transaction(async () => {
          const live = await this.store.db
            .prepare("SELECT value FROM desktop_control_receipts WHERE id=?")
            .get(row.id);
          if (!live) return;
          const latest = JSON.parse(live.value) as Receipt;
          latest.auditAttempts = (latest.auditAttempts ?? 0) + 1;
          await this.store.db
            .prepare("UPDATE desktop_control_receipts SET value=? WHERE id=?")
            .run(JSON.stringify(latest), row.id);
        }, "critical");
      }
      return pending;
    });
    this.auditDraining = drain.finally(() => {
      this.auditDraining = undefined;
    });
    return this.auditDraining;
  }
  /** Cheap owner-only indicator data: no binary hashing, helper command or app contents. */
  async indicatorStatus(
    principal: DesktopControlPrincipal,
    authorized: () => boolean | Promise<boolean>,
  ) {
    this.owner(principal);
    if (!principal.id || principal.id.length > 200)
      throw new Error("A captured desktop principal is required.");
    return this.requestAuthorities.run(authorized, async () => {
      await this.ready;
      if (this.closing) throw new Error("Desktop control is closing.");
      await this.authorize(principal);
      const configuration = await this.configuration();
      const status = {
        enabled: configuration.enabled,
        active: !!this.active,
        stopped: this.halted,
        ...(this.currentAction ? { currentAction: { ...this.currentAction } } : {}),
      };
      await this.authorize(principal);
      return status;
    });
  }
  async request(
    raw: unknown,
    principal: DesktopControlPrincipal,
    authorized?: () => boolean | Promise<boolean>,
    physicalAuthorized?: () => boolean | Promise<boolean>,
    sensitiveAuthorized?: () => boolean | Promise<boolean>,
  ): Promise<DesktopControlResponse> {
    if (
      !principal ||
      !["owner", "assistant", "chief"].includes(principal.kind) ||
      !principal.id ||
      principal.id.length > 200
    )
      throw new Error("A captured desktop principal is required.");
    const input = DesktopControlRequestValidationSchema.parse(raw);
    if (input.op === "stop") {
      this.owner(principal);
      this.stopGeneration++;
      this.halted = true;
      this.stopRequested = true;
      this.active?.abort();
      this.cuaClient.close();
      this.statusChanged();
      this.snapshots.clear();
    }
    if (input.op === "configure" && !input.configuration.enabled) {
      this.owner(principal);
      this.stopGeneration++;
      this.halted = true;
      this.active?.abort();
      this.statusChanged();
    }
    const generation = this.stopGeneration;
    const work = isDesktopWork(input.op);
    if (work && this.takeover?.takeRefusal(principal.id)) throw ownerCancelled(true);
    const execute = async () => {
      await this.ready;
      voiceDesktopSignal()?.throwIfAborted();
      if (this.closing) throw new Error("Desktop control is closing.");
      await this.authorize(principal);
      if (generation !== this.stopGeneration && input.op !== "stop" && input.op !== "status")
        throw stoppedBefore();
      if (this.cancelled()) throw ownerCancelled(true);
      const response = await this.dispatch(input, principal, generation);
      try {
        await this.authorize(principal);
      } catch (error) {
        if (!(error instanceof VoiceToolError) || !response.operation) throw error;
        // The screen locked during the effect, as a lock request makes it: the caller keeps its
        // receipt and nothing else.
        if (error.code === "SCREEN_LOCKED" || error.code === "PRESENCE_UNKNOWN")
          return { operation: response.operation };
        throw new VoiceToolError(error.code, error.message, false);
      }
      const cancelled = this.cancelled();
      if (
        cancelled ||
        (generation !== this.stopGeneration && input.op !== "stop" && input.op !== "status")
      ) {
        if (
          [
            "act",
            "launch",
            "clipboard",
            "window",
            "pointer",
            "open",
            "system",
            "files.manage",
          ].includes(input.op) &&
          response.operation
        )
          return { operation: response.operation };
        if (cancelled) throw ownerCancelled(false);
        throw new VoiceToolError(
          "DESKTOP_STOPPED",
          "A newer Stop cancelled this desktop request.",
          false,
        );
      }
      if (response.clipboard && !(await this.sensitiveAuthorities.getStore()?.()))
        return { operation: response.operation };
      DesktopControlResponseSchema.parse(response);
      if (input.op !== "status") this.statusChanged();
      return response;
    };
    const watched = async () => {
      const { takeover } = this;
      if (!work || operatorReadOnly.getStore() || !takeover || !(await this.enabledForSession()))
        return execute();
      const reported = (code?: string) => {
        if (code?.toUpperCase() === "OWNER_CANCELLED") takeover.takeRefusal(principal.id);
      };
      return takeover.watch(principal.id, execute).then(
        (response) => {
          reported(response.operation?.errorCode);
          return response;
        },
        (error: unknown) => {
          reported(error instanceof VoiceToolError ? error.code : undefined);
          throw error;
        },
      );
    };
    const cancelGeneration = work ? this.cancelGeneration : undefined;
    const cancellable = () =>
      cancelGeneration === undefined ? execute() : this.cancelScope.run(cancelGeneration, watched);
    const scoped = () =>
      this.requestAuthorities.run(authorized ?? (() => true), () =>
        this.physicalAuthorities.run(physicalAuthorized ?? (() => false), () =>
          this.sensitiveAuthorities.run(sensitiveAuthorized ?? (() => false), cancellable),
        ),
      );
    // A status read must remain observable while a helper effect is in flight.
    const run = input.op === "status" ? scoped() : this.tail.then(scoped);
    if (input.op !== "status") this.tail = run.catch(() => undefined);
    return run;
  }
  async actReceipt(
    input: Extract<
      DesktopControlRequest,
      { op: "act" | "files.manage" | "pointer" | "open" | "window" | "system" }
    >,
    principal: DesktopControlPrincipal,
    authorized: () => boolean | Promise<boolean>,
  ) {
    await this.ready;
    return this.requestAuthorities.run(authorized, async () => {
      await this.authorize(principal);
      const receipt = await this.readReceipt(`${principal.id}:${input.requestId}`, input);
      await this.authorize(principal);
      return receipt;
    });
  }

  private async readReceipt(receiptId: string, input: DesktopControlRequest) {
    const previous = await this.store.db
      .prepare("SELECT value FROM desktop_control_receipts WHERE id=?")
      .get(receiptId);
    if (!previous) return undefined;
    const receipt = JSON.parse(previous.value) as Receipt;
    if (receipt.fingerprint !== createHash("sha256").update(JSON.stringify(input)).digest("hex"))
      throw new Error("A desktop retry must preserve the original request.");
    this.scheduleAuditDrain();
    return receipt.operation;
  }

  private async authorize(principal: DesktopControlPrincipal) {
    if (!((await this.requestAuthorities.getStore()?.()) ?? true))
      throw new Error("Desktop request authority was revoked.");
    await this.store.db.checkAuthorization();
    if (this.ports.authorize && !(await this.ports.authorize(principal)))
      throw new Error("Desktop control authority was revoked.");
  }
  private async configuration() {
    const row = await this.store.db.readScope(() =>
      this.store.db.prepare("SELECT value FROM desktop_control_configuration WHERE id=1").get(),
    );
    const config = normalizeDesktopConfiguration(row ? JSON.parse(row.value) : {});
    // A Windows driver path imported on a different OS must never run as another helper.
    if (this.nativeOnly && config.driver === "cua-driver")
      return {
        ...config,
        driver: "agent-desktop" as const,
        binaryPath: "",
        binarySha256: "",
        enabled: false,
      };
    return config;
  }
  /** An update removes the runtime folder a bundled helper was chosen from. Use the same helper
   * from the running version instead of failing until the owner reopens settings. */
  private async currentHelper(config: DesktopControlConfiguration) {
    if (!config.binaryPath || !this.ports.prepared) return config;
    const missing = await stat(config.binaryPath).then(
      () => false,
      (error: NodeJS.ErrnoException) => error.code === "ENOENT",
    );
    if (!missing) return config;
    const helper = await this.ports.prepared(config.driver).catch(() => undefined);
    if (!helper || !isEarlierBundledHelper(config.binaryPath, helper.binaryPath)) return config;
    return { ...config, binaryPath: helper.binaryPath, binarySha256: helper.binarySha256 };
  }
  private chatState() {
    return (this.ports.chatState ?? chatGptState)().catch(() => "unavailable" as const);
  }
  private get nativeOnly() {
    return this.platform === "darwin" || this.platform === "linux";
  }
  /** Reports the owner switch without launching the helper or asking for permission. */
  async enabledForSession(): Promise<boolean> {
    await this.ready;
    return !this.closing && !this.halted && (await this.configuration()).enabled;
  }

  /** Why no computer work can run now, so the owner is not asked about work that cannot start. */
  async refusal() {
    await this.ready;
    return this.unavailable(await this.configuration());
  }
  /** Owner-set permission mode for the conversation gate; never writable through this call. */
  async permission() {
    await this.ready;
    const { permissionMode } = await this.configuration();
    return { mode: permissionMode };
  }
  /** Whether the conversation gate must ask the owner before this app is used. */
  async appAllowed(app: string) {
    await this.ready;
    const configuration = await this.configuration();
    if (configuration.enabled && !configuration.allowAllApps) await this.learnApps();
    return isDesktopAppAllowed(configuration, app, this.platform);
  }
  /** Remembers an app after the owner's exact native approval, which the conversation gate
   * holds. Never a model tool. Live snapshots stay valid: adding an app revokes nothing. */
  async allowApp(app: string) {
    await this.ready;
    if (!isPlainDesktopAppName(app))
      throw new Error("Desktop app names must be plain non-option names.");
    await this.store.transaction(async () => {
      const current = await this.configuration();
      if (isDesktopAppAllowed(current, app, this.platform)) return;
      if (current.allowedApps.length >= 50)
        throw new Error(
          "The approved app list is full. Remove an app in Computer use settings first.",
        );
      const next = {
        ...current,
        allowedApps: [...current.allowedApps, app],
        version: current.version + 1,
      };
      await this.store.db
        .prepare(
          "INSERT INTO desktop_control_configuration(id,value) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value",
        )
        .run(JSON.stringify(next));
      for (const snapshot of this.snapshots.values())
        if (snapshot.configurationVersion === current.version)
          snapshot.configurationVersion = next.version;
    }, "critical");
    this.statusChanged();
  }
  private async binary(configuration: DesktopControlConfiguration) {
    if (
      !configuration.binaryPath ||
      !isAbsolute(configuration.binaryPath) ||
      !/^[a-f0-9]{64}$/i.test(configuration.binarySha256)
    )
      throw new VoiceToolError(
        "DESKTOP_HELPER_CHANGED",
        "A verified native desktop helper is not configured.",
        true,
      );
    const details = await stat(configuration.binaryPath).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      throw new VoiceToolError(
        "DESKTOP_HELPER_MISSING",
        "The configured desktop helper file is missing.",
        true,
      );
    });
    if (!details.isFile() || details.size > 100 * 1024 * 1024)
      throw new VoiceToolError(
        "DESKTOP_HELPER_CHANGED",
        "The desktop helper is not a supported native binary.",
        true,
      );
    // Rehash only when the file identity changes; a rewrite always moves ctime.
    const identity = JSON.stringify([
      configuration.binaryPath,
      details.size,
      details.mtimeMs,
      details.ctimeMs,
      details.ino,
    ]);
    const verified = this.verifiedBinaries.get(configuration.driver);
    const digest =
      verified?.identity === identity
        ? verified.digest
        : createHash("sha256")
            .update(await readFile(configuration.binaryPath))
            .digest("hex");
    this.verifiedBinaries.set(configuration.driver, { identity, digest });
    if (digest !== configuration.binarySha256.toLowerCase())
      throw new VoiceToolError(
        "DESKTOP_HELPER_CHECKSUM",
        "The desktop helper's checksum changed. Verify its installation before enabling it.",
        true,
      );
    return configuration.binaryPath;
  }
  private unavailable(configuration: DesktopControlConfiguration) {
    if (this.stopRequested)
      return new VoiceToolError("DESKTOP_STOPPED", "Computer use was stopped.", true);
    if (!configuration.enabled)
      return new VoiceToolError("DESKTOP_DISABLED", "Computer use is off.", true);
    return this.halted
      ? new VoiceToolError("DESKTOP_STOPPED", "Computer use was stopped.", true)
      : undefined;
  }
  /** With computer use off no app is approved, so the switch is the cause to name. */
  private appNotApproved(configuration: DesktopControlConfiguration) {
    return (
      this.unavailable(configuration) ??
      new VoiceToolError(
        "APP_NOT_APPROVED",
        "The owner has not approved this app for computer use.",
        true,
      )
    );
  }
  private async available(
    configuration: DesktopControlConfiguration,
    principal: DesktopControlPrincipal,
  ) {
    const unavailable = this.unavailable(configuration);
    if (unavailable) throw unavailable;
    if (this.cancelled()) throw ownerCancelled(true);
    await this.authorize(principal);
    const presence = await this.ports.presence?.();
    if (!presence?.supported)
      throw new VoiceToolError(
        "PRESENCE_UNKNOWN",
        "An unlocked desktop could not be confirmed; no observation or input was dispatched.",
        true,
      );
    if (presence.locked)
      throw new VoiceToolError(
        "SCREEN_LOCKED",
        "The screen is locked; no observation or input was dispatched.",
        true,
      );
    await this.binary(configuration);
    voiceDesktopSignal()?.throwIfAborted();
    if (this.halted) throw new VoiceToolError("DESKTOP_STOPPED", "Computer use was stopped.", true);
    if (this.cancelled()) throw ownerCancelled(true);
    if (this.closing) throw new Error("Desktop control is closing.");
  }
  /** The pinned CLI has no --no-trace flag. Tracing is opt-in through a --trace path or a stored
   * session manifest. A private state root and fresh namespace prevent inheriting another agent's
   * trace-enabled session. */
  private helperEnv(stateRoot: string) {
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) => !/^AGENT_DESKTOP_/i.test(key) && key.toUpperCase() !== "RUST_LOG",
      ),
    ) as NodeJS.ProcessEnv;
    env.AGENT_DESKTOP_HOME = stateRoot;
    env.AGENT_DESKTOP_SESSION = this.namespace;
    return env;
  }
  /** ByPilot on Linux works through the same verified helper. Each caller has already passed
   * `available`, and an effect is confirmed again by its own authority. */
  private readonly linuxHelper: LinuxHelper = async (args, options = {}) => {
    const signal = options.signal ?? this.active?.signal ?? voiceDesktopSignal();
    signal?.throwIfAborted();
    const configuration = await this.currentHelper(await this.configuration());
    await this.binary(configuration);
    signal?.throwIfAborted();
    const env = this.helperEnv(await this.helperStateRoot());
    signal?.throwIfAborted();
    const result = await (this.ports.run ?? nativeRun)(
      configuration.binaryPath,
      ["--session", this.namespace, ...args],
      {
        signal: signal ?? new AbortController().signal,
        timeoutMs: options.timeoutMs ?? 15000,
        maxBuffer: options.maxBuffer ?? 1024 * 1024,
        env,
      },
    );
    const { ok, data, error } = envelopeSchema.parse(JSON.parse(result.stdout));
    return { ok, data, error };
  };
  /** Links a cancellable ByPilot read to Stop/disable without displacing an active effect. */
  private async withReadLifetime<T>(
    generation: number | undefined,
    work: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    if (
      this.closing ||
      this.halted ||
      (generation !== undefined && generation !== this.stopGeneration)
    )
      throw stoppedBefore();
    if (this.cancelled()) throw ownerCancelled(true);
    const controller = desktopCommandController();
    const outer = this.active;
    const ownsActive = !outer;
    const forward = () => controller.abort();
    if (ownsActive) {
      this.active = controller;
      this.statusChanged();
    } else if (outer.signal.aborted) {
      controller.abort();
    } else {
      outer.signal.addEventListener("abort", forward, { once: true });
    }
    try {
      if (
        this.closing ||
        this.halted ||
        (generation !== undefined && generation !== this.stopGeneration)
      )
        throw stoppedBefore();
      controller.signal.throwIfAborted();
      return await work(controller.signal);
    } catch (error) {
      if (this.halted || (generation !== undefined && generation !== this.stopGeneration))
        throw new VoiceToolError(
          "DESKTOP_STOPPED",
          "A newer Stop cancelled this desktop request.",
          false,
        );
      throw error;
    } finally {
      outer?.signal.removeEventListener("abort", forward);
      if (ownsActive && this.active === controller) {
        this.active = undefined;
        this.statusChanged();
      }
    }
  }
  private async invoke(
    configuration: DesktopControlConfiguration,
    args: string[],
    principal: DesktopControlPrincipal,
    ownedEffectOutcome = false,
  ): Promise<Envelope> {
    await this.available(configuration, principal);
    // Upstream refs contain accessibility names/values. Keep them in this
    // instance's temporary cache, then retire it after Stop/close settles work.
    const stateRoot = await this.helperStateRoot();
    await this.available(configuration, principal);
    const env = this.helperEnv(stateRoot);
    const controller = desktopCommandController();
    this.active = controller;
    this.statusChanged();
    try {
      if (args[0].startsWith("clipboard-") && !(await this.sensitiveAuthorities.getStore()?.()))
        throw new Error("Clipboard approval expired before dispatch.");
      const run =
        configuration.driver === "cua-driver"
          ? this.cuaRun
          : (this.macChat ?? this.ports.run ?? nativeRun);
      const result = await run(configuration.binaryPath, ["--session", this.namespace, ...args], {
        signal: controller.signal,
        useChatGpt: (configuration as ResolvedDesktop).useChatGpt,
        timeoutMs:
          args[0] === "--headed" &&
          (configuration as ResolvedDesktop).useChatGpt &&
          ["type", "press", "click"].includes(args[1])
            ? 45000
            : 15000,
        checkInput: async () => {
          await this.available(configuration, principal);
          if (!(await this.physicalAuthorities.getStore()?.()))
            throw new Error("Physical input approval expired.");
        },
        maxBuffer: args[0] === "screenshot" ? 6 * 1024 * 1024 : 1024 * 1024,
        env,
      });
      if (controller.signal.aborted || this.halted || this.closing)
        throw new Error("Desktop command was cancelled; its delivery is unknown.");
      // Owned action outcomes are journaled even after revocation. Request disclosure
      // still rechecks authority; observations never enter this bookkeeping exception.
      if (!ownedEffectOutcome) await this.authorize(principal);
      if (
        Buffer.byteLength(result.stdout, "utf8") >
        (args[0] === "screenshot" ? 6 * 1024 * 1024 : 1024 * 1024)
      )
        throw new Error("Desktop observation exceeded its bounded output limit.");
      const output = envelopeSchema.parse(JSON.parse(result.stdout));
      if (output.command !== args[args[0] === "--headed" ? 1 : 0])
        throw new Error("Desktop helper command identity did not match the request.");
      if (result.exitCode !== 0 && output.ok)
        throw new Error("Desktop helper exit status contradicted its result.");
      if (!output.ok && output.error) output.error = normalizeDesktopError(output.error);
      return output;
    } finally {
      if (this.active === controller) {
        this.active = undefined;
        this.statusChanged();
      }
    }
  }
  /** A read can miss its deadline while the desktop is changing, so one more try is worth it. */
  private async read(
    configuration: DesktopControlConfiguration,
    args: string[],
    principal: DesktopControlPrincipal,
  ) {
    const first = await this.invoke(configuration, args, principal);
    return first.error?.code === "TIMEOUT" ? this.invoke(configuration, args, principal) : first;
  }
  private helperWindowId(configuration: DesktopControlConfiguration, id: string) {
    return configuration.driver !== "cua-driver" && /^\d+$/.test(id) ? `w-${id}` : id;
  }
  /** The name the helper starts an app by. Linux entries share a program, such as the parts of an
   * office suite, and the helper reads only their English names, so the entry file decides. */
  private async launchName(app: string) {
    if (this.platform === "darwin") return engineApp(app);
    if (this.platform !== "linux") return app;
    const entries = (await this.byPilot.installedApps?.().catch(() => undefined)) ?? [];
    const wanted = foldAppName(app);
    const named = entries.filter((entry) =>
      [entry.name, ...(entry.aliases ?? [])].some((name) => foldAppName(name) === wanted),
    );
    return (named.length === 1 && named[0].path) || app;
  }
  /** Learns the names of the installed apps once, then again in the background. Without them an
   * app is matched only by the name the caller used. */
  private async learnApps() {
    const installed = this.byPilot.installedApps;
    if (!installed) return;
    const age = this.appNames ? this.now() - this.appNames.at : Infinity;
    if (age < APPS_REFRESH_MS) return this.appNames!.loaded;
    const first = !this.appNames;
    const loaded = installed.call(this.byPilot).then(learnDesktopApps, () => undefined);
    this.appNames = { at: this.now(), loaded };
    if (first) await loaded;
  }
  /** Names a macOS grant as the cause of a failed observation only when the probe reports it
   * denied; a generic helper refusal proves nothing about permissions. */
  private async permissionDenied(
    configuration: DesktopControlConfiguration,
    grant: "accessibility" | "screenRecording",
  ) {
    if (this.platform !== "darwin") return undefined;
    const report = await this.permissions.read(
      configuration.binaryPath,
      configuration.binarySha256,
    );
    if (report[grant] !== "denied") return undefined;
    return grant === "accessibility"
      ? new VoiceToolError("ACCESSIBILITY_DENIED", "macOS denied Accessibility.", true)
      : new VoiceToolError("SCREEN_RECORDING_DENIED", "macOS denied Screen Recording.", true);
  }
  /** A ByPilot screen read, with a denied Screen Recording grant named as its cause. */
  private async screenRead<T>(configuration: DesktopControlConfiguration, read: () => Promise<T>) {
    try {
      return await read();
    } catch (error) {
      throw (await this.permissionDenied(configuration, "screenRecording")) ?? error;
    }
  }
  private async readOcr(
    configuration: DesktopControlConfiguration,
    input: ByPilotOcrInput,
    generation?: number,
  ) {
    if (!this.byPilot.ocrScreen) throw maskingFailed();
    const pin = operatorWindow.getStore();
    const target = {
      ...input,
      ...(input.app ? { app: engineApp(input.app) } : {}),
      ...(pin ? { pid: pin.pid } : {}),
    };
    const ocr = await this.screenRead(configuration, () =>
      this.withReadLifetime(generation, (signal) => this.byPilot.ocrScreen!(target, signal)),
    );
    // A backend may have already filtered words. Never trust a raw hit as evidence
    // of a match, including a fragment of a credential visible only in fullText.
    // The backend already checked whole lines. Its words repeat them, so joining the boxes
    // again would invent numbers that are not on the screen.
    const fullText = maskText(ocr.fullText);
    const safe = ocr.matches
      .map((box) => ({ ...box, text: maskText(box.text) }))
      .filter(
        (box) =>
          (!input.query || !isRedacted(box.text)) &&
          (fullText === ocr.fullText || fullText.includes(box.text)),
      );
    return { ...ocr, fullText, matches: filterOcrMatches(safe, input.query) };
  }
  private async requireData(
    configuration: DesktopControlConfiguration,
    envelope: Envelope,
    grant: "accessibility" | "screenRecording" = "accessibility",
  ) {
    if (!envelope.ok || !envelope.data)
      throw (
        (await this.permissionDenied(configuration, grant)) ??
        new Error(
          envelope.error?.code === "target-elevated"
            ? envelope.error.message
            : envelope.error?.code === "TIMEOUT"
              ? "This app did not describe its window in time. Read it with OCR or a screenshot instead."
              : `Desktop helper refused observation (${envelope.error?.code ?? "unknown"}).`,
        )
      );
    return z.record(z.string(), z.unknown()).parse(envelope.data);
  }
  private async windows(
    configuration: DesktopControlConfiguration,
    app: string,
    principal: DesktopControlPrincipal,
    pids?: readonly number[],
    targetId?: string,
  ) {
    const envelope = await this.read(
      configuration,
      ["list-windows", `--app=${engineApp(app)}`, "--timeout-ms", "5000"],
      principal,
    );
    if (!envelope.ok)
      throw (
        (await this.permissionDenied(configuration, "accessibility")) ??
        new Error("Desktop window inventory is unavailable.")
      );
    const windows = z
      .array(
        z.object({
          id: z.string().min(1).max(200),
          title: z.string().max(4000),
          app_name: z.string().max(200),
          pid: z.number().int().positive(),
          is_focused: z.boolean().optional(),
        }),
      )
      .max(200)
      .parse(envelope.data);
    if (
      windows.some(
        (window) =>
          !sameDesktopApp(window.app_name, app, this.platform) ||
          (pids && configuration.driver !== "cua-driver" && !pids.includes(window.pid)),
      )
    )
      throw new Error("Desktop inventory contained a foreign application process.");
    return windows.flatMap((window) => {
      const id = plainWindowId(window.id);
      if (targetId === id) requireObservable(window.app_name, window.title);
      if (protectedWindow(window.app_name, window.title)) return [];
      return [
        {
          id,
          title: maskText(window.title),
          app: window.app_name,
          pid: window.pid,
          ...(window.is_focused ? { foreground: true } : {}),
        },
      ];
    });
  }
  private async window(
    configuration: DesktopControlConfiguration,
    app: string,
    windowId: string,
    principal: DesktopControlPrincipal,
    pid: number,
  ) {
    if (
      !(await this.windows(configuration, app, principal, [pid], windowId)).some(
        (window) => window.id === windowId && window.pid === pid,
      )
    )
      throw new VoiceToolError(
        "WINDOW_GONE",
        "The selected desktop window is unavailable or changed.",
        true,
      );
    if (
      configuration.driver !== "cua-driver" &&
      !(await this.appPids(configuration, app, principal)).includes(pid)
    )
      throw new VoiceToolError(
        "WINDOW_GONE",
        "The selected desktop application process changed.",
        true,
      );
  }
  private async appProcess(
    configuration: DesktopControlConfiguration,
    app: string,
    principal: DesktopControlPrincipal,
    windowId?: string,
  ) {
    if (!isDesktopAppAllowed(configuration, app, this.platform))
      throw this.appNotApproved(configuration);
    const pids =
      windowId && configuration.driver === "cua-driver"
        ? undefined
        : await this.appPids(configuration, app, principal);
    if (pids?.length === 1) return pids[0];
    if (pids && !pids.length)
      throw new VoiceToolError(
        "APP_NOT_RUNNING",
        "This app is not running. Launch it first, then observe its window.",
        true,
      );
    if (windowId) {
      const windows = await this.windows(configuration, app, principal, pids, windowId);
      const matches = windows.filter((window) => window.id === windowId);
      if (matches.length !== 1)
        throw new VoiceToolError(
          "WINDOW_GONE",
          "The selected desktop window is unavailable or ambiguous.",
          true,
        );
      return matches[0].pid;
    }
    throw new Error(
      "This app is ambiguous: several copies are running. List its windows and pass the exact windowId.",
    );
  }
  private async appPids(
    configuration: DesktopControlConfiguration,
    app: string,
    principal: DesktopControlPrincipal,
  ) {
    const envelope = await this.read(
      configuration,
      ["list-apps", "--app", engineApp(app), "--timeout-ms", "4000"],
      principal,
    );
    // The app inventory can stay unstable while apps start; the window list still answers.
    if (envelope.error?.code === "TIMEOUT" && this.supportsByPilot) {
      const windows = await this.withReadLifetime(undefined, (signal) =>
        this.byPilot.listWindows(undefined, signal),
      );
      const pids = windows
        .filter((window) => sameDesktopApp(window.app, app, this.platform))
        .map((window) => window.pid);
      if (pids.length) return [...new Set(pids)];
    }
    const data = await this.requireData(configuration, envelope);
    return z
      .array(z.object({ name: z.string(), pid: z.number().int().positive() }))
      .parse(data.apps)
      .filter((item) => sameDesktopApp(item.name, app, this.platform))
      .map((item) => item.pid);
  }
  /** Identify an existing window before launching. The Cua Driver inventory is window-based. */
  private async runningWindowsApp(
    configuration: DesktopControlConfiguration,
    app: string,
    principal: DesktopControlPrincipal,
  ) {
    if (configuration.driver === "cua-driver") {
      const result = await this.invoke(
        configuration,
        ["list-windows", `--app=${engineApp(app)}`],
        principal,
      );
      if (!result.ok) throw new Error("Desktop window inventory is unavailable.");
      return z
        .array(z.object({ app_name: z.string() }))
        .parse(result.data)
        .some((window) => sameDesktopApp(window.app_name, app, this.platform));
    }
    // A failed inventory throws: the caller refuses instead of launching a second copy.
    return (await this.appPids(configuration, app, principal)).length > 0;
  }
  /** Journal one non-ref operation before any effect. Sensitive results remain
   * volatile: a retry returns only the durable receipt, never clipboard bytes. */
  private async journalCommand(
    input: Extract<DesktopControlRequest, { op: "launch" | "clipboard" }>,
    configuration: DesktopControlConfiguration,
    principal: DesktopControlPrincipal,
  ): Promise<DesktopControlResponse> {
    const receiptId = `${principal.id}:${input.requestId}`;
    const fingerprint = createHash("sha256").update(JSON.stringify(input)).digest("hex");
    const previous = await this.readReceipt(receiptId, input);
    if (previous) return { operation: previous };
    if (input.op === "launch") {
      if (
        !isPlainDesktopAppName(input.app) ||
        !isDesktopAppAllowed(configuration, input.app, this.platform)
      )
        throw this.appNotApproved(configuration);
    } else {
      checkClipboardInput(input, this.platform);
      if (!(await this.sensitiveAuthorities.getStore()?.()))
        throw new Error("Clipboard access requires exact native owner approval.");
    }
    await this.available(configuration, principal);
    const app = input.op === "launch" ? input.app : "Global clipboard";
    const action = input.op === "launch" ? "launch" : (`clipboard-${input.action}` as const);
    let operation: DesktopControlOperation = {
      requestId: input.requestId,
      state: "unknown",
      ok: false,
      delivery: "unknown",
      retry: "unknown",
    };
    const audit = (value: DesktopControlOperation): DesktopOperationAudit => ({
      id: desktopOperationAuditId(principal, input.requestId, value.state),
      at: this.now(),
      principal: { ...principal },
      app,
      action,
      headed: false,
      permissionMode: configuration.permissionMode,
      operation: {
        requestId: value.requestId,
        state: value.state,
        ok: value.ok,
        delivery: value.delivery,
        retry: value.retry,
      },
    });
    const receipt: Receipt = {
      fingerprint,
      operation,
      audits: [{ event: audit(operation), delivered: false }],
      auditPending: true,
    };
    await this.store.transaction(
      () =>
        this.store.db
          .prepare("INSERT INTO desktop_control_receipts(id,value) VALUES(?,?)")
          .run(receiptId, JSON.stringify(receipt)),
      "critical",
    );
    // The owner expects an opened app in front of them, and some apps present a window only then.
    const forward = this.nativeOnly && configuration.allowPhysicalInput;
    const launch = ["launch", "--timeout", "10000", ...(forward ? ["--activate"] : []), "--"];
    let args =
      input.op === "launch"
        ? [...launch, await this.launchName(input.app)]
        : input.action === "get"
          ? ["clipboard-get", "--format", "text"]
          : input.action === "set"
            ? ["clipboard-set", "--", input.text!]
            : input.action === "set-files"
              ? ["clipboard-set", ...input.paths!.map((path) => `--file-url=${path}`)]
              : input.action === "set-image"
                ? ["clipboard-set", `--image=${input.paths![0]}`]
                : ["clipboard-clear"];
    this.currentAction = { app, action };
    this.statusChanged();
    try {
      // Authority may change while the critical journal write is pending.
      if (input.op === "clipboard" && !(await this.sensitiveAuthorities.getStore()?.()))
        throw new Error("Clipboard approval expired before dispatch.");
      let envelope: Envelope | undefined;
      if (input.op === "clipboard" && input.paths)
        envelope = await requireClipboardFiles(input.paths).then(
          () => undefined,
          (error: Error) => ({
            version: AGENT_DESKTOP_PROTOCOL,
            ok: false,
            command: "clipboard-set",
            error: {
              code: "file_unavailable",
              message: error.message,
              disposition: { delivery: "not_delivered" as const, retry: "safe" as const },
            },
          }),
        );
      let windowReused = false;
      if (input.op === "launch" && this.platform === "win32") {
        const running = await this.runningWindowsApp(configuration, input.app, principal).catch(
          () => undefined,
        );
        if (running === undefined) {
          envelope = {
            version: AGENT_DESKTOP_PROTOCOL,
            ok: false,
            command: "launch",
            error: {
              code: "window_inventory_unavailable",
              message: "Could not verify whether this app already has an open window.",
              disposition: { delivery: "not_delivered", retry: "safe" },
            },
          };
        } else if (running) {
          windowReused = true;
          envelope = {
            version: AGENT_DESKTOP_PROTOCOL,
            ok: true,
            command: "launch",
            data: { disposition: { delivery: "not_delivered", retry: "safe" } },
          };
        } else {
          const path = await resolveWindowsAppPath(
            engineApp(input.app),
            this.ports.run ?? nativeRun,
          );
          if (path) args = [...launch, path];
        }
      }
      envelope ??= await this.invoke(configuration, args, principal, true);
      const report = envelope.ok ? envelope.data : envelope.error;
      const disposition = z
        .object({
          delivery: DesktopControlOperationSchemaDelivery,
          retry: z.enum(["unknown", "safe", "unsafe"]),
        })
        .safeParse(report && !Array.isArray(report) ? report.disposition : undefined);
      // The helper answers a launch with the process it saw running, not with a disposition.
      const launched =
        input.op === "launch" && envelope.ok && !disposition.success
          ? launchedAppSchema.safeParse(envelope.data).data
          : undefined;
      operation = {
        requestId: input.requestId,
        state: "settled",
        ok: envelope.ok,
        delivery: disposition.success
          ? disposition.data.delivery
          : launched
            ? "delivered_verified"
            : "unknown",
        retry: disposition.success ? disposition.data.retry : launched ? "unsafe" : "unknown",
        ...(windowReused ? { outcome: "window_reused" as const } : {}),
        ...(envelope.error
          ? {
              errorCode: envelope.error.code,
              ...(["target-elevated", "file_unavailable"].includes(envelope.error.code)
                ? { errorMessage: envelope.error.message }
                : {}),
            }
          : {}),
      };
      await this.store.db.runRecoveryBookkeeping(() =>
        this.store.transaction(async () => {
          const row = await this.store.db
            .prepare("SELECT value FROM desktop_control_receipts WHERE id=?")
            .get(receiptId);
          const latest = row ? (JSON.parse(row.value) as Receipt) : receipt;
          latest.operation = operation;
          latest.audits ??= [];
          latest.audits.push({ event: audit(operation), delivered: false });
          latest.auditPending = true;
          await this.store.db
            .prepare("UPDATE desktop_control_receipts SET value=? WHERE id=?")
            .run(JSON.stringify(latest), receiptId);
        }, "critical"),
      );
      if (input.op === "clipboard" && input.action === "get" && envelope.ok) {
        // No output survives a revoked/expired approval, lock, Stop or source change.
        await this.available(configuration, principal);
        if (!(await this.sensitiveAuthorities.getStore()?.()))
          throw new Error("Clipboard approval expired before disclosure.");
        const data = z
          .union([
            z.strictObject({ type: z.literal("text"), found: z.literal(false) }),
            z.strictObject({
              type: z.literal("text"),
              text: z
                .string()
                .max(10000)
                .refine((text) => !text.includes("\0")),
            }),
          ])
          .parse(envelope.data);
        return {
          operation,
          clipboard: "text" in data ? { found: true, text: maskText(data.text) } : { found: false },
        };
      }
      const window = launched?.window;
      if (window && !protectedWindow(window.app_name, window.title))
        return {
          operation,
          windows: [
            {
              id: plainWindowId(window.id),
              title: maskText(window.title),
              app: window.app_name,
              pid: window.pid,
            },
          ],
        };
      return { operation };
    } catch {
      return { operation };
    } finally {
      this.currentAction = undefined;
      this.statusChanged();
      if (input.op === "launch")
        for (const [id, snapshot] of this.snapshots)
          if (sameDesktopApp(snapshot.app, input.app, this.platform)) this.snapshots.delete(id);
      this.scheduleAuditDrain();
    }
  }
  /** Text of a whole monitor covers every app on it: in ask mode only a caller holding the
   * owner's exact approval gets it. Checked right before each capture. */
  private async approvedScreenRead() {
    const { permissionMode } = await this.configuration();
    if (permissionMode !== "full" && !(await this.sensitiveAuthorities.getStore()?.()))
      throw new Error("Reading the whole screen needs the owner's exact approval.");
  }
  private get supportsByPilot() {
    return this.platform === "win32" || this.nativeOnly;
  }
  /** Journal one ByPilot window, coordinate pointer, safe open, or system effect with full gates & audit. */
  private async journalByPilotCommand(
    input: Extract<
      DesktopControlRequest,
      { op: "window" | "pointer" | "open" | "system" | "files.manage" }
    >,
    configuration: DesktopControlConfiguration,
    principal: DesktopControlPrincipal,
  ): Promise<DesktopControlResponse> {
    if (!this.supportsByPilot)
      throw new Error("ByPilot direct desktop controls require Windows, macOS or Linux.");
    if (input.op === "system" && (!input.requestId || input.action === "status"))
      throw new Error("Mutating desktop.system actions require requestId.");
    const requestId = input.requestId!;
    const receiptId = `${principal.id}:${requestId}`;
    const fingerprint = createHash("sha256").update(JSON.stringify(input)).digest("hex");
    const previous = await this.readReceipt(receiptId, input);
    if (previous) return { operation: previous };
    const app =
      input.op === "window"
        ? input.app
        : input.op === "pointer"
          ? (input.app ?? "screen")
          : input.op === "system"
            ? "system"
            : "desktop";
    if (input.op === "window" || (input.op === "pointer" && input.app)) {
      if (!isPlainDesktopAppName(app) || !isDesktopAppAllowed(configuration, app, this.platform))
        throw this.appNotApproved(configuration);
    }
    if (!configuration.allowPhysicalInput || !(await this.physicalAuthorities.getStore()?.())) {
      return {
        operation: {
          requestId,
          state: "settled",
          ok: false,
          errorCode: "physical_input_not_granted",
          delivery: "not_delivered",
          retry: "safe",
        },
      };
    }
    // The conversation gate asks first; this keeps any other caller from skipping it.
    if (desktopAlwaysAsks(input) && !(await this.sensitiveAuthorities.getStore()?.()))
      throw new Error("This system change always needs the owner's exact approval.");
    await this.available(configuration, principal);
    const action: DesktopOperationAudit["action"] =
      input.op === "files.manage"
        ? `file-${input.action}`
        : input.op === "window"
          ? (`${input.action}-window` as DesktopOperationAudit["action"])
          : input.op === "pointer"
            ? input.action
            : input.op === "system" && input.action !== "status"
              ? input.action
              : "open";
    const startedAt = this.now();
    let operation: DesktopControlOperation = {
      requestId,
      state: "unknown",
      ok: false,
      delivery: "unknown",
      retry: "unknown",
    };
    const audit = (value: DesktopControlOperation): DesktopOperationAudit => ({
      id: desktopOperationAuditId(principal, requestId, value.state),
      at: this.now(),
      principal: { kind: principal.kind, id: principal.id },
      app,
      action,
      headed: true,
      permissionMode: configuration.permissionMode,
      operation: {
        requestId: value.requestId,
        state: value.state,
        ok: value.ok,
        delivery: value.delivery,
        retry: value.retry,
      },
    });
    const receipt: Receipt = {
      fingerprint,
      operation,
      audits: [{ event: audit(operation), delivered: false }],
      auditPending: true,
    };
    await this.store.transaction(
      () =>
        this.store.db
          .prepare("INSERT INTO desktop_control_receipts(id,value) VALUES(?,?)")
          .run(receiptId, JSON.stringify(receipt)),
      "critical",
    );
    const controller = desktopCommandController();
    this.active = controller;
    this.currentAction = { app, action };
    this.statusChanged();
    const persist = () =>
      this.store.db.runRecoveryBookkeeping(() =>
        this.store.transaction(async () => {
          const row = await this.store.db
            .prepare("SELECT value FROM desktop_control_receipts WHERE id=?")
            .get(receiptId);
          const latest = row ? (JSON.parse(row.value) as Receipt) : receipt;
          latest.operation = operation;
          latest.audits ??= [];
          latest.audits.push({ event: audit(operation), delivered: false });
          latest.auditPending = true;
          await this.store.db
            .prepare("UPDATE desktop_control_receipts SET value=? WHERE id=?")
            .run(JSON.stringify(latest), receiptId);
        }, "critical"),
      );
    let dispatched = false;
    try {
      const competes = competesWithOwner(input);
      if (competes) await this.takeover?.rest(controller.signal);
      await this.available(configuration, principal);
      const physicalAuthorized = this.physicalAuthorities.getStore();
      if (!(await physicalAuthorized?.()) || controller.signal.aborted)
        throw new Error("Physical input approval expired before dispatch.");
      const sensitiveAuthorized = this.sensitiveAuthorities.getStore();
      // Engines call this again right before the native step.
      const authority = {
        signal: controller.signal,
        authorize: async () => {
          await this.available(configuration, principal);
          const authorized =
            !!(await physicalAuthorized?.()) &&
            (!desktopAlwaysAsks(input) || !!(await sensitiveAuthorized?.())) &&
            !controller.signal.aborted;
          if (authorized && competes && this.takeover?.holding)
            throw new DesktopNotDelivered(
              new VoiceToolError(
                "OWNER_TAKEOVER",
                "The owner started using the mouse, so nothing was sent. Ask before continuing.",
                true,
              ),
            );
          return authorized;
        },
      };
      const pin = operatorWindow.getStore();
      let nativeTitle: string | undefined;
      if (pin && (input.op === "window" || input.op === "pointer")) {
        const live = (await this.byPilot.listWindows(undefined, controller.signal)).find(
          (w) => w.id === pin.id,
        );
        nativeTitle = await checkOperatorTarget(pin, input, live, () =>
          this.byPilot.captureScreen(
            { app: engineApp(pin.app), windowId: pin.id, pid: pin.pid, maxDimension: 1280 },
            controller.signal,
          ),
        );
      }
      dispatched = true;
      const result =
        input.op === "files.manage"
          ? await manageByPilotFile(input, async () => {
              await this.available(configuration, principal);
              if (!(await physicalAuthorized?.()) || controller.signal.aborted)
                throw new Error("File operation stopped or authorization expired.");
            })
          : input.op === "window"
            ? await this.byPilot.windowAction(
                {
                  windowId: input.windowId,
                  pid: pin?.pid,
                  app: engineApp(input.app),
                  action: input.action,
                  position: input.position,
                  monitor: input.monitor,
                  x: input.x,
                  y: input.y,
                  width: input.width,
                  height: input.height,
                },
                authority,
              )
            : input.op === "pointer"
              ? await guardedPointer(
                  this.byPilot,
                  {
                    target: input.target,
                    app: input.app && engineApp(input.app),
                    windowId: input.windowId,
                    monitor: input.monitor,
                    action: input.action,
                    x: input.x,
                    y: input.y,
                    toX: input.toX,
                    toY: input.toY,
                    direction: input.direction,
                    amount: input.amount,
                    text: input.text,
                    keys: input.keys,
                    pid: input.pid ?? pin?.pid,
                    expectedTitle: nativeTitle ?? input.expectedTitle,
                    focusedOnly: !!pin,
                    writeMode: input.writeMode,
                    modifiers: input.modifiers,
                    holdMs: input.holdMs,
                    button: input.button,
                    via: input.via,
                  },
                  authority,
                )
              : input.op === "system"
                ? await (async () => {
                    if (!this.byPilot.systemAction)
                      throw new DesktopNotDelivered(
                        "ByPilot system controls are unavailable on this Host.",
                      );
                    return this.byPilot.systemAction(
                      {
                        action: input.action,
                        level: input.level,
                        muted: input.muted,
                        enabled: input.enabled,
                      },
                      authority,
                    );
                  })()
                : await this.byPilot.openTarget({ target: input.target }, authority);
      // A failure that does not say whether anything was sent proves nothing.
      const delivery =
        result.delivery ??
        (result.ok ? (result.verified ? "delivered_verified" : "delivered_unverified") : "unknown");
      // Kept in the receipt, so a retry tells the assistant the same.
      const errorMessage =
        result.code === APPEND_POSITION_UNCONFIRMED.code
          ? APPEND_POSITION_UNCONFIRMED.message
          : result.ok
            ? undefined
            : result.message;
      operation = {
        requestId,
        state: "settled",
        ok: result.ok,
        elapsedMs: Math.max(0, Math.round(this.now() - startedAt)),
        delivery,
        retry:
          delivery === "unknown"
            ? "unknown"
            : delivery === "not_delivered" &&
                ![
                  "owner_cancelled",
                  "owner_takeover",
                  "approval_expired",
                  "target_changed",
                ].includes(result.code ?? "")
              ? "safe"
              : "unsafe",
        ...(result.code ? { errorCode: result.code } : {}),
        ...(errorMessage ? { errorMessage } : {}),
      };
      await persist();
      return {
        operation,
        ...("system" in result && result.system ? { system: result.system } : {}),
        ...("dataJson" in result && typeof result.dataJson === "string"
          ? { dataJson: result.dataJson }
          : {}),
        ...(result.message ? { dataJson: JSON.stringify({ message: result.message }) } : {}),
      };
    } catch (error) {
      if (operation.state === "unknown") {
        const errorMessage =
          error instanceof Error ? error.message.slice(0, 300) : "ByPilot action failed.";
        if (dispatched && !(error instanceof DesktopNotDelivered))
          operation = { ...operation, errorMessage };
        else {
          const stopped = controller.signal.aborted || this.cancelled();
          const cause = error instanceof DesktopNotDelivered ? error.cause : error;
          operation = {
            requestId,
            state: "settled",
            ok: false,
            delivery: "not_delivered",
            retry:
              stopped || (cause instanceof VoiceToolError && cause.code === "OWNER_TAKEOVER")
                ? "unsafe"
                : "safe",
            errorCode: stopped
              ? "owner_cancelled"
              : cause instanceof VoiceToolError
                ? cause.code
                : "refused_before_dispatch",
            errorMessage,
          };
          await persist();
        }
      }
      return { operation };
    } finally {
      if (this.active === controller) this.active = undefined;
      this.currentAction = undefined;
      this.statusChanged();
      if (input.op === "window" || (input.op === "pointer" && input.app)) {
        for (const [id, snapshot] of this.snapshots)
          if (sameDesktopApp(snapshot.app, app, this.platform)) this.snapshots.delete(id);
      }
      this.scheduleAuditDrain();
    }
  }
  private liveSnapshot(
    input: { snapshotId: string; ref: string },
    configuration: DesktopControlConfiguration,
    principal: DesktopControlPrincipal,
    message: string,
  ) {
    const snapshot = this.snapshots.get(input.snapshotId);
    if (
      !snapshot ||
      snapshot.owner !== principal.id ||
      snapshot.configurationVersion !== configuration.version ||
      this.now() - snapshot.createdAt > 5 * 60000 ||
      !snapshot.refs.has(input.ref)
    )
      throw new Error(message);
    return snapshot;
  }
  private snapshotPage(stored: Snapshot, offset: number, maxChars = SNAPSHOT_PAGE_DEFAULT_CHARS) {
    const { page, ...paging } = pageSnapshotText(stored.text!, stored.id, offset, maxChars);
    const { id: snapshotId, app, windowId } = stored;
    return {
      snapshotId,
      app,
      windowId,
      complete: stored.complete ?? true,
      treeJson: page,
      ...paging,
    };
  }
  private async observe(
    configuration: DesktopControlConfiguration,
    input: { app: string; windowId?: string; maxChars?: number },
    principal: DesktopControlPrincipal,
  ) {
    const pid = await this.appProcess(configuration, input.app, principal, input.windowId);
    const snapshot = (timeoutMs: number, extra: string[] = [], windowId = input.windowId) =>
      this.invoke(
        configuration,
        [
          "snapshot",
          "--app",
          engineApp(input.app),
          "-i",
          "--compact",
          "--timeout-ms",
          String(timeoutMs),
          ...extra,
          ...(windowId ? [`--window-id=${this.helperWindowId(configuration, windowId)}`] : []),
        ],
        principal,
      );
    let windowId = input.windowId;
    let envelope = await snapshot(8000);
    if (envelope.error?.code === "AMBIGUOUS_TARGET" && !windowId) {
      // Several windows are open: the one the owner is using is the one they mean.
      windowId = (await this.windows(configuration, input.app, principal, [pid])).find(
        (window) => window.foreground,
      )?.id;
      if (!windowId)
        throw new Error("This app has several windows. List them and pass the exact windowId.");
      envelope = await snapshot(8000, [], windowId);
    }
    // A window with hundreds of rows can outlast any deadline; its upper levels still answer.
    const shallow = envelope.error?.code === "TIMEOUT";
    if (shallow) envelope = await snapshot(6000, ["--max-depth", "3"], windowId);
    const observed = observedSnapshotSchema.parse(await this.requireData(configuration, envelope));
    observed.window.id = plainWindowId(observed.window.id);
    if (shallow) observed.complete = false;
    requireObservable(observed.app, observed.window.title);
    const root = observed.tree as { role?: string; name?: string; title?: string } | null;
    const rootTitle = /^(?:ax)?window(?:control)?$/i.test(root?.role ?? "")
      ? (root?.title ?? root?.name)
      : undefined;
    requireObservable(observed.app, rootTitle);
    if (
      !sameDesktopApp(observed.app, input.app, this.platform) ||
      (input.windowId && observed.window.id !== input.windowId)
    )
      throw new Error("Desktop observation resolved to a different app or window.");
    // Without a title in the snapshot, a password vault open in a browser would go unnoticed.
    if (configuration.driver === "cua-driver" || (observed.window.title ?? rootTitle) === undefined)
      await this.window(configuration, input.app, observed.window.id, principal, pid);
    if (JSON.stringify(observed.tree).length > 500000)
      throw new Error("Desktop snapshot is too large; narrow the target window.");
    const { text, refs } = renderSnapshotTree(observed.tree, observed.snapshot_id);
    if (this.snapshots.size >= 100) this.snapshots.delete(this.snapshots.keys().next().value!);
    const stored: Snapshot = {
      id: observed.snapshot_id,
      app: input.app,
      pid,
      windowId: observed.window.id,
      refs,
      owner: principal.id,
      configurationVersion: configuration.version,
      helper: snapshotHelper(configuration),
      createdAt: this.now(),
      complete: observed.complete,
      text,
    };
    this.snapshots.set(stored.id, stored);
    return this.snapshotPage(stored, 0, input.maxChars);
  }
  private async dispatch(
    input: DesktopControlRequest,
    principal: DesktopControlPrincipal,
    generation: number,
  ): Promise<DesktopControlResponse> {
    if (
      "app" in input &&
      input.app &&
      ["windows.list", "snapshot", "find", "screenshot", "ocr", "waitFor"].includes(input.op)
    )
      requireObservable(input.app);
    const saved = await this.currentHelper(await this.configuration());
    if (saved.enabled && ("app" in input || input.op === "waitFor" || input.op === "windows.list"))
      await this.learnApps();
    let configuration: ResolvedDesktop = saved;
    const inspect = input.op === "status" && principal.kind === "owner";
    const pinned = "snapshotId" in input ? this.snapshots.get(input.snapshotId) : undefined;
    let providers;
    if (pinned && pinned.owner === principal.id && pinned.configurationVersion === saved.version) {
      configuration = { ...saved, ...pinned.helper };
    } else if (
      this.platform === "win32" &&
      this.ports.prepared &&
      (inspect ||
        input.op === "status" ||
        (saved.enabled &&
          ("app" in input ||
            input.op === "clipboard" ||
            input.op === "windows.list" ||
            input.op === "screenshot" ||
            input.op === "pointer" ||
            input.op === "open" ||
            input.op === "ocr" ||
            input.op === "apps.list" ||
            input.op === "files.find" ||
            input.op === "files.manage" ||
            input.op === "monitors.list" ||
            input.op === "system" ||
            input.op === "waitFor")))
    ) {
      const result = await resolveDesktopProviders(
        saved,
        input.op === "snapshot" || input.op === "find" ? input.app : undefined,
        {
          prepared: this.ports.prepared,
          verify: (config) => this.binary(config),
          chat: this.ports.chatState ?? chatGptState,
        },
        inspect,
      );
      configuration = { ...result.configuration, useChatGpt: result.selected === "chatgpt" };
      if (inspect) providers = result.providers;
    } else if (
      this.platform === "darwin" &&
      saved.enabled &&
      saved.allowPhysicalInput &&
      (input.op === "snapshot" || input.op === "find")
    ) {
      const order = desktopProviderOrder(saved);
      configuration = {
        ...saved,
        useChatGpt:
          order.indexOf("chatgpt") < order.indexOf("agent-desktop") &&
          (await this.chatState()) === "running",
      };
    }
    switch (input.op) {
      case "status": {
        let installed = false,
          verified = false,
          message: string | undefined;
        try {
          if (configuration.binaryPath) {
            installed = (await stat(configuration.binaryPath)).isFile();
            await this.binary(configuration);
            verified = true;
          }
        } catch (error) {
          message = error instanceof Error ? error.message : "Desktop helper is unavailable.";
        }
        if (inspect && this.nativeOnly)
          providers = {
            ...(this.platform === "darwin" ? { chatgpt: await this.chatState() } : {}),
            "agent-desktop": verified,
          };
        const cua = configuration.driver === "cua-driver";
        // cua-driver uses UI Automation and needs no OS grant on Windows.
        const permissions = cua
          ? {
              accessibility: "not-required" as const,
              screenRecording: "not-required" as const,
              source: verified ? ("cua-driver" as const) : ("unavailable" as const),
              checkedAt: isoTimestamp(this.now()) ?? "",
            }
          : await this.permissions.read(
              verified ? configuration.binaryPath : undefined,
              verified ? configuration.binarySha256 : undefined,
            );
        let ready = verified && configuration.enabled && !this.halted;
        if (ready && this.nativeOnly) {
          const presence = await this.ports.presence?.().catch(() => undefined);
          ready =
            !!presence?.supported &&
            !presence.locked &&
            !["denied", "restricted", "not-determined"].includes(permissions.accessibility);
        }
        return {
          configuration: saved,
          status: {
            installed,
            verified,
            enabled: configuration.enabled,
            stopped: this.halted,
            active: !!this.active,
            capabilities: {
              driver: configuration.driver ?? "agent-desktop",
              ready,
              physicalInputEnabled: configuration.allowPhysicalInput,
              byPilot: this.supportsByPilot,
              ...(providers ? { providers } : {}),
              physicalOnlyActions: PHYSICAL_ONLY_DESKTOP_ACTIONS,
              unsupportedActions: cua
                ? CUA_DRIVER_UNSUPPORTED_ACTIONS
                : AGENT_DESKTOP_UNSUPPORTED_ACTIONS,
            },
            permissions,
            ...(this.currentAction ? { currentAction: { ...this.currentAction } } : {}),
            upstreamRef: cua ? CUA_DRIVER_RELEASE : AGENT_DESKTOP_UPSTREAM_REF,
            protocol: cua ? "mcp" : AGENT_DESKTOP_PROTOCOL,
            ...(message ? { message } : {}),
          },
        };
      }
      case "configure": {
        this.owner(principal);
        if (this.nativeOnly && input.configuration.driver === "cua-driver")
          throw new Error("This Cua Driver package requires Windows. Choose agent-desktop.");
        if (
          input.configuration.allowedApps.some(
            (app) => app.startsWith("-") || hasControlCharacters(app, false),
          )
        )
          throw new Error("Desktop app names must be plain non-option names.");
        if (
          input.configuration.binaryPath &&
          (!isAbsolute(input.configuration.binaryPath) ||
            (process.platform === "win32" &&
              !input.configuration.binaryPath.toLowerCase().endsWith(".exe")))
        )
          throw new Error("Choose an absolute native executable path.");
        if (
          input.configuration.providerOrder &&
          new Set(input.configuration.providerOrder).size !==
            input.configuration.providerOrder.length
        )
          throw new Error("Desktop providers must appear exactly once.");
        const next = normalizeDesktopConfiguration({
          ...input.configuration,
          allowedApps: [...new Set(input.configuration.allowedApps)],
          version: configuration.version + 1,
        });
        if (next.enabled) await this.binary(next);
        await this.store.transaction(async () => {
          const current = await this.configuration();
          if (current.version !== input.expectedVersion)
            throw new Error("Desktop settings changed; reload before saving.");
          await this.store.db
            .prepare(
              "INSERT INTO desktop_control_configuration(id,value) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value",
            )
            .run(JSON.stringify(next));
        }, "critical");
        this.snapshots.clear();
        this.cuaClient.close();
        await this.clearHelperState();
        this.halted = !next.enabled || generation !== this.stopGeneration;
        this.stopRequested = generation !== this.stopGeneration;
        return { configuration: next };
      }
      case "stop":
        this.owner(principal);
        await this.store.transaction(
          () =>
            this.store.db
              .prepare(
                "INSERT INTO desktop_control_configuration(id,value) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value",
              )
              .run(
                JSON.stringify({
                  ...configuration,
                  enabled: false,
                  version: configuration.version + 1,
                }),
              ),
          "critical",
        );
        await this.clearHelperState();
        return { ok: true, configuration: await this.configuration() };
      case "resume":
        this.owner(principal);
        await this.binary(configuration);
        if (generation !== this.stopGeneration)
          throw new Error("A newer Stop cancelled this desktop request.");
        await this.store.transaction(
          () =>
            this.store.db
              .prepare("UPDATE desktop_control_configuration SET value=? WHERE id=1")
              .run(
                JSON.stringify({
                  ...configuration,
                  enabled: true,
                  version: configuration.version + 1,
                }),
              ),
          "critical",
        );
        this.halted = generation !== this.stopGeneration;
        this.stopRequested = this.halted;
        return { ok: true, configuration: await this.configuration() };
      case "windows.list": {
        if (!input.app) {
          if (!this.supportsByPilot)
            throw new Error(
              "Listing all open windows without an app name requires Windows, macOS or Linux.",
            );
          await this.available(configuration, principal);
          const all = await this.withReadLifetime(generation, (signal) =>
            this.byPilot.listWindows(undefined, signal),
          );
          return {
            windows: all
              .filter(
                (window) =>
                  !protectedWindow(window.app, window.title) &&
                  isDesktopAppAllowed(configuration, window.app, this.platform),
              )
              .map((window) => ({ ...window, title: maskText(window.title) })),
          };
        }
        if (configuration.driver === "cua-driver") {
          if (!isDesktopAppAllowed(configuration, input.app, this.platform))
            throw this.appNotApproved(configuration);
          return { windows: await this.windows(configuration, input.app, principal) };
        }
        if (!isDesktopAppAllowed(configuration, input.app, this.platform))
          throw this.appNotApproved(configuration);
        const pids = await this.appPids(configuration, input.app, principal);
        return {
          windows: pids.length ? await this.windows(configuration, input.app, principal, pids) : [],
        };
      }
      case "launch":
      case "clipboard":
        return this.journalCommand(input, configuration, principal);
      case "window":
      case "pointer":
      case "open":
      case "files.manage":
        return this.journalByPilotCommand(input, configuration, principal);
      case "ocr": {
        if (!this.supportsByPilot || !this.byPilot.ocrScreen)
          throw new Error("ByPilot OCR requires Windows, macOS or Linux.");
        await this.available(configuration, principal);
        const scope = input.scope ?? "screen";
        if (scope === "window") {
          if (!input.app || !input.windowId)
            throw new Error("Window OCR requires app and windowId.");
          if (
            !isPlainDesktopAppName(input.app) ||
            !isDesktopAppAllowed(configuration, input.app, this.platform)
          )
            throw this.appNotApproved(configuration);
        }
        if (scope === "screen") await this.approvedScreenRead();
        const ocr = await this.readOcr(
          configuration,
          {
            scope,
            app: input.app,
            windowId: input.windowId,
            monitor: input.monitor,
            query: input.query,
          },
          generation,
        );
        return { ocr };
      }
      case "apps.list": {
        if (!this.supportsByPilot || !this.byPilot.listApps)
          throw new Error("Installed app discovery requires Windows, macOS or Linux.");
        await this.available(configuration, principal);
        const apps = await this.byPilot.listApps({ query: input.query, limit: input.limit });
        return {
          apps: apps.map(({ name, executable, path }) => ({
            name,
            ...(executable ? { executable } : {}),
            ...(path ? { path } : {}),
          })),
        };
      }
      case "files.find": {
        if (!this.supportsByPilot || (!this.byPilot.searchFiles && !this.byPilot.findFiles))
          throw new Error("Local file search requires Windows, macOS or Linux.");
        await this.available(configuration, principal);
        const request = { query: input.query, folder: input.folder, limit: input.limit };
        const response = this.byPilot.searchFiles
          ? await this.byPilot.searchFiles(request, voiceDesktopSignal())
          : { files: await this.byPilot.findFiles!(request) };
        await this.available(configuration, principal);
        return response;
      }
      case "monitors.list": {
        if (!this.supportsByPilot || (!this.byPilot.monitorInventory && !this.byPilot.listMonitors))
          throw new Error("Monitor inventory requires Windows, macOS or Linux.");
        await this.available(configuration, principal);
        const response = this.byPilot.monitorInventory
          ? await this.byPilot.monitorInventory()
          : {
              monitors: await this.withReadLifetime(generation, (signal) =>
                this.byPilot.listMonitors!(signal),
              ),
            };
        await this.available(configuration, principal);
        return response;
      }
      case "system": {
        if (!this.supportsByPilot || !this.byPilot.systemAction)
          throw new Error("ByPilot system controls require Windows, macOS or Linux.");
        if (input.action === "status") {
          await this.available(configuration, principal);
          const result = await this.byPilot.systemAction({ action: "status" });
          if (!result.ok) throw new Error(result.message || "System status failed.");
          return { system: result.system ?? {} };
        }
        return this.journalByPilotCommand(input, configuration, principal);
      }
      case "waitFor": {
        if (!this.supportsByPilot)
          throw new Error("ByPilot waitFor requires Windows, macOS or Linux.");
        await this.available(configuration, principal);
        if (input.kind === "text" && (!input.query || !this.byPilot.ocrScreen))
          throw new Error("Text waitFor requires query and ByPilot OCR.");
        if (input.kind === "window" && !input.app && !input.title)
          throw new Error("Window waitFor requires app or title.");
        if (input.kind === "text" && (input.scope ?? "screen") === "window") {
          if (!input.app || !input.windowId)
            throw new Error("Window text waitFor requires app and windowId.");
          if (
            !isPlainDesktopAppName(input.app) ||
            !isDesktopAppAllowed(configuration, input.app, this.platform)
          )
            throw this.appNotApproved(configuration);
        }
        const startedAt = this.now();
        const deadline = startedAt + input.timeoutMs;
        const titleNeedle = input.title?.trim().toLowerCase();
        // One missed reading is no proof that something left the screen: it takes two in a row.
        let absent = 0;
        const gone = (there: boolean) => {
          absent = there ? 0 : absent + 1;
          return input.gone === true && absent >= 2;
        };
        const leftScreen = () => ({
          waitResult: {
            found: true,
            elapsedMs: Math.max(0, Math.round(this.now() - startedAt)),
          },
        });
        for (;;) {
          if (this.closing || this.halted || generation !== this.stopGeneration)
            throw stoppedBefore();
          await this.available(configuration, principal);
          if (input.kind === "window") {
            const all = await this.withReadLifetime(generation, (signal) =>
              this.byPilot.listWindows(undefined, signal),
            );
            const found = all
              .filter((window) => !protectedWindow(window.app, window.title))
              .map((window) => ({ ...window, title: maskText(window.title) }))
              .find(
                (window) =>
                  isDesktopAppAllowed(configuration, window.app, this.platform) &&
                  (!input.app || sameDesktopApp(window.app, input.app, this.platform)) &&
                  (!titleNeedle || window.title.toLowerCase().includes(titleNeedle)),
              );
            if (gone(!!found)) return leftScreen();
            if (found && !input.gone) {
              return {
                waitResult: {
                  found: true,
                  elapsedMs: Math.max(0, Math.round(this.now() - startedAt)),
                  window: {
                    id: found.id,
                    title: found.title,
                    app: found.app,
                    pid: found.pid,
                  },
                },
              };
            }
          } else {
            const scope = input.scope ?? "screen";
            if (scope === "screen") await this.approvedScreenRead();
            const ocr = await this.readOcr(
              configuration,
              {
                scope,
                app: input.app,
                windowId: input.windowId,
                monitor: input.monitor,
                query: input.query,
              },
              generation,
            );
            // Hidden private text may still be the awaited text.
            if (gone(ocr.matches.length > 0 || isRedacted(ocr.fullText))) return leftScreen();
            if (ocr.matches.length > 0 && !input.gone) {
              return {
                waitResult: {
                  found: true,
                  elapsedMs: Math.max(0, Math.round(this.now() - startedAt)),
                  match: ocr.matches[0],
                },
              };
            }
          }
          const remaining = deadline - this.now();
          if (remaining <= 0) {
            return {
              waitResult: {
                found: false,
                elapsedMs: Math.max(0, Math.round(this.now() - startedAt)),
              },
            };
          }
          await new Promise<void>((resolve) => {
            const delay = Math.min(250, remaining);
            const timer = setTimeout(resolve, delay);
            timer.unref?.();
          });
        }
      }
      case "screenshot": {
        const scope = input.scope ?? "window";
        if (scope === "screen") {
          if (!this.supportsByPilot)
            throw new Error("Full-screen capture requires Windows, macOS or Linux.");
          await this.available(configuration, principal);
          const capture = await this.screenRead(configuration, () =>
            this.withReadLifetime(generation, (signal) =>
              this.byPilot.captureScreen({ monitor: input.monitor }, signal),
            ),
          );
          if (capture.masked !== true) throw maskingFailed();
          return {
            screenshot: {
              app: "screen",
              windowId: `monitor:${capture.monitor}`,
              mimeType: "image/png",
              data: capture.data,
              width: capture.width,
              height: capture.height,
              scope: "screen",
              monitor: capture.monitor,
              bounds: capture.bounds,
            },
          };
        }
        if (!input.app || !input.windowId)
          throw new Error("Window screenshot requires app and windowId.");
        const pin = operatorWindow.getStore();
        if (pin && this.supportsByPilot) {
          if (
            pin.id !== input.windowId ||
            pin.app !== input.app ||
            !isDesktopAppAllowed(configuration, pin.app, this.platform)
          )
            throw this.appNotApproved(configuration);
          await this.available(configuration, principal);
          const capture = await this.screenRead(configuration, () =>
            this.withReadLifetime(generation, (signal) =>
              this.byPilot.captureScreen(
                { app: engineApp(pin.app), pid: pin.pid, windowId: pin.id, maxDimension: 1280 },
                signal,
              ),
            ),
          );
          if (capture.masked !== true) throw maskingFailed();
          return {
            screenshot: {
              app: pin.app,
              windowId: pin.id,
              mimeType: "image/png",
              data: capture.data,
              width: capture.width,
              height: capture.height,
            },
          };
        }
        const pid = await this.appProcess(configuration, input.app, principal, input.windowId);
        await this.window(configuration, input.app, input.windowId, principal, pid);
        const data = await this.requireData(
          configuration,
          await this.invoke(
            configuration,
            [
              "screenshot",
              `--app=${engineApp(input.app)}`,
              `--window-id=${this.helperWindowId(configuration, input.windowId)}`,
            ],
            principal,
          ),
          "screenRecording",
        );
        const image = parseScreenshotImage(data);
        if (this.supportsByPilot) {
          const mask = this.byPilot.maskWindowImage;
          if (!mask) throw maskingFailed();
          image.data = await this.screenRead(configuration, () =>
            this.withReadLifetime(generation, (signal) =>
              mask
                .call(
                  this.byPilot,
                  { data: image.data, width: image.width, height: image.height },
                  signal,
                )
                .catch((error) => {
                  if (signal.aborted || this.halted || generation !== this.stopGeneration)
                    throw error;
                  throw error instanceof TextRecognitionMissing ? error : maskingFailed();
                }),
            ),
          );
        }
        await this.window(configuration, input.app, input.windowId, principal, pid);
        return {
          screenshot: {
            app: input.app,
            windowId: input.windowId,
            mimeType: "image/png",
            data: image.data,
            width: image.width,
            height: image.height,
          },
        };
      }
      case "find": {
        const pid = await this.appProcess(configuration, input.app, principal, input.windowId);
        await this.window(configuration, input.app, input.windowId, principal, pid);
        const data = await this.requireData(
          configuration,
          await this.invoke(
            configuration,
            [
              "find",
              `--app=${engineApp(input.app)}`,
              `--window-id=${this.helperWindowId(configuration, input.windowId)}`,
              "--limit",
              "50",
              "--timeout-ms",
              "5000",
              ...findFilterArgs(input.query),
            ],
            principal,
          ),
        );
        const found = findResultSchema.parse(maskFields(data));
        // The helper searched the real values. A hit on masked text would confirm a guess.
        const wanted = [input.query.name, input.query.text].flatMap((part) =>
          part ? [part.toLowerCase()] : [],
        );
        found.matches = found.matches.filter((match) => {
          const shown = JSON.stringify(match);
          if (!isRedacted(shown)) return true;
          const visible = [match.name, match.value].filter((part) => part && !isRedacted(part));
          return wanted.every((part) => visible.some((text) => text!.toLowerCase().includes(part)));
        });
        await this.window(configuration, input.app, input.windowId, principal, pid);
        if (!found.snapshot_id) return { dataJson: JSON.stringify(found) };
        const refs = new Set(
          found.matches.flatMap((match) => (match.ref_id ? [match.ref_id] : [])),
        );
        if ([...refs].some((ref) => !ref.startsWith(`@${found.snapshot_id}:`)))
          throw new Error("Desktop search returned a foreign ref.");
        if (this.snapshots.size >= 100) this.snapshots.delete(this.snapshots.keys().next().value!);
        this.snapshots.set(found.snapshot_id, {
          id: found.snapshot_id,
          app: input.app,
          pid,
          windowId: input.windowId,
          refs,
          owner: principal.id,
          configurationVersion: configuration.version,
          helper: snapshotHelper(configuration),
          createdAt: this.now(),
        });
        const treeJson = JSON.stringify({ children: found.matches });
        if (treeJson.length > 500000) {
          this.snapshots.delete(found.snapshot_id);
          throw new Error("Desktop search is too large; narrow the filters.");
        }
        return {
          snapshot: {
            snapshotId: found.snapshot_id,
            app: input.app,
            windowId: input.windowId,
            complete: !found.truncated,
            treeJson,
          },
        };
      }
      case "wait": {
        const snapshot = this.liveSnapshot(
          input,
          configuration,
          principal,
          "A current desktop ref from this caller is required for waiting.",
        );
        await this.window(configuration, snapshot.app, snapshot.windowId, principal, snapshot.pid);
        const data = await this.requireData(
          configuration,
          await this.invoke(
            configuration,
            [
              "wait",
              `--element=${input.ref}`,
              `--app=${engineApp(snapshot.app)}`,
              `--predicate=${input.predicate}`,
              "--timeout",
              String(input.timeoutMs),
            ],
            principal,
          ),
        );
        await this.window(configuration, snapshot.app, snapshot.windowId, principal, snapshot.pid);
        return { dataJson: JSON.stringify(maskFields(data)) };
      }
      case "snapshot": {
        if (input.cursor) {
          const { offset, snapshotId } = parseSnapshotCursor(input.cursor);
          const stored = this.snapshots.get(snapshotId);
          if (
            !stored?.text ||
            stored.owner !== principal.id ||
            !sameDesktopApp(stored.app, input.app, this.platform) ||
            stored.configurationVersion !== configuration.version ||
            this.now() - stored.createdAt > 5 * 60000
          )
            throw new Error("The desktop snapshot cursor is stale or outside this caller.");
          return { snapshot: this.snapshotPage(stored, offset, input.maxChars) };
        }
        return { snapshot: await this.observe(configuration, input, principal) };
      }
      case "act": {
        const receiptId = `${principal.id}:${input.requestId}`;
        const fingerprint = createHash("sha256").update(JSON.stringify(input)).digest("hex");
        const previous = await this.readReceipt(receiptId, input);
        if (previous) return { operation: previous };
        const rejectInput = (errorCode: string, refsExpired = false): DesktopControlResponse => ({
          operation: {
            requestId: input.requestId,
            state: "settled",
            ok: false,
            errorCode,
            delivery: "not_delivered",
            retry: errorCode.startsWith("owner_") ? "unsafe" : "safe",
          },
          ...(refsExpired ? { refsExpired: true } : {}),
        });
        let snapshot: Snapshot;
        try {
          snapshot = this.liveSnapshot(input, configuration, principal, "Stale desktop snapshot.");
        } catch {
          return rejectInput("stale_snapshot", true);
        }
        let currentPid: number | undefined;
        try {
          currentPid = await this.appProcess(
            configuration,
            snapshot.app,
            principal,
            snapshot.windowId,
          );
        } catch {
          return rejectInput("target_unavailable", true);
        }
        if (currentPid !== snapshot.pid) return rejectInput("target_changed", true);
        if (isPhysicalOnlyDesktopAction(input.action) && !input.headed)
          return rejectInput("foreground_required");
        if (
          (configuration.driver === "cua-driver"
            ? CUA_DRIVER_UNSUPPORTED_ACTIONS
            : AGENT_DESKTOP_UNSUPPORTED_ACTIONS
          ).includes(input.action)
        )
          return rejectInput("unsupported_action");
        if (
          input.headed &&
          (!configuration.allowPhysicalInput ||
            !(
              (await this.physicalAuthorities.getStore()?.()) ||
              (this.ports.physicalGrant &&
                (await this.ports.physicalGrant(principal, {
                  requestId: input.requestId,
                  app: snapshot.app,
                  action: input.action,
                  ref: input.ref,
                })))
            ))
        )
          return rejectInput("physical_input_not_granted");
        validateDesktopAct(input, snapshot.refs, this.platform);
        if (input.headed && this.takeover) {
          const hold = desktopCommandController();
          this.active = hold;
          try {
            await this.takeover.rest(hold.signal);
          } catch {
            return rejectInput(this.cancelled() ? "owner_cancelled" : "owner_takeover");
          } finally {
            if (this.active === hold) this.active = undefined;
          }
        }
        await this.available(configuration, principal);
        if (input.headed && this.takeover?.holding) return rejectInput("owner_takeover");
        let operation: DesktopControlOperation = {
          requestId: input.requestId,
          state: "unknown",
          ok: false,
          delivery: "unknown",
          retry: "unknown",
          errorCode: "helper_outcome_unknown",
        };
        const audit = (value: DesktopControlOperation): DesktopOperationAudit => ({
          id: desktopOperationAuditId(principal, input.requestId, value.state),
          at: this.now(),
          principal: { kind: principal.kind, id: principal.id },
          app: snapshot.app,
          action: input.action,
          headed: input.headed === true,
          permissionMode: configuration.permissionMode,
          operation: {
            requestId: value.requestId,
            state: value.state,
            ok: value.ok,
            delivery: value.delivery,
            retry: value.retry,
          },
        });
        const receipt: Receipt = {
          fingerprint,
          operation,
          audits: [{ event: audit(operation), delivered: false }],
          auditPending: true,
        };
        await this.store.transaction(
          () =>
            this.store.db
              .prepare("INSERT INTO desktop_control_receipts(id,value) VALUES(?,?)")
              .run(receiptId, JSON.stringify(receipt)),
          "critical",
        );
        const args = desktopActArgs(
          input,
          {
            app: engineApp(snapshot.app),
            windowId: this.helperWindowId(configuration, snapshot.windowId),
          },
          configuration.driver === "cua-driver" ? snapshot.pid : undefined,
        );
        this.currentAction = { app: snapshot.app, action: input.action };
        this.statusChanged();
        try {
          const envelope = await this.invoke(configuration, args, principal, true);
          const report = envelope.ok ? envelope.data : envelope.error;
          const disposition = z
            .object({
              delivery: DesktopControlOperationSchemaDelivery,
              retry: z.enum(["unknown", "safe", "unsafe"]),
            })
            .safeParse(report && !Array.isArray(report) ? report.disposition : undefined);
          // The helper returns the focused window only after it saw it in front.
          const focused =
            input.action === "focus-window" &&
            focusedWindowSchema.safeParse(envelope.ok ? envelope.data : undefined).data?.focused
              .id === this.helperWindowId(configuration, snapshot.windowId);
          operation = {
            requestId: input.requestId,
            state: "settled",
            ok: envelope.ok,
            delivery: disposition.success
              ? disposition.data.delivery
              : focused
                ? "delivered_verified"
                : "unknown",
            retry: disposition.success ? disposition.data.retry : focused ? "safe" : "unknown",
            ...(envelope.error
              ? {
                  errorCode: envelope.error.code,
                  ...(envelope.error.code === "target-elevated"
                    ? { errorMessage: envelope.error.message }
                    : {}),
                }
              : {}),
          };
          // The already-attempted effect's receipt must survive caller revocation.
          await this.store.db.runRecoveryBookkeeping(() =>
            this.store.transaction(async () => {
              const row = await this.store.db
                .prepare("SELECT value FROM desktop_control_receipts WHERE id=?")
                .get(receiptId);
              const latest = row ? (JSON.parse(row.value) as Receipt) : receipt;
              latest.operation = operation;
              latest.audits ??= [];
              latest.audits.push({ event: audit(operation), delivered: false });
              latest.auditPending = true;
              await this.store.db
                .prepare("UPDATE desktop_control_receipts SET value=? WHERE id=?")
                .run(JSON.stringify(latest), receiptId);
            }, "critical"),
          );
          this.snapshots.delete(input.snapshotId);
          const dataJson = JSON.stringify(
            envelope.ok ? envelope.data : { code: envelope.error?.code },
          );
          // Window-state actions (verified focus, or minimize/maximize/restore/close) need no second accessibility tree.
          if (
            operation.ok &&
            ((input.action === "focus-window" && operation.delivery === "delivered_verified") ||
              ["minimize-window", "maximize-window", "restore-window", "close-window"].includes(
                input.action,
              ))
          )
            return { operation, refsExpired: true, dataJson };
          // Read-only refresh through the snapshot path; never fails the act.
          const next = await this.observe(
            configuration,
            { app: snapshot.app, windowId: snapshot.windowId, maxChars: 20000 },
            principal,
          ).catch((error: unknown) => ({
            error: (error instanceof Error ? error.message : "Desktop refresh failed.").slice(
              0,
              300,
            ),
          }));
          return {
            operation,
            refsExpired: true,
            next,
            dataJson,
          };
        } catch {
          this.snapshots.delete(input.snapshotId);
          return { operation, refsExpired: true };
        } finally {
          this.currentAction = undefined;
          this.statusChanged();
          this.scheduleAuditDrain();
        }
      }
    }
  }
}
const focusedWindowSchema = z.object({ focused: z.object({ id: z.string() }) });
const launchedAppSchema = z.object({
  pid: z.number().int().positive(),
  window: z
    .object({
      id: z.string().min(1).max(200),
      title: z.string().max(4000),
      app_name: z.string().min(1).max(200),
      pid: z.number().int().positive(),
    })
    .nullish(),
});
const DesktopControlOperationSchemaDelivery = z.enum([
  "unknown",
  "not_delivered",
  "delivery_uncertain",
  "delivered_unverified",
  "delivered_verified",
]);
