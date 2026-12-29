import { randomUUID } from "node:crypto";
import { readStateFile, writeFileAtomic } from "../storage/atomic-write";
import { installCloudflared } from "./cloudflared-install";
import { renameWithRetry } from "../storage/rename-retry";
import { access, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  TUNNEL_PROVIDERS,
  TUNNEL_ISSUES,
  TunnelError,
  tailscaleApprovalUrl,
  tunnelActive,
  tunnelLocalUrl,
  tunnelPublicUrl,
  type ExternalTunnel,
  type TunnelOverview,
  type TunnelProvider,
  type TunnelStart,
} from "../../src/integrations/external-tunnels";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import { OsSocialCredentials, type SocialCredentialStore } from "../social/social-credentials";
import { availableFunnelPort, readServeConfig } from "./tailscale-funnel";
import { startTunnelGuardian, type OwnedTunnelProcess } from "./tunnel-process";
import {
  probeTunnelOrigin,
  tunnelCommand,
  tunnelExecutable,
  type TunnelCommand,
  type TunnelEvent,
} from "./tunnel-providers";

type Dependencies = {
  credentials: SocialCredentialStore;
  executable: (provider: TunnelProvider) => Promise<string | undefined>;
  install: (signal: AbortSignal) => Promise<string>;
  probe: (url: string) => Promise<boolean>;
  /** The Funnel port the user's Serve/Funnel configuration leaves free. */
  funnelPort: (program: string) => Promise<number | undefined>;
  launch: (command: TunnelCommand, emit: (event: TunnelEvent) => void) => OwnedTunnelProcess;
  /** Loopback ports a dev-server tunnel may never expose (the Host's own listener). */
  reservedPorts: () => string[];
};
const MAX_RECORDS = 32;
const MAX_ACTIVE = 4;
/** Automatic Host access checks every 5 s but starts a tunnel at most this often, doubling to the cap. */
const AUTOMATIC_RETRY_MS = 5_000;
const AUTOMATIC_MAX_RETRY_MS = 300_000;
/** A tunnel ready this long resets the backoff. */
const AUTOMATIC_STABLE_MS = 60_000;

function tunnelCredentials(directory: string, environmentId: string): SocialCredentialStore {
  const vault = new OsSocialCredentials(directory, `${environmentId}.tunnels`);
  return {
    async get(id) {
      // Observing an empty vault must not create an OS key or request an unlock.
      try {
        await access(join(directory, "tokens.enc"));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw error;
      }
      return vault.get(id);
    },
    set: (id, credential) => vault.set(id, credential),
    delete: (id) => vault.delete(id),
  };
}

type TunnelRepair = { repaired: true; dropped: number };
/** Host-only status: the web client reconstructs the public overview and ignores this. */
export type TunnelStatus = TunnelOverview & { repair?: TunnelRepair };
type ManifestVerdict =
  | { kind: "current"; records: ExternalTunnel[] }
  | { kind: "damaged"; records: ExternalTunnel[]; dropped: number }
  | { kind: "foreign"; environmentId: string };

const MAX_STATE_BYTES = 128 * 1024;
const QUARANTINE_LIMIT = 3;
const CORRUPT_PREFIX = "state.json.corrupt-";

function timestampLabel(): string {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function safeLabel(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64) || "unknown";
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** Move `from` to `stem + extension`, adding a numeric suffix instead of replacing evidence. */
async function moveAside(
  directory: string,
  stem: string,
  extension: string,
  from: string,
): Promise<string> {
  for (let attempt = 0; attempt < 100; attempt++) {
    const target = join(directory, `${stem}${attempt ? `-${attempt}` : ""}${extension}`);
    if (await exists(target)) continue;
    await renameWithRetry(from, target);
    return target;
  }
  throw new Error("No free name for retained tunnel state");
}

/** Keep the newest damaged-state copies; ISO-derived names sort chronologically. */
async function pruneCorruptCopies(directory: string): Promise<void> {
  const copies = (await readdir(directory))
    .filter((name) => name.startsWith(CORRUPT_PREFIX))
    .sort();
  for (const name of copies.slice(0, Math.max(0, copies.length - QUARANTINE_LIMIT)))
    await rm(join(directory, name), { force: true });
}

/** A start whose CLI download runs outside the control lane; its identity fences the launch. */
type PendingInstall = { abort: AbortController };

/** The saved choice per provider; Cloudflare's file predates the other. */
const AUTOMATIC_FILES = { cloudflare: "automatic.json", tailscale: "automatic-tailscale.json" };
type AutomaticProvider = keyof typeof AUTOMATIC_FILES;
const AUTOMATIC_PROVIDERS = Object.keys(AUTOMATIC_FILES) as AutomaticProvider[];
type AutomaticAccess = {
  enabled: boolean;
  failures: number;
  notBefore: number;
  readySince?: number;
};
const keepsOpen = (provider: unknown): provider is AutomaticProvider =>
  AUTOMATIC_PROVIDERS.includes(provider as AutomaticProvider);

/** Host-owned control lane. A manifest contains no tokens or reusable PID authority. */
export class ExternalTunnels {
  private records: ExternalTunnel[] = [];
  private owned = new Map<string, OwnedTunnelProcess>();
  /** Records still preparing their CLI. They are stoppable but own no process yet. */
  private pending = new Map<string, PendingInstall>();
  /** In-memory leases per active tunnel so concurrent share windows only release their own hold. */
  private readonly holders = new Map<string, Set<string>>();
  private installTail: Promise<unknown> = Promise.resolve();
  private queue: Promise<unknown> = Promise.resolve();
  private initialization?: Promise<void>;
  private initialized = false;
  private closing = false;
  private repair?: TunnelRepair;
  /** Host tunnels the owner wants open whenever this Host runs, each with its own retry wait. */
  private readonly automatic: Record<AutomaticProvider, AutomaticAccess> = {
    cloudflare: { enabled: false, failures: 0, notBefore: 0 },
    tailscale: { enabled: false, failures: 0, notBefore: 0 },
  };
  private portAccess = false;
  private readonly portClosers = new Set<() => void>();
  private phonesOverPublic = false;
  private remoteMcp = false;
  private automaticTimer?: ReturnType<typeof setTimeout>;

  private readonly dependencies: Dependencies;

  constructor(
    private readonly directory: string,
    private readonly environmentId: string,
    private readonly hostUrl: () => string,
    dependencies?: Partial<Dependencies>,
  ) {
    this.dependencies = {
      credentials: tunnelCredentials(join(directory, "credentials"), environmentId),
      executable: tunnelExecutable,
      install: (signal) => installCloudflared(join(directory, "bin"), signal),
      probe: probeTunnelOrigin,
      funnelPort: async (program) => availableFunnelPort(await readServeConfig(program)),
      reservedPorts: () => [],
      launch: startTunnelGuardian,
      ...dependencies,
    };
  }

  private serialized<T>(operation: () => Promise<T>): Promise<T> {
    const task = this.queue.then(operation, operation);
    this.queue = task.catch(() => {});
    return task;
  }

  /** A record that holds a process or is still preparing one. */
  private active(id: string): boolean {
    return this.owned.has(id) || this.pending.has(id);
  }

  /** Runs outside the control lane, one download at a time so a cancelled one unwinds first. */
  private installCli(signal: AbortSignal): Promise<string> {
    const run = this.installTail.then(() => {
      signal.throwIfAborted();
      return this.dependencies.install(signal);
    });
    this.installTail = run.catch(() => {});
    return run;
  }

  private parseHolder(value: unknown): string | undefined {
    if (value === undefined) return undefined;
    if (typeof value !== "string" || !value.length || value.length > 128 || /\s/.test(value))
      throw new TunnelError("invalid-target");
    return value;
  }

  private addHolder(id: string, holder: string): void {
    let set = this.holders.get(id);
    if (!set) {
      set = new Set();
      this.holders.set(id, set);
    }
    set.add(holder);
  }

  private cancelPending(record: ExternalTunnel, install: PendingInstall): void {
    this.pending.delete(record.id);
    this.holders.delete(record.id);
    install.abort.abort();
    record.state = "stopped";
    delete record.issue;
    delete record.publicUrl;
  }

  private async initialize(): Promise<void> {
    this.initialization ??= (async () => {
      try {
        await mkdir(this.directory, { recursive: true, mode: 0o700 });
        await this.load();
        const file = join(this.directory, AUTOMATIC_FILES.cloudflare);
        const setting = await readStateFile(file, (text) => {
          const value = JSON.parse(text);
          if (value.environmentId !== this.environmentId || typeof value.enabled !== "boolean")
            throw new Error("Invalid automatic tunnel setting");
          return value.enabled as boolean;
        });
        if (setting.status === "corrupt") throw new Error("Invalid automatic tunnel setting");
        this.automatic.cloudflare.enabled = setting.value ?? false;
        this.automatic.tailscale.enabled = await this.readOptIn(AUTOMATIC_FILES.tailscale);
        // Never on by default; damaged or unreadable state counts as off until the owner sets it.
        this.phonesOverPublic = await this.readOptIn("phones.json");
        this.portAccess = await this.readOptIn("ports.json", true);
        this.remoteMcp = await this.readOptIn("remote-mcp.json");
      } catch {
        throw new TunnelError("storage-unavailable");
      }
    })();
    try {
      await this.initialization;
      this.initialized = true;
    } catch (error) {
      this.initialization = undefined;
      throw error;
    }
  }

  /** Startup restores intent only, never a persisted process handle or URL. */
  async boot(): Promise<void> {
    await this.serialized(() => this.initialize());
    this.scheduleAutomatic(0);
  }

  private scheduleAutomatic(delay = 5_000): void {
    clearTimeout(this.automaticTimer);
    if (this.closing || !AUTOMATIC_PROVIDERS.some((name) => this.automatic[name].enabled)) return;
    this.automaticTimer = setTimeout(() => {
      void this.reconcileAutomatic()
        .finally(() => this.scheduleAutomatic(5_000))
        .catch(() => {});
    }, delay);
    this.automaticTimer.unref();
  }

  /** Each provider on its own: one that cannot start never holds up the other. */
  private async reconcileAutomatic(): Promise<void> {
    await Promise.allSettled(AUTOMATIC_PROVIDERS.map((provider) => this.reconcile(provider)));
  }

  private async reconcile(provider: AutomaticProvider): Promise<void> {
    const access = this.automatic[provider];
    if (this.closing || !access.enabled) return;
    // Unknown retirement retains ownership and blocks a replacement.
    const owned = this.records.find(
      (record) =>
        record.provider === provider && record.target === "host" && this.active(record.id),
    );
    if (owned) {
      if (owned.state !== "ready") access.readySince = undefined;
      else {
        access.readySince ??= monotonicNow();
        // A tunnel that stayed up proves the last failures are over.
        if (elapsedSince(access.readySince) >= AUTOMATIC_STABLE_MS)
          this.resetAutomaticBackoff(provider);
      }
      return;
    }
    access.readySince = undefined;
    if (monotonicNow() < access.notBefore) return;
    // Every attempt that has not yet proven stable widens the wait: 5 s, 10 s ... 5 min.
    access.failures++;
    access.notBefore =
      monotonicNow() +
      Math.min(AUTOMATIC_RETRY_MS * 2 ** (access.failures - 1), AUTOMATIC_MAX_RETRY_MS);
    const attempt = await this.start({ provider, target: "host" });
    // Without the CLI each retry would run the installer again; wait the longest time.
    if (attempt.issue === "cli-missing") access.notBefore = monotonicNow() + AUTOMATIC_MAX_RETRY_MS;
  }

  private resetAutomaticBackoff(provider: AutomaticProvider): void {
    Object.assign(this.automatic[provider], { failures: 0, notBefore: 0, readySince: undefined });
  }

  private async setAutomatic(provider: AutomaticProvider, enabled: boolean): Promise<void> {
    await writeFileAtomic(
      join(this.directory, AUTOMATIC_FILES[provider]),
      JSON.stringify({
        environmentId: this.environmentId,
        enabled,
      }),
      { mode: 0o600 },
    );
    this.automatic[provider].enabled = enabled;
    // The owner acted: start over instead of waiting out an earlier backoff.
    this.resetAutomaticBackoff(provider);
    this.scheduleAutomatic();
  }

  /** An owner opt-in file; anything but this environment's saved `true` reads as off. */
  private async readOptIn(name: string, missing = false): Promise<boolean> {
    return await readStateFile(join(this.directory, name), (text) => {
      const value = JSON.parse(text);
      if (value.environmentId !== this.environmentId || typeof value.enabled !== "boolean")
        throw new Error(`Invalid ${name}`);
      return value.enabled as boolean;
    }).then(
      (setting) =>
        setting.status === "missing" ? missing : setting.status === "ok" && setting.value === true,
      () => false,
    );
  }

  /** Owner-only. Writes first, so a failed write leaves the setting unchanged. */
  private setOptIn(
    name: string,
    input: Record<string, unknown>,
    apply?: (enabled: boolean) => void,
  ): Promise<boolean> {
    return this.serialized(async () => {
      await this.initialize();
      if (typeof input.enabled !== "boolean") throw new TunnelError("invalid-target");
      try {
        await writeFileAtomic(
          join(this.directory, name),
          JSON.stringify({ environmentId: this.environmentId, enabled: input.enabled }),
          { mode: 0o600 },
        );
      } catch {
        throw new TunnelError("storage-unavailable");
      }
      apply?.(input.enabled);
      return input.enabled;
    });
  }

  allowsPortTunnels() {
    return this.portAccess;
  }

  /** Waits for the saved setting, so a request right after Host start is not refused. */
  async portAccessReady() {
    await this.initialize().catch(() => {});
    return this.portAccess;
  }

  onPortAccessDisabled(close: () => void) {
    this.portClosers.add(close);
    return () => this.portClosers.delete(close);
  }

  async setTunnelAccess(input: { enabled: boolean }) {
    const enabled = await this.setOptIn("ports.json", input, (saved) => {
      this.portAccess = saved;
      if (!saved) for (const close of this.portClosers) close();
    });
    return { enabled };
  }

  /** Whether phones may connect through public tunnels. Read at request time by the ingress. */
  allowsPhonesOverPublic(): boolean {
    return this.phonesOverPublic;
  }

  async setPhonesOverPublic(
    input: Record<string, unknown>,
  ): Promise<{ phonesOverPublic: boolean }> {
    this.phonesOverPublic = await this.setOptIn("phones.json", input);
    return { phonesOverPublic: this.phonesOverPublic };
  }

  /** Whether external MCP clients may use the public tunnels. Read on every request. */
  allowsRemoteMcp(): boolean {
    return this.remoteMcp;
  }

  async setRemoteMcp(input: Record<string, unknown>): Promise<{ remoteMcp: boolean }> {
    this.remoteMcp = await this.setOptIn("remote-mcp.json", input);
    return { remoteMcp: this.remoteMcp };
  }

  /** Origins of live, owned https Host tunnels, whatever the provider. */
  publicHostOrigins(): string[] {
    return this.records
      .filter(
        (record) =>
          record.target === "host" &&
          record.state === "ready" &&
          this.owned.has(record.id) &&
          record.publicUrl?.startsWith("https://"),
      )
      .map((record) => record.publicUrl!);
  }

  /** Live public Host addresses a phone may use; none unless the owner allowed it. */
  publicPhoneUrls(): string[] {
    return this.phonesOverPublic ? this.publicHostOrigins() : [];
  }

  /** Public origins remote MCP clients may use (issuer and resource); none while off. */
  remoteMcpOrigins(): string[] {
    return this.remoteMcp ? this.publicHostOrigins() : [];
  }

  /** Only a live, owned Host tunnel may be advertised. */
  publicHostUrl(): string | undefined {
    return this.records.find(
      (record) =>
        record.provider === "cloudflare" &&
        record.target === "host" &&
        record.state === "ready" &&
        this.owned.has(record.id),
    )?.publicUrl;
  }

  /** Only real I/O failures keep the control lane closed; damaged state is repaired here. */
  private async load(): Promise<void> {
    const path = join(this.directory, "state.json");
    let bytes: Buffer;
    try {
      bytes = await readFile(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    const manifest = this.inspectManifest(bytes);
    if (manifest.kind === "foreign") {
      // Another environment's manifest is evidence: keep it aside, never adopt or delete it.
      await moveAside(
        this.directory,
        `state.foreign-${safeLabel(manifest.environmentId)}`,
        ".json",
        path,
      );
      this.records = [];
    } else {
      if (manifest.kind === "damaged") {
        // Keep the damaged bytes as evidence before the salvaged manifest replaces them.
        await moveAside(this.directory, `state.json.corrupt-${timestampLabel()}`, "", path);
        await pruneCorruptCopies(this.directory);
        this.repair = { repaired: true, dropped: manifest.dropped };
      }
      this.records = manifest.records;
    }
    await this.persist();
  }

  /** Classify saved state without trusting it. Salvaged records are listed, never executed. */
  private inspectManifest(bytes: Buffer): ManifestVerdict {
    const damaged: ManifestVerdict = { kind: "damaged", records: [], dropped: 0 };
    if (bytes.length > MAX_STATE_BYTES) return damaged;
    let saved: unknown;
    try {
      saved = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes));
    } catch {
      return damaged;
    }
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return damaged;
    const manifest = saved as Record<string, unknown>;
    if (typeof manifest.environmentId === "string" && manifest.environmentId !== this.environmentId)
      return { kind: "foreign", environmentId: manifest.environmentId };
    if (
      manifest.version !== 1 ||
      manifest.environmentId !== this.environmentId ||
      !Array.isArray(manifest.tunnels)
    )
      return damaged;
    const records: ExternalTunnel[] = [];
    let dropped = 0;
    for (const entry of manifest.tunnels) {
      const record = this.restoreRecord(entry);
      if (record && records.length < MAX_RECORDS) records.push(record);
      else dropped++;
    }
    return dropped === 0 ? { kind: "current", records } : { kind: "damaged", records, dropped };
  }

  /** Copy only the public contract of one saved record, never its process ownership. */
  private restoreRecord(entry: unknown): ExternalTunnel | undefined {
    try {
      const record = entry as ExternalTunnel;
      if (
        !record ||
        !/^[a-f0-9-]{36}$/.test(record.id) ||
        !TUNNEL_PROVIDERS.includes(record.provider) ||
        !["host", "dev-server"].includes(record.target) ||
        !["starting", "ready", "stopping", "stopped", "error", "interrupted"].includes(
          record.state,
        ) ||
        !Number.isFinite(record.startedAt)
      )
        return undefined;
      return {
        id: record.id,
        provider: record.provider,
        target: record.target,
        localUrl: tunnelLocalUrl(record.localUrl),
        startedAt: record.startedAt,
        state: tunnelActive(record.state) ? "interrupted" : record.state,
        ...(tunnelActive(record.state)
          ? { issue: "host-restarted" as const }
          : record.issue && TUNNEL_ISSUES.includes(record.issue)
            ? { issue: record.issue }
            : {}),
      };
    } catch {
      return undefined;
    }
  }

  private async persist(): Promise<void> {
    try {
      const path = join(this.directory, "state.json");
      await writeFileAtomic(
        path,
        JSON.stringify({ version: 1, environmentId: this.environmentId, tunnels: this.records }),
        { mode: 0o600 },
      );
    } catch {
      throw new TunnelError("storage-unavailable");
    }
  }

  status(): Promise<TunnelStatus> {
    return this.serialized(async () => {
      await this.initialize();
      const providers = await Promise.all(
        TUNNEL_PROVIDERS.map(async (provider) => {
          const installed = !!(await this.dependencies.executable(provider).catch(() => undefined));
          if (provider !== "ngrok")
            return { provider, installed, credential: "not-required" as const };
          try {
            const credential = await this.dependencies.credentials.get("ngrok");
            return {
              provider,
              installed,
              credential: credential?.accessToken ? ("saved" as const) : ("missing" as const),
            };
          } catch {
            return { provider, installed, credential: "unavailable" as const };
          }
        }),
      );
      return {
        automaticHostAccess: this.automatic.cloudflare.enabled,
        phonesOverPublic: this.phonesOverPublic,
        environmentId: this.environmentId,
        hostLocalUrl: tunnelLocalUrl(this.hostUrl()),
        providers,
        tunnels: this.records.map((record) => ({
          ...record,
          canStop: this.active(record.id) || this.reopens(record),
        })),
        publicReachability: "unverified",
        ...(this.repair ? { repair: { ...this.repair } } : {}),
      };
    });
  }

  /**
   * The Tailscale record that stands for an address kept open but down right now. It can be
   * stopped, or nothing would end the retries. Cloudflare has its own switch for that.
   */
  private reopens(record: ExternalTunnel): boolean {
    return (
      this.automatic.tailscale.enabled &&
      record === this.records.findLast((entry) => entry.provider === "tailscale")
    );
  }

  credential(input: Record<string, unknown>): Promise<{ saved: boolean }> {
    return this.serialized(async () => {
      await this.initialize();
      if (input.provider !== "ngrok") throw new TunnelError("credential-missing");
      // Empty input explicitly forgets this host's saved token.
      const token = input.token;
      if (typeof token !== "string" || token.length > 4096 || /[^!-~]/.test(token))
        throw new TunnelError("credential-missing");
      try {
        if (token) await this.dependencies.credentials.set("ngrok", { accessToken: token });
        else await this.dependencies.credentials.delete("ngrok");
      } catch {
        throw new TunnelError("credential-store-unavailable");
      }
      return { saved: !!token };
    });
  }

  /** The CLI download runs between two lane turns, so status and stop stay responsive meanwhile. */
  async start(input: Record<string, unknown> | TunnelStart): Promise<ExternalTunnel> {
    const begun = await this.serialized(() => this.begin(input));
    if (!begun.install) return begun.record;
    const { record, install, holder } = begun;
    let program: string | undefined;
    try {
      program = await this.installCli(install.abort.signal);
    } catch {
      // A failed or cancelled download leaves no program; finish decides which it was.
    }
    return this.serialized(() => this.finish(record, install, program, holder));
  }

  /** Lane turn two: launch only if this exact preparation is still the live one. */
  private async finish(
    record: ExternalTunnel,
    install: PendingInstall,
    program: string | undefined,
    holder?: string,
  ): Promise<ExternalTunnel> {
    // Stopped or closed during the download: the stopper already recorded the outcome.
    if (this.pending.get(record.id) !== install) return { ...record };
    if (this.closing) {
      this.cancelPending(record, install);
      return { ...record };
    }
    this.pending.delete(record.id);
    const launched = await this.launchRecord(record, program);
    return holder && this.active(record.id) ? { ...launched, leased: true } : launched;
  }

  private async failRecord(
    record: ExternalTunnel,
    issue: ExternalTunnel["issue"],
  ): Promise<ExternalTunnel> {
    this.holders.delete(record.id);
    record.state = "error";
    record.issue = issue;
    await this.persist();
    return { ...record };
  }

  private async begin(
    input: Record<string, unknown> | TunnelStart,
  ): Promise<{ record: ExternalTunnel; install?: PendingInstall; holder?: string }> {
    await this.initialize();
    if (this.closing) throw new TunnelError("process-error");
    if (
      !TUNNEL_PROVIDERS.includes(input.provider as TunnelProvider) ||
      !["host", "dev-server"].includes(String(input.target))
    )
      throw new TunnelError("invalid-target");
    const provider = input.provider as TunnelProvider;
    const target = input.target as TunnelStart["target"];
    const holder = this.parseHolder(input.holder);
    const lease = holder ?? "manual";
    // Funnel publishes this Host only; a dev server is never put on the internet through it.
    if (provider === "tailscale" && target !== "host") throw new TunnelError("invalid-target");
    if (input.automatic !== undefined) {
      if (input.automatic !== true || !keepsOpen(provider) || target !== "host")
        throw new TunnelError("invalid-target");
    }
    const host = tunnelLocalUrl(this.hostUrl());
    const localUrl = target === "host" ? host : tunnelLocalUrl(input.localUrl);
    if (
      target === "host" &&
      input.localUrl !== undefined &&
      tunnelLocalUrl(input.localUrl) !== host
    )
      throw new TunnelError("invalid-target");
    const hostPort = new URL(host).port || "80";
    const localPort = new URL(localUrl).port || (localUrl.startsWith("https:") ? "443" : "80");
    if (
      target === "dev-server" &&
      (localPort === hostPort || this.dependencies.reservedPorts().includes(localPort))
    )
      throw new TunnelError("host-target-required");
    if (input.automatic === true && keepsOpen(provider)) await this.setAutomatic(provider, true);
    // A start still preparing its CLI counts: a second request joins it, never a second download.
    const existing = this.records.find(
      (record) =>
        this.active(record.id) &&
        record.provider === provider &&
        record.target === target &&
        record.localUrl === localUrl,
    );
    if (existing) {
      this.addHolder(existing.id, lease);
      return {
        record: { ...existing, reused: true, ...(holder ? { leased: true } : {}) },
      };
    }
    if (this.owned.size + this.pending.size >= MAX_ACTIVE) throw new TunnelError("process-error");
    const record: ExternalTunnel = {
      id: randomUUID(),
      provider,
      target,
      localUrl,
      state: "starting",
      startedAt: Date.now(),
    };
    while (this.records.length >= MAX_RECORDS) {
      const removable = this.records.findIndex((entry) => !this.active(entry.id));
      if (removable < 0) throw new TunnelError("process-error");
      this.records.splice(removable, 1);
    }
    this.records.push(record);
    this.addHolder(record.id, lease);
    let program: string | undefined;
    try {
      program = await this.dependencies.executable(provider);
    } catch {
      return { record: await this.failRecord(record, "cli-missing") };
    }
    if (!program && provider === "cloudflare") {
      // Release the lane: status and stop must not wait for the download.
      const install: PendingInstall = { abort: new AbortController() };
      this.pending.set(record.id, install);
      return {
        record: holder ? { ...record, leased: true } : record,
        install,
        holder,
      };
    }
    const launched = await this.launchRecord(record, program);
    return {
      record: holder && this.active(record.id) ? { ...launched, leased: true } : launched,
    };
  }

  /** Lane work shared by both start turns: credential, origin probe, config, launch. */
  private async launchRecord(
    record: ExternalTunnel,
    program: string | undefined,
  ): Promise<ExternalTunnel> {
    const { provider, localUrl } = record;
    if (!program) return this.failRecord(record, "cli-missing");
    let token: string | undefined;
    if (provider === "ngrok") {
      try {
        token = (await this.dependencies.credentials.get("ngrok"))?.accessToken;
      } catch {
        return this.failRecord(record, "credential-store-unavailable");
      }
      if (!token) return this.failRecord(record, "credential-missing");
    }
    if (!(await this.dependencies.probe(localUrl).catch(() => false)))
      return this.failRecord(record, "origin-unreachable");
    let funnelPort: number | undefined;
    if (provider === "tailscale") {
      try {
        funnelPort = await this.dependencies.funnelPort(program);
      } catch {
        return this.failRecord(record, "connection-failed");
      }
      if (!funnelPort) return this.failRecord(record, "funnel-ports-busy");
    }
    const config = join(this.directory, `${provider}.yml`);
    try {
      // Configs isolate global CLI settings and contain no credentials.
      if (provider !== "tailscale")
        await writeFile(
          config,
          provider === "ngrok"
            ? 'version: "3"\nagent:\n  web_addr: false\n  update_check: false\n'
            : "{}\n",
          { mode: 0o600 },
        );
      await this.persist();
    } catch {
      return this.failRecord(record, "storage-unavailable");
    }
    try {
      const child = this.dependencies.launch(
        tunnelCommand(provider, program, localUrl, config, token, funnelPort),
        (event) => {
          void this.serialized(() => this.event(record.id, event)).catch(() => {
            // Fail closed if recording state becomes impossible.
            record.state = "error";
            record.issue = "storage-unavailable";
            delete record.publicUrl;
            void this.owned
              .get(record.id)
              ?.stop()
              .catch(() => {});
          });
        },
      );
      this.owned.set(record.id, child);
    } catch {
      return this.failRecord(record, "process-error");
    }
    return { ...record };
  }

  private async event(id: string, event: TunnelEvent): Promise<void> {
    const record = this.records.find((entry) => entry.id === id);
    if (!record || !this.owned.has(id)) return;
    if (event.type === "ready" && record.state === "starting") {
      const publicUrl = tunnelPublicUrl(record.provider, event.publicUrl);
      if (!publicUrl) return;
      record.state = "ready";
      record.publicUrl = publicUrl;
    } else if (event.type === "error" && record.state !== "stopping") {
      record.state = "error";
      record.issue ??= TUNNEL_ISSUES.includes(event.issue) ? event.issue : "process-error";
      const approvalUrl =
        record.issue === "approval-required" && typeof event.approvalUrl === "string"
          ? tailscaleApprovalUrl(event.approvalUrl)
          : undefined;
      if (approvalUrl) record.approvalUrl = approvalUrl;
      delete record.publicUrl;
      // Do not await here: exit events also use the serialized control lane.
      void this.owned
        .get(id)
        ?.stop()
        .catch(() => {
          void this.serialized(async () => {
            if (!this.owned.has(id)) return;
            record.issue = "stop-failed";
            await this.persist();
          }).catch(() => {});
        });
    } else if (event.type === "exit") {
      this.owned.delete(id);
      this.holders.delete(id);
      delete record.publicUrl;
      if (record.state === "stopping" || record.issue === "stop-failed") {
        record.state = "stopped";
        delete record.issue;
      } else if (tunnelActive(record.state)) {
        record.state = "error";
        record.issue = "unexpected-exit";
      }
    }
    await this.persist();
  }

  stop(input: Record<string, unknown>): Promise<ExternalTunnel> {
    return this.serialized(async () => {
      await this.initialize();
      if (input.automatic === true) {
        await this.setAutomatic("cloudflare", false);
        const active = this.records.find(
          (entry) =>
            entry.provider === "cloudflare" && entry.target === "host" && this.active(entry.id),
        );
        if (active) input = { ...input, id: active.id };
        else
          return {
            id: "",
            provider: "cloudflare",
            target: "host",
            localUrl: tunnelLocalUrl(this.hostUrl()),
            state: "stopped",
            startedAt: Date.now(),
          };
      }
      const record = this.records.find((entry) => entry.id === input.id);
      if (!record) throw new TunnelError("invalid-target");
      const holder = this.parseHolder(input.holder);
      if (holder) {
        const holders = this.holders.get(record.id);
        holders?.delete(holder);
        if (holders && holders.size > 0) return { ...record, retained: true };
        this.holders.delete(record.id);
      } else {
        this.holders.delete(record.id);
      }
      const reopened = this.reopens(record);
      const hasOtherActive = this.records.some(
        (entry) =>
          entry.id !== record.id &&
          entry.provider === record.provider &&
          entry.target === "host" &&
          this.active(entry.id) &&
          (this.holders.get(entry.id)?.size ?? 0) > 0,
      );
      if (
        keepsOpen(record.provider) &&
        record.target === "host" &&
        this.automatic[record.provider].enabled &&
        (!holder || !hasOtherActive)
      )
        await this.setAutomatic(record.provider, false);
      const preparing = this.pending.get(record.id);
      if (preparing) {
        // No process exists yet: cancelling the preparation fences the launch.
        this.cancelPending(record, preparing);
        await this.persist();
        return { ...record };
      }
      const child = this.owned.get(record.id);
      if (!child) {
        // Restarted records convey no authority to kill; one kept open only stops coming back.
        if (reopened) {
          record.state = "stopped";
          delete record.issue;
          delete record.approvalUrl;
          await this.persist();
        }
        return { ...record };
      }
      record.state = "stopping";
      delete record.publicUrl;
      // A broken manifest must never prevent stopping an owned public tunnel.
      await this.persist().catch(() => {});
      try {
        await child.stop();
        this.owned.delete(record.id);
        record.state = "stopped";
        delete record.issue;
      } catch {
        record.state = "error";
        record.issue = "stop-failed";
      }
      await this.persist();
      return { ...record };
    });
  }

  close(): Promise<void> {
    this.closing = true;
    clearTimeout(this.automaticTimer);
    return this.serialized(async () => {
      for (const [id, install] of Array.from(this.pending)) {
        const record = this.records.find((entry) => entry.id === id);
        if (record) this.cancelPending(record, install);
        else {
          this.pending.delete(id);
          install.abort.abort();
        }
      }
      for (const [id, child] of this.owned) {
        const record = this.records.find((entry) => entry.id === id)!;
        delete record.publicUrl;
        try {
          await child.stop();
          record.state = "stopped";
          delete record.issue;
          this.owned.delete(id);
        } catch {
          record.state = "error";
          record.issue = "stop-failed";
        }
      }
      this.holders.clear();
      if (this.initialized) await this.persist();
    });
  }
}
