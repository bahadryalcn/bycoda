import { randomUUID } from "node:crypto";
import { isAbsolute, join, resolve } from "node:path";
import type { z } from "zod";
import type {
  DecisionAssistParams,
  DecisionAssistResult,
} from "../../src/shared/model/host-contracts/decision-assist";
import type {
  DecisionCatalogEntrySchema,
  DecisionManualVerifyParamsSchema,
  DecisionManualVerifyResultSchema,
} from "../../src/shared/model/host-contracts/decision-models";
import { elapsedSince } from "../../src/shared/lib/time/timestamps";
import type { SecretValueStore } from "../secrets/secret-store";
import { type AdapterTransport, isAllowedAuthHeader } from "./contract-adapters/common";
import { assertEndpointAllowed } from "./contract-adapters/http";
import { type CatalogProvider, loadCatalog } from "./catalog";
import { MAX_DECISION_SOURCES, requireDecisionConfig, saveDecisionConfig } from "./decision-config";
import { runDecisionAssist } from "./decision-assist";
import { planRoute } from "./router";
import { createDecisionGateway, type DecisionGateway } from "./decision-gateway";
import type {
  DecisionConfig,
  DecisionEvaluation,
  DecisionRequest,
  DecisionResult,
  DecisionRouting,
  DecisionService,
  DecisionSource,
  DecisionSourceInput,
  DecisionSourceTest,
  DiscoveryResult,
  HardwareInfo,
  LocalRecommendation,
  LocalStatus,
} from "./decision-types";
import * as discovery from "./discovery";
import { assertLoopback, probeRequest } from "./contract-probe";
import { readHardware } from "./hardware";
import {
  type InstallPlan,
  type InstallState,
  createLocalInstaller,
  type LocalInstaller,
} from "./local-install";
import {
  verifyEndpoint,
  verifyInstallationFolder,
  verifyModelFile,
  verifyModelInstallation,
} from "./manual-verify";

const CONFIG_FILE = "config.json";
const LOCAL_FOLDER = "local";
const SCAN_TIMEOUT_MS = 30_000;
/**
 * How long an empty scan answer is trusted before a first open may scan again. The machine can
 * gain a model or runtime at any time, so the owner can also rescan explicitly.
 */
const EMPTY_SCAN_TTL_MS = 24 * 60 * 60 * 1000;

/** The last finished scan, tagged with the discovery settings it ran under. */
type ScanCache = { result: DiscoveryResult; scannedAt: number; scope: string };

/** A scan answers for these ports and folders only; changing either makes an empty answer stale. */
function scanScope(settings: DecisionConfig["discovery"]): string {
  return JSON.stringify([
    [...settings.extraPorts].sort((a, b) => a - b),
    [...settings.extraFolders].sort(),
  ]);
}

export type DecisionModelsServiceOptions = {
  /** The decision-models folder: holds config.json, the secret vault and local model folders. */
  directory: string;
  secrets: SecretValueStore;
  /** Text runner for llm-structured sources, given the source's harness. Without it those sources are unavailable. */
  runTextPrompt?: AdapterTransport["runTextPrompt"];
  /** Tests inject a fake; production uses the bundled catalog and the real local runtime. */
  localInstaller?: LocalInstaller;
  /** Wall-clock milliseconds; tests inject a fake to age the discovery cache. */
  now?: () => number;
  /** HTTP fetcher; tests inject a mock to avoid real network calls. */
  fetcher?: typeof fetch;
};

export type CatalogEntry = z.output<typeof DecisionCatalogEntrySchema>;
export type ManualVerifyInput = z.output<typeof DecisionManualVerifyParamsSchema>;
export type ManualVerifyResult = z.output<typeof DecisionManualVerifyResultSchema>;
export type DiscoverySettings = DecisionConfig["discovery"];

const secretRefFor = (sourceId: string) => `decision-models.${sourceId}`;

/** System One path of each adapter, appended to the loopback address a local runtime reports. */
const LOCAL_PATHS: Partial<Record<DecisionSource["adapter"], string>> = {
  systemone: "/v1/systemone",
  custom: "/v1/systemone",
  "ollama-systemone": "/api/systemone",
  decisions: "/v1/decisions",
};

const KIND_BY_TYPE = { hosted_api: "api", gateway: "gateway", local_runtime: "local" } as const;

/** Only providers with a known contract adapter and type are listed; the rest cannot be connected. */
function catalogEntries(providers: CatalogProvider[]): CatalogEntry[] {
  return providers.flatMap((provider) => {
    if (!provider.adapter || !provider.type) return [];
    return [
      {
        id: provider.id,
        name: provider.name,
        kind: KIND_BY_TYPE[provider.type],
        adapter: provider.adapter,
        ...(provider.defaultEndpoint ? { endpoint: provider.defaultEndpoint } : {}),
        verified: provider.verified,
        ...(provider.docsUrl ? { docsUrl: provider.docsUrl } : {}),
        ...(provider.models.length > 0
          ? {
              models: provider.models.map((model) => ({
                id: model.id,
                name: model.name,
                verified: model.verified,
              })),
            }
          : {}),
      },
    ];
  });
}

function assertKeyHeader(name: string | undefined): void {
  if (name !== undefined && !isAllowedAuthHeader(name)) throw new Error("Invalid key header name.");
}

function assertEndpoint(endpoint: string | undefined): void {
  if (endpoint !== undefined) assertEndpointAllowed(endpoint);
}

function sameFilePath(a: string, b: string): boolean {
  const left = resolve(a);
  const right = resolve(b);
  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function withoutSourceRouting(routing: DecisionRouting, sourceId: string): DecisionRouting {
  return Object.fromEntries(
    Object.entries(routing).flatMap(([task, route]) =>
      route
        ? [[task, { ...route, sourceIds: route.sourceIds.filter((id) => id !== sourceId) }]]
        : [],
    ),
  ) as DecisionRouting;
}

/** Facade used by owner RPC and, later, Social and AI tools. Keys never enter the config file. */
export class DecisionModelsService implements DecisionService {
  private readonly directory: string;
  private readonly configPath: string;
  private readonly secrets: SecretValueStore;
  private readonly gateway: DecisionGateway;
  private readonly installer: LocalInstaller;
  private readonly fetcher?: typeof fetch;
  private queue: Promise<unknown> = Promise.resolve();
  private lastScan?: ScanCache;
  private activeScan?: { controller: AbortController; promise: Promise<DiscoveryResult> };
  private readonly now: () => number;

  constructor(options: DecisionModelsServiceOptions) {
    this.directory = options.directory;
    this.now = options.now ?? Date.now;
    this.configPath = join(options.directory, CONFIG_FILE);
    this.secrets = options.secrets;
    this.fetcher = options.fetcher;
    this.installer =
      options.localInstaller ??
      createLocalInstaller({
        root: join(options.directory, LOCAL_FOLDER),
        catalog: loadCatalog,
        onInstalled: (modelId) => this.registerInstalled(modelId),
      });
    this.gateway = createDecisionGateway({
      loadConfig: () => requireDecisionConfig(this.configPath),
      secrets: this.secrets,
      runTextPrompt: options.runTextPrompt,
      fetcher: options.fetcher,
      resolveEndpoint: (source) => this.localAddress(source),
      touchLocal: (sourceId) => this.installer.touch(sourceId),
    });
  }

  decide(request: DecisionRequest): Promise<DecisionResult> {
    return this.gateway.decide(request);
  }

  /** Advisory decision helper using only explicitly enabled remote HTTPS API routes. */
  assist(params: DecisionAssistParams): Promise<DecisionAssistResult> {
    return runDecisionAssist(this.gateway, params);
  }

  async listSources(options?: { includeManaged?: boolean }): Promise<DecisionSource[]> {
    const sources = (await this.load()).sources;
    const includeManaged = options?.includeManaged === true;
    return Promise.all(sources.map((source) => this.projectLocalSource(source, includeManaged)));
  }

  /**
   * Projects live installer liveness (and, when opted in, verified installer ownership) onto copies
   * of local sources without writing runtime state to config.json. External services and stored
   * error/missing states keep their persisted semantics.
   */
  private async projectLocalSource(
    source: DecisionSource,
    includeManaged: boolean,
  ): Promise<DecisionSource> {
    if (source.kind !== "local") return source;
    let next = source;
    if (source.local?.runtimePath && typeof this.installer.status === "function") {
      const live = await this.installer.status(source);
      if (live.state === "running") next = { ...next, status: "ready" };
      else if (live.state === "stopped") {
        if (source.status !== "error") next = { ...next, status: "stopped" };
      } else if (live.state === "error") next = { ...next, status: "error" };
      else if (source.status === "ready") next = { ...next, status: "stopped" };
    }
    if (
      includeManaged &&
      source.local?.modelPath &&
      typeof this.installer.isManagedInstall === "function" &&
      (await this.installer.isManagedInstall(source))
    ) {
      next = { ...next, managedInstall: true };
    }
    return next;
  }

  async addSource(input: DecisionSourceInput, apiKey?: string): Promise<DecisionSource> {
    assertKeyHeader(input.authHeader);
    assertEndpoint(input.endpoint);
    const id = `src-${randomUUID()}`;
    let secretRef: string | undefined;
    if (apiKey !== undefined) {
      secretRef = secretRefFor(id);
      await this.secrets.set(secretRef, apiKey);
    }
    try {
      return await this.mutate((config) => {
        if (config.sources.length >= MAX_DECISION_SOURCES)
          throw new Error("Too many decision sources.");
        const source: DecisionSource = {
          ...input,
          id,
          status: "unknown",
          ...(secretRef ? { secretRef } : {}),
        };
        return { config: { ...config, sources: [...config.sources, source] }, result: source };
      });
    } catch (error) {
      if (secretRef !== undefined) await this.secrets.delete(secretRef).catch(() => undefined);
      throw error;
    }
  }

  async updateSource(
    id: string,
    patch: Partial<DecisionSourceInput>,
    apiKey?: string,
  ): Promise<DecisionSource> {
    assertKeyHeader(patch.authHeader);
    assertEndpoint(patch.endpoint);
    const updated = await this.mutate((config) => {
      const index = config.sources.findIndex((source) => source.id === id);
      if (index < 0) throw new Error("Decision source not found.");
      const current = config.sources[index];
      const secretRef = apiKey === undefined ? current.secretRef : secretRefFor(id);
      const source: DecisionSource = {
        ...current,
        ...patch,
        id,
        ...(secretRef ? { secretRef } : {}),
      };
      const sources = config.sources.map((entry, position) =>
        position === index ? source : entry,
      );
      return { config: { ...config, sources }, result: source };
    });
    // Saved before the key is stored: a failed store leaves a reference the user can re-key.
    if (apiKey !== undefined) await this.secrets.set(secretRefFor(id), apiKey);
    return updated;
  }

  async removeSource(id: string): Promise<{ removed: boolean }> {
    const secretRef = await this.mutate((config) => {
      const source = config.sources.find((entry) => entry.id === id);
      if (!source) throw new Error("Decision source not found.");
      return {
        config: {
          ...config,
          sources: config.sources.filter((entry) => entry !== source),
          routing: withoutSourceRouting(config.routing, id),
        },
        result: source.secretRef,
      };
    });
    if (secretRef !== undefined) await this.secrets.delete(secretRef).catch(() => undefined);
    return { removed: true };
  }

  async testSource(id: string): Promise<DecisionSourceTest> {
    await this.requireSource(id);
    return this.gateway.test(id);
  }

  async evaluateSource(id: string): Promise<DecisionEvaluation> {
    await this.requireSource(id);
    return this.gateway.evaluate(id);
  }

  async scanDiscovery(): Promise<DiscoveryResult> {
    if (this.activeScan) return this.activeScan.promise;
    const controller = new AbortController();
    // A scan that throws (damaged config, Host error) caches nothing, so the failure stays visible.
    const promise = this.load()
      .then(async (config) => {
        const result = await discovery.scan(
          config,
          AbortSignal.any([controller.signal, AbortSignal.timeout(SCAN_TIMEOUT_MS)]),
        );
        const scope = scanScope(config.discovery);
        const sameScope = this.lastScan?.scope === scope;
        const keptEarlier =
          result.incomplete &&
          result.found.length === 0 &&
          sameScope &&
          (this.lastScan?.result.found.length ?? 0) > 0;
        if (keptEarlier && this.lastScan) {
          this.lastScan = {
            result: { ...result, found: this.lastScan.result.found },
            scannedAt: this.lastScan.scannedAt,
            scope: this.lastScan.scope,
          };
        } else {
          this.lastScan = {
            result,
            scannedAt: this.now(),
            scope,
          };
        }
        return { ...this.lastScan.result, scannedAt: this.lastScan.scannedAt };
      })
      .finally(() => {
        if (this.activeScan?.controller === controller) this.activeScan = undefined;
      });
    this.activeScan = { controller, promise };
    return promise;
  }

  cancelDiscovery(): { cancelled: boolean } {
    const cancelled = !!this.activeScan && !this.activeScan.controller.signal.aborted;
    this.activeScan?.controller.abort();
    return { cancelled };
  }

  /**
   * The cached answer of the last finished scan. `scannedAt` is present only while the answer is
   * trusted: candidates found are always shown, but an empty answer (including an incomplete one,
   * which keeps `incomplete` so it stays visible) expires with the TTL or when the scan ports or
   * folders change. Without `scannedAt` the caller may scan; `scanDiscovery` itself never reads this cache.
   */
  async discoveryResults(): Promise<DiscoveryResult> {
    const cached = this.lastScan;
    if (!cached) return { found: [] };
    const answer = { ...cached.result, scannedAt: cached.scannedAt };
    if (cached.result.found.length > 0) return answer;
    const settings = (await this.load()).discovery;
    const fresh =
      cached.scope === scanScope(settings) &&
      elapsedSince(cached.scannedAt, this.now()) < EMPTY_SCAN_TTL_MS;
    return fresh ? answer : { found: [] };
  }

  async discoverySettings(): Promise<DiscoverySettings> {
    return (await this.load()).discovery;
  }

  async updateDiscoverySettings(patch: Partial<DiscoverySettings>): Promise<DiscoverySettings> {
    if (patch.extraFolders?.some((folder) => !isAbsolute(folder)))
      throw new Error("Scan folders must be absolute paths.");
    return this.mutate((config) => {
      const discovery = {
        extraPorts: patch.extraPorts ?? config.discovery.extraPorts,
        extraFolders: patch.extraFolders ?? config.discovery.extraFolders,
      };
      return { config: { ...config, discovery }, result: discovery };
    });
  }

  async getFirstRun(): Promise<{ dismissed: boolean }> {
    return { dismissed: (await this.load()).firstRunDismissed };
  }

  setFirstRun(dismissed: boolean): Promise<{ dismissed: boolean }> {
    return this.mutate((config) => ({
      config: { ...config, firstRunDismissed: dismissed },
      result: { dismissed },
    }));
  }

  /** Checks one owner-chosen file, folder or address. Nothing is added or connected here. */
  async verifyManual(input: ManualVerifyInput): Promise<ManualVerifyResult> {
    if (input.kind === "model_file")
      return { kind: input.kind, ...(await verifyModelFile(input.path, loadCatalog())) };
    if (input.kind === "installation_folder")
      return { kind: input.kind, ...(await verifyInstallationFolder(input.path, loadCatalog())) };
    if (input.kind === "model_installation")
      return {
        kind: "installation_folder",
        ...(await verifyModelInstallation(input.path, loadCatalog())),
      };
    return {
      kind: input.kind,
      ...(await verifyEndpoint(input.url, {
        fetchImpl: this.fetcher ?? ((url, init) => fetch(url, init)),
      })),
    };
  }

  hardware(): Promise<HardwareInfo> {
    return readHardware({ diskPath: this.directory });
  }

  recommendLocal(): Promise<LocalRecommendation> {
    return this.installer.recommend();
  }

  localPlan(modelId: string): Promise<InstallPlan> {
    return this.installer.plan(modelId);
  }

  /** The installer refuses without the confirmation. A verified install adds the model as a stopped local source. */
  async installLocal(input: { modelId: string; confirm: string }): Promise<LocalStatus> {
    const status = await this.installer.install(input);
    if (status.state === "installed") await this.registerInstalled(input.modelId);
    return status;
  }

  /**
   * Starts the install and returns at once, for callers that cannot hold a request open for a
   * multi-GB download. A finished install is already registered as a source when it reports success.
   */
  startInstallLocal(input: { modelId: string; confirm: string }): Promise<InstallState> {
    return this.installer.startInstall(input);
  }

  /** Bytes of the running install of a model, or how its last install ended. */
  installState(modelId: string): InstallState {
    return this.installer.installState(modelId);
  }

  cancelInstall(modelId: string): { cancelled: boolean } {
    return { cancelled: this.installer.cancelInstall(modelId) };
  }

  /** Prepare only the source a firstLocalOnly request would use. Never install or reroute. */
  async warmLocal(taskType: DecisionRequest["taskType"]): Promise<LocalStatus> {
    const [first] = planRoute(await this.load(), taskType, true, { localOnly: true });
    if (!first) return { state: "not_installed" };
    const source = first.source;
    if (!source.local?.runtimePath) return this.installer.status(source);
    const endpoint = await this.localAddress(source);
    return { state: endpoint ? "running" : "error", sourceId: source.id };
  }

  async startLocal(sourceId: string): Promise<LocalStatus> {
    return this.installer.start(await this.requireSource(sourceId));
  }

  async stopLocal(sourceId: string): Promise<LocalStatus> {
    await this.requireSource(sourceId);
    return this.installer.stop(sourceId);
  }

  async uninstallLocal(sourceId: string): Promise<LocalStatus> {
    const config = await this.load();
    const source = config.sources.find((entry) => entry.id === sourceId);
    if (!source) throw new Error("Decision source not found.");
    const owned =
      typeof this.installer.isManagedInstall === "function" &&
      (await this.installer.isManagedInstall(source));
    if (!owned)
      throw new Error(
        "Only models installed by Bycoda can be uninstalled. Remove the source instead.",
      );
    const modelPath = source.local?.modelPath;
    const affected = modelPath
      ? config.sources.filter(
          (entry) =>
            entry.id === source.id ||
            (entry.local?.modelPath !== undefined &&
              sameFilePath(entry.local.modelPath, modelPath)),
        )
      : [source];
    for (const other of affected) {
      if (other.id !== source.id) await this.installer.stop(other.id);
    }
    const status = await this.installer.uninstall(source);
    // Reconcile every saved source and task route referencing the deleted managed file.
    const affectedIds = new Set(affected.map((entry) => entry.id));
    const secretRefs = await this.mutate((current) => {
      const removed = current.sources.filter(
        (entry) =>
          affectedIds.has(entry.id) ||
          (modelPath !== undefined &&
            entry.local?.modelPath !== undefined &&
            sameFilePath(entry.local.modelPath, modelPath)),
      );
      const removedIds = new Set(removed.map((entry) => entry.id));
      let routing = current.routing;
      for (const id of removedIds) routing = withoutSourceRouting(routing, id);
      return {
        config: {
          ...current,
          sources: current.sources.filter((entry) => !removedIds.has(entry.id)),
          routing,
        },
        result: removed
          .map((entry) => entry.secretRef)
          .filter((ref): ref is string => ref !== undefined),
      };
    });
    for (const ref of secretRefs) await this.secrets.delete(ref).catch(() => undefined);
    return status;
  }

  /** Host shutdown: stops the model servers this Host started. Servers the owner runs are untouched. */
  close(): Promise<void> {
    return this.installer.close();
  }

  async localStatus(sourceId: string): Promise<LocalStatus> {
    return this.installer.status(await this.requireSource(sourceId));
  }

  async getRouting(): Promise<{ routing: DecisionRouting; localOnlyPersonalData: boolean }> {
    const config = await this.load();
    return { routing: config.routing, localOnlyPersonalData: config.localOnlyPersonalData };
  }

  setRouting(patch: {
    routing?: DecisionRouting;
    localOnlyPersonalData?: boolean;
  }): Promise<{ routing: DecisionRouting; localOnlyPersonalData: boolean }> {
    return this.mutate((config) => {
      const next: DecisionConfig = {
        ...config,
        routing: patch.routing ?? config.routing,
        localOnlyPersonalData: patch.localOnlyPersonalData ?? config.localOnlyPersonalData,
      };
      return {
        config: next,
        result: { routing: next.routing, localOnlyPersonalData: next.localOnlyPersonalData },
      };
    });
  }

  catalog(): { version: number; entries: CatalogEntry[] } {
    const catalog = loadCatalog();
    return { version: catalog.version, entries: catalogEntries(catalog.providers) };
  }

  /** Settings reads fail with DecisionConfigDamagedError instead of showing defaults as the owner's config. */
  private load(): Promise<DecisionConfig> {
    return requireDecisionConfig(this.configPath);
  }

  private async requireSource(id: string): Promise<DecisionSource> {
    const source = (await this.load()).sources.find((entry) => entry.id === id);
    if (!source) throw new Error("Decision source not found.");
    return source;
  }

  /** Loopback address of a local source. An installed source whose runtime is stopped is started on demand. */
  private async localAddress(source: DecisionSource): Promise<string | undefined> {
    if (!this.installer.endpoint(source.id) && source.endpoint) {
      assertLoopback(source.endpoint);
      const endpoint = new URL(source.endpoint);
      if (endpoint.username || endpoint.password)
        throw new Error("The endpoint must not contain credentials.");
      const health = await probeRequest(`${endpoint.origin}/health`, {
        method: "GET",
        timeoutMs: 1_000,
        fetchImpl: this.fetcher ?? ((input, init) => fetch(input, init)),
      });
      if (health?.status === 200) return source.endpoint;
    }
    if (!this.installer.endpoint(source.id)) await this.installer.start(source);
    const base = this.installer.endpoint(source.id);
    const path = LOCAL_PATHS[source.adapter];
    return base && path ? `${base}${path}` : undefined;
  }

  /** Adds the installed model as a stopped local source, unless a source already points at its file. */
  private async registerInstalled(modelId: string): Promise<void> {
    const found = loadCatalog()
      .providers.flatMap((provider) => provider.models.map((model) => ({ provider, model })))
      .find((item) => item.model.id === modelId);
    const adapter = found?.provider.adapter;
    const files = found?.model.localFiles ?? [];
    const gguf = files.find((file) => file.fileName.toLowerCase().endsWith(".gguf"));
    if (!found || !adapter || !gguf) return;
    const folder = join(this.directory, LOCAL_FOLDER, modelId);
    const runtime = files.find((file) => /^llama-server(\.exe)?$/i.test(file.fileName));
    const modelPath = join(folder, gguf.fileName);
    await this.mutate((config) => {
      if (config.sources.some((source) => source.local?.modelPath === modelPath))
        return { config, result: undefined };
      if (config.sources.length >= MAX_DECISION_SOURCES)
        throw new Error("Too many decision sources.");
      const source: DecisionSource = {
        id: `src-${randomUUID()}`,
        name: found.model.name,
        kind: "local",
        adapter,
        catalogId: found.model.id,
        status: "stopped",
        local: {
          modelPath,
          ...(runtime ? { runtimePath: join(folder, runtime.fileName) } : {}),
        },
      };
      return { config: { ...config, sources: [...config.sources, source] }, result: undefined };
    });
  }

  /**
   * Writes are serialized and refused (DecisionConfigDamagedError) while the stored file is
   * damaged. The damaged original stays on disk (readStateFile keeps an evidence copy), so a
   * repair can still recover it.
   */
  private mutate<T>(
    change: (config: DecisionConfig) => { config: DecisionConfig; result: T },
  ): Promise<T> {
    const run = this.queue
      .catch(() => undefined)
      .then(async () => {
        const next = change(await requireDecisionConfig(this.configPath));
        await saveDecisionConfig(this.configPath, next.config);
        return next.result;
      });
    this.queue = run;
    return run;
  }
}
