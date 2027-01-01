import { withoutConversationBridge } from "../src/integrations/harness/core/conversationBridgeConfig";
import { managedProvider } from "./conversation/managed-integrations";
import {
  BYCODA_HUB_SEARCH,
  BYWIRE,
  bywireReference,
} from "../src/shared/model/bycoda-tool-guidance";
import { execFileAsync as exec } from "../src/shared/lib/processExecution.node";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createProbeGrantWarningFilter } from "./security/probe-grant-warning";
import { withoutNativeComputerUse } from "./providers/native-desktop-config";
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import {
  SessionToolsRelay,
  type SessionToolGroup,
  type SessionToolCapability,
} from "./sessions/session-tools-relay";
import { configureProviderBykit } from "./bykit/bykit-path";
import { withoutClaudeBykitTools } from "./bykit/bykit-hook";
import type { BykitMcpLaunch } from "./bykit/bykit-mcp";
import type { SessionCaller, SessionHubLaunch } from "./sessions/session-caller";
import { authorizeSocialAcpFrame } from "./social/social-tools";
import { authorizeRuntimeLogsAcpFrame, type RuntimeLogAccess } from "./execution/runtime-log-tools";
import { authorizeConversationAcpFrame } from "./conversation/conversation-tools";
import { join, basename, dirname, isAbsolute, relative } from "node:path";
import {
  readFile,
  stat,
  lstat,
  rm,
  rename,
  mkdtemp,
  mkdir,
  open,
  realpath,
} from "node:fs/promises";
import { writeFileAtomic } from "./storage/atomic-write";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { homedir, tmpdir } from "node:os";
import { GenericAcpService } from "./providers/generic-acp";
import type { GenericAcpConfig } from "../src/features/providers/model/genericAcp";
import { readCursorSubagentRuns, readCursorToolCalls } from "./providers/cursor-store";
import { saveHostGeneratedImage, deleteHostGeneratedImages } from "./files/generated-images";
import type { ChildBackend } from "../src/integrations/harness/core/child";
import { markAgentStartup } from "../src/integrations/harness/core/agentStartup";
import { hookPluginDir } from "../src/integrations/harness/core/launchHooks";
import { elapsedSince, monotonicNow } from "../src/shared/lib/time/timestamps";
import {
  isHarnessConstructionId,
  requireHarnessProcessReceipt,
  type HarnessProcessReceipt,
} from "../src/shared/model/harnessProcess";
import { isRemoteProvider, type RemoteProvider } from "../src/features/connections/model/protocol";
import { providerLaunch, resolveProvider } from "./process";
import {
  opencodeLaunchEnv,
  opencodeSessionCompaction,
  opencodeCompactionEnv,
} from "./providers/opencode-launch-env";
import { antigravityCompactionEnv } from "./providers/antigravity-launch-env";
import { bridgeToolGroup } from "./mcp/hub/bridge";
import { openCodeWiredTool, wiredHubTool, wiredMcpServers } from "./mcp/hub/member-hub";
import { parseExternalMcp } from "../src/integrations/harness/core/externalMcpLaunch";
import { launchPermissionMode } from "./mcp/hub/approval-policy";
import { mcpReady } from "./mcp/mcp-readiness";
import { providerAccountEnvironment } from "./providers/provider-accounts";
import {
  ProviderAccountStop,
  spawnAccount,
  type ProviderAccountRef,
} from "./providers/provider-account-stop";
import {
  claudeWorkflowArtifacts,
  resolveClaudeWorkflow,
} from "./providers/claude-workflow-artifacts";
import { reusedProviderAuthStatus } from "./providers/provider-auth";
import {
  ProviderLines,
  PROVIDER_STDOUT_LINE_BYTES,
  PROVIDER_STDERR_LINE_BYTES,
} from "./providers/provider-lines";
import { ProviderProcessLifecycle } from "./provider-process-lifecycle";
import type { ProviderChild } from "./providers/provider-child";
import { NativeGuardianChild, ProviderGuardianError } from "./provider-guardian";
import { spawnWindowsProviderGuard } from "./execution/spawn-worker";
import { prepareProviderGuardian } from "./provider-guardian-deployment";
import { ProviderConstructions } from "./providers/provider-constructions";
import { antigravityLaunch } from "./providers/antigravity-transport";
import {
  HostRunWriters,
  type HostRunProcessReservation,
  type HostRunProcessSource,
  type HostRunCwdGrant,
} from "./execution/run-writers";
import { canonicalWorkspacePath, workspacePathKey } from "./workspaces/workspace-paths";
import {
  HostRunHttpTargets,
  type HostHttpOrigin,
  type HostHttpSourceHint,
} from "./execution/run-http-targets";
import { parseServerUrlFromOutput } from "../src/integrations/harness/providers/opencode/opencodeProtocol";
import {
  logicalSessionId,
  ProviderChildIdleReaper,
  type ProviderChildIdleGate,
} from "./providers/provider-children-idle";
import {
  configuredBinary,
  execArgsAllowed,
  loopbackUrl,
  workingDirectory,
} from "./providers/provider-binary";
import type { HostRunHandle, HostRunBinding } from "../src/integrations/harness/core/hostRun";

type PreparedTool = { env: NodeJS.ProcessEnv; mcpUrl?: string; projectId?: string };
type TextWorkspaceSlot = {
  run: HostRunHandle;
  cwd?: string;
  key?: string;
  cleanupPath?: string;
  grant?: HostRunCwdGrant;
  identity?: { dev: number; ino: number };
  preparing: boolean;
};
type ToolPreparation = {
  /** The run that starts the process these tools are for. It never changes when a run reuses it. */
  caller?: SessionCaller;
  hubLaunch?: SessionHubLaunch;
  /** Keys the provider shows for wired Hub servers, and for its other configured servers. */
  wiredKeys?: { hub: Set<string>; other: Set<string> };
  hubCapabilities?: Map<SessionToolGroup, SessionToolCapability>;
  conversationSpawn?: Promise<PreparedTool | undefined>;
  live: boolean;
  owner?: object;
  groups: Map<SessionToolGroup, Promise<PreparedTool | undefined>>;
  capabilities: Set<SessionToolCapability>;
  /** Revokes the memory-only grants issued for this preparation when its child ends. */
  revokers: Set<() => void>;
  expiry?: ReturnType<typeof setTimeout>;
};

export class HostChildBackend implements ChildBackend {
  desktopControlEnabled?: (sessionId: string) => Promise<boolean>;
  bykitMcp?: (sessionId: string) => Promise<BykitMcpLaunch | undefined>;
  bykitHooksEnabled?: (sessionId: string) => Promise<boolean>;
  private readonly reportGrantWarning = createProbeGrantWarningFilter();
  private readonly toolRelay = new SessionToolsRelay();
  private readonly preparedTools = new Map<string, ToolPreparation>();
  private readonly activeTools = new Map<string, ToolPreparation>();
  /** Hub servers a session's running processes wired; a delegated child gets at most these. */
  private readonly wiredOf = (sessionId: string): readonly string[] | undefined => {
    let wired: Set<string> | undefined;
    for (const [key, tools] of this.activeTools) {
      if (!tools.live || !tools.hubLaunch || key.replace(/#\d+$/, "") !== sessionId) continue;
      wired ??= new Set();
      for (const name of tools.hubLaunch.wiredServers) wired.add(name);
    }
    return wired && [...wired];
  };
  private readonly socialEnvironments = new Map<string, NodeJS.ProcessEnv>();
  private readonly runtimeLogEnvironments = new Map<string, NodeJS.ProcessEnv>();
  private readonly conversationEnvironments = new Map<string, NodeJS.ProcessEnv>();
  private conversationAccess?: { service: RuntimeLogAccess; endpoint: string };
  setConversationAccess(service: RuntimeLogAccess, endpoint: string): void {
    this.conversationAccess = { service, endpoint };
  }
  private runtimeLogAccess?: { service: RuntimeLogAccess; endpoint: string };
  setRuntimeLogAccess(service: RuntimeLogAccess, endpoint: string): void {
    this.runtimeLogAccess = { service, endpoint };
  }
  private socialAccess?: { service: import("./social/social").SocialService; endpoint: string };
  setSocialAccess(service: import("./social/social").SocialService, endpoint: string): void {
    this.socialAccess = { service, endpoint };
  }
  private genericAcp?: GenericAcpService;
  setGenericAcpService(service: GenericAcpService): void {
    this.genericAcp = service;
  }
  private events = new EventEmitter();
  private children = new Map<string, ProviderChild>();
  private idleGate?: ProviderChildIdleGate;
  private readonly idle = new ProviderChildIdleReaper<ProviderChild>({
    children: () => this.children,
    retire: (id, child) => this.retireChild(id, child),
    isStarting: (id) => !!this.pendingStarts.get(id)?.size,
    gate: () => this.idleGate,
  });
  /** Idle teardown of quiet provider children starts once the Host can vouch for session state. */
  setIdleGate(gate: ProviderChildIdleGate): void {
    this.idleGate = gate;
    if (!this.closing) this.idle.start();
  }

  /** Maps live provider child PIDs to their logical session IDs for process attribution. */
  activeSessionPids(): ReadonlyMap<number, string> {
    const map = new Map<number, string>();
    for (const [id, child] of this.children) {
      if (child.pid && child.pid > 0) map.set(child.pid, logicalSessionId(id));
    }
    return map;
  }

  private readonly constructions = new ProviderConstructions((child) =>
    this.processLifecycles.completion(child),
  );
  private readonly processLifecycles = new ProviderProcessLifecycle();
  private readonly accountStop = new ProviderAccountStop(
    () => this.children.values(),
    (child) => this.retireChild("", child),
  );
  private readonly processCwds = new WeakMap<ProviderChild, string>();
  private readonly textWorkspaces = new Map<string, HostRunCwdGrant>();
  private readonly textWorkspaceSlots = new Set<TextWorkspaceSlot>();
  private textWorkspaceReap?: Promise<void>;
  private readonly httpTargets = new HostRunHttpTargets();
  private starts = new Map<string, object>();
  private readonly pendingStarts = new Map<string, Set<object>>();
  private startWork = new Set<Promise<HarnessProcessReceipt>>();
  private streams = new Map<string, AbortController>();
  private closing = false;
  private closePromise?: Promise<void>;

  constructor(
    /** An Error when the owner's overrides file is unreadable: every resolution reports it. */
    private readonly binaries: Partial<Record<RemoteProvider, string>> | Error = {},
    private readonly artifactDirectory = join(homedir(), ".bycoda-host", "attachments"),
    private readonly guardianDirectory = fileURLToPath(new URL("./", import.meta.url)),
    private readonly runWriters?: HostRunWriters,
    private readonly removeTextWorkspace: (path: string) => Promise<void> = (path) =>
      rm(path, { recursive: true }),
    private readonly mcpHub?: import("./mcp/hub/member-hub").SessionMcpHub,
  ) {
    this.events.setMaxListeners(0);
  }

  private reapTextWorkspaces(writers: HostRunWriters): Promise<void> {
    if (this.textWorkspaceReap) return this.textWorkspaceReap;
    const reap = (async () => {
      const root = await realpath(tmpdir());
      for (const slot of this.textWorkspaceSlots) {
        if (slot.preparing || !writers.isFinished(slot.run)) continue;
        if (slot.grant && !writers.retireTextGrant(slot.run, slot.grant)) continue;
        if (!slot.cwd) continue;
        if (!slot.identity || !slot.identity.ino) continue;
        try {
          const matches = async (path: string) => {
            const current = await lstat(path);
            const canonical = await realpath(path);
            const child = relative(root, canonical);
            return (
              current.isDirectory() &&
              !current.isSymbolicLink() &&
              current.dev === slot.identity!.dev &&
              current.ino === slot.identity!.ino &&
              !!child &&
              !child.startsWith("..") &&
              !isAbsolute(child) &&
              dirname(canonical) === root &&
              workspacePathKey(canonical) === workspacePathKey(path)
            );
          };
          slot.cleanupPath ??= join(root, `bycoda-text-cleanup-${randomUUID()}`);
          let candidateExists = true;
          try {
            await lstat(slot.cleanupPath);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
            candidateExists = false;
          }
          if (!candidateExists) {
            if (!(await matches(slot.cwd))) continue;
            await rename(slot.cwd, slot.cleanupPath);
          }
          if (!(await matches(slot.cleanupPath))) continue;
          await this.removeTextWorkspace(slot.cleanupPath);
          if (slot.key) this.textWorkspaces.delete(slot.key);
          this.textWorkspaceSlots.delete(slot);
        } catch (error) {
          console.warn("Text sandbox cleanup failed; retained for retry:", error);
        }
      }
    })();
    this.textWorkspaceReap = reap;
    void reap
      .finally(() => {
        if (this.textWorkspaceReap === reap) this.textWorkspaceReap = undefined;
      })
      .catch(() => {});
    return reap;
  }

  async resolve(provider: RemoteProvider): Promise<string> {
    if (this.binaries instanceof Error) throw this.binaries;
    const configured = this.binaries[provider];
    if (configured) return configuredBinary(provider, configured, false);
    return resolveProvider(provider);
  }

  async listen<T>(event: string, handler: (event: { payload: T }) => void): Promise<() => void> {
    this.events.on(event, handler);
    return () => {
      this.events.off(event, handler);
    };
  }

  private emit(event: string, payload: unknown): void {
    this.events.emit(event, { payload });
  }

  async invoke<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
    const id = String(args.sessionId ?? "");
    if (command === "harness_hub_tool_scope") return (await this.hubToolScope(id, args)) as T;
    if (command === "harness_auth_status") {
      const provider = args.provider;
      if (provider !== "claude" && provider !== "codex") return "unknown" as T;
      return (await reusedProviderAuthStatus(
        provider,
        await this.resolve(provider),
        typeof args.accountId === "string" ? args.accountId : undefined,
      )) as T;
    }
    const toolGroup = bridgeToolGroup(command);
    if (toolGroup) {
      // Host-run children get their tools from this process, so a Host outage never
      // leaves one running without them.
      if (toolGroup === "conversation" && args.checkRespawn === true)
        return { respawn: false } as T;
      if (toolGroup === "conversation" && args.checkReady === true) {
        const active = this.activeTools.get(id);
        const tools = active ?? (args.prepareSpawn === true ? this.preparation(id) : undefined);
        if (!active && tools && !tools.conversationSpawn)
          tools.conversationSpawn = this.prepareTool(id, tools, "conversation");
        const tool = await (tools?.conversationSpawn ?? tools?.groups.get("conversation"));
        const ready =
          !!tools?.live &&
          !!tool?.mcpUrl &&
          (await mcpReady(tool.mcpUrl, tool.env.BYCODA_CONVERSATION_TOKEN ?? ""));
        return {
          ready:
            ready &&
            tools?.live === true &&
            (this.activeTools.get(id) ?? this.preparedTools.get(id)) === tools,
        } as T;
      }
      const tools = this.preparation(id);
      const tool = await this.prepareTool(id, tools, toolGroup);
      if (tool && toolGroup === "conversation")
        await Promise.all(
          (["social", "runtime-logs"] as const).map((group) => this.prepareTool(id, tools, group)),
        );
      const bykitMcp =
        tool && toolGroup === "conversation"
          ? await this.bykitMcp?.(id).catch(() => undefined)
          : undefined;
      return (
        tool
          ? {
              command: process.execPath,
              args: [process.argv[1]],
              ...(tool.mcpUrl ? { mcpUrl: tool.mcpUrl } : {}),
              ...(toolGroup === "conversation"
                ? {
                    hubGroups: (["social", "runtime-logs"] as const).filter((group) =>
                      tools.hubCapabilities?.has(group),
                    ),
                  }
                : {}),
              ...(await this.mcpHub?.externalMcp(tool.mcpUrl, tool.projectId, id, this.wiredOf)),
              ...(bykitMcp ? { bykitMcp } : {}),
            }
          : null
      ) as T;
    }
    if (command.startsWith("generic_acp_")) {
      const service = this.genericAcp;
      if (!service) throw new Error("Generic ACP management is unavailable on this host");
      switch (command) {
        case "generic_acp_list":
          return (await service.list()) as T;
        case "generic_acp_save":
          await service.save(args.config as GenericAcpConfig);
          return undefined as T;
        case "generic_acp_remove":
          await service.remove(String(args.id));
          return undefined as T;
        case "generic_acp_registry":
          return (await service.registry(args.refresh === true)) as T;
        case "generic_acp_install":
          await service.install(String(args.id), String(args.version));
          return undefined as T;
        case "generic_acp_cancel_install":
          service.cancelInstall(String(args.id));
          return undefined as T;
        default:
          throw new Error("Unknown generic ACP command");
      }
    }
    if (command.startsWith("harness_resolve_")) {
      const configured = command === "harness_resolve_configured";
      const provider = configured
        ? String(args.provider)
        : command.slice("harness_resolve_".length);
      if (!isRemoteProvider(provider)) throw new Error(`Unsupported provider: ${provider}`);
      const path = configured
        ? await configuredBinary(provider, String(args.binaryPath ?? ""), true)
        : await this.resolve(provider);
      return {
        path,
        ...(provider === "antigravity" ? await antigravityLaunch(path) : {}),
      } as T;
    }
    switch (command) {
      case "harness_claude_workflow_artifacts":
        return (await claudeWorkflowArtifacts(
          args as Parameters<typeof claudeWorkflowArtifacts>[0],
        )) as T;
      case "harness_claude_workflow_resolve":
        return (await resolveClaudeWorkflow(
          args as Parameters<typeof resolveClaudeWorkflow>[0],
        )) as T;
      case "harness_prepare_text_workspace": {
        if (typeof args.content !== "string" || args.content.length > 20_000)
          throw new Error("Invalid text agent profile");
        const content = args.content;
        const hostRun = args.hostRun as HostRunHandle | undefined;
        const create = async (created?: (cwd: string) => Promise<void>) => {
          const cwd = await mkdtemp(join(tmpdir(), "bycoda-antigravity-text-"));
          await created?.(cwd);
          const profile = join(cwd, ".agents", "agents");
          await mkdir(profile, { recursive: true });
          await writeFileAtomic(join(profile, "bycoda-text.md"), content);
          return { cwd, logPath: join(cwd, "agent.log") };
        };
        if (hostRun === undefined) return (await create()) as T;
        const writers = this.requireRunWriters();
        if (!writers.executionSource(hostRun).auxiliary)
          throw new Error("An original auxiliary Host scope is required for a text sandbox.");
        await this.reapTextWorkspaces(writers);
        if (this.textWorkspaceSlots.size >= 512)
          throw new Error("Host text sandbox ownership capacity is full.");
        const slot: TextWorkspaceSlot = { run: hostRun, preparing: true };
        this.textWorkspaceSlots.add(slot);
        let started = false;
        try {
          return (await writers.runWork(hostRun, async () => {
            started = true;
            const workspace = await create(async (cwd) => {
              slot.cwd = await canonicalWorkspacePath(cwd); // reclaim needs a symlink-free path
              const { dev, ino } = await lstat(slot.cwd);
              slot.identity = { dev, ino };
            });
            const grant = await writers.grantCwd(hostRun, workspace.cwd, "text-sandbox");
            slot.grant = grant;
            const canonical = await canonicalWorkspacePath(workspace.cwd);
            writers.assertOpen(hostRun);
            slot.key = workspacePathKey(canonical);
            this.textWorkspaces.set(slot.key, grant);
            return workspace;
          })) as T;
        } finally {
          slot.preparing = false;
          if (!started) this.textWorkspaceSlots.delete(slot);
        }
      }
      case "harness_save_generated_image":
        return (await saveHostGeneratedImage(this.artifactDirectory, {
          data: String(args.data),
          name: String(args.name),
        })) as T;
      case "cursor_tool_calls":
        return readCursorToolCalls(String(args.sessionId), args.toolCallIds as string[]) as T;
      case "cursor_subagent_runs":
        return readCursorSubagentRuns(
          String(args.sessionId),
          args.toolCallIds as string[],
          (args.knownRevisions as Record<string, string> | undefined) ?? {},
        ) as T;
      case "harness_delete_generated_images":
        await deleteHostGeneratedImages(this.artifactDirectory, args.paths as string[]);
        return undefined as T;
      case "harness_exec": {
        const provider = args.binaryProvider;
        if (!isRemoteProvider(provider)) throw new Error("Unsupported headless catalog command");
        const commandPath = await this.resolve(provider);
        if (
          args.command !== commandPath ||
          !Array.isArray(args.args) ||
          !args.args.every((arg) => typeof arg === "string") ||
          !execArgsAllowed(provider, args.args as string[])
        )
          throw new Error("Unsupported headless catalog command");
        const launch = await providerLaunch(commandPath, args.args as string[]);
        const cwd = typeof args.cwd === "string" ? args.cwd : undefined;
        const service =
          provider === "opencode" &&
          (args.args as string[])[0] === "service" &&
          ["status", "start"].includes((args.args as string[])[1]);
        const profile =
          provider === "antigravity" && typeof args.accountId === "string"
            ? await providerAccountEnvironment({ provider, id: args.accountId })
            : null;
        const env = { ...process.env, ...profile?.set };
        for (const key of profile?.remove ?? []) delete env[key];
        const originSlot = service ? this.httpTargets.reserveOrigin() : undefined;
        try {
          const { stdout } = await exec(launch.command, launch.args, {
            env,
            cwd,
            timeout: 10_000,
            maxBuffer: 8 * 1024 * 1024,
            windowsHide: true,
          });
          if (originSlot) {
            const origin = this.serviceOrigin(stdout);
            if (origin) {
              const status = await providerLaunch(commandPath, ["service", "status"]);
              this.httpTargets.publishService(originSlot, origin, {
                key: await realpath(commandPath),
                owner: {},
                validate: async () => {
                  const actual = await exec(status.command, status.args, {
                    cwd,
                    timeout: 10_000,
                    maxBuffer: 8 * 1024 * 1024,
                    windowsHide: true,
                  });
                  if (this.serviceOrigin(actual.stdout) !== origin)
                    throw new Error("Original external OpenCode service source changed.");
                },
              });
            } else if ((args.args as string[])[1] === "status")
              this.httpTargets.releaseUnused(originSlot);
            else this.httpTargets.retainUnknown(originSlot);
          }
          return stdout as T;
        } catch (error) {
          if (originSlot) {
            // A status query starts no service (it fails whenever none runs), so its slot is free.
            let released = false;
            if ((args.args as string[])[1] === "status")
              try {
                this.httpTargets.releaseUnused(originSlot);
                released = true;
              } catch {
                /* an observed origin stays retained below */
              }
            if (!released) this.httpTargets.retainUnknown(originSlot);
          }
          throw error;
        }
      }
      case "harness_free_port": {
        const server = createServer();
        try {
          return await new Promise<T>((resolve, reject) => {
            server.once("error", reject);
            server.listen(0, "127.0.0.1", () => {
              const address = server.address();
              if (!address || typeof address === "string")
                reject(new Error("Could not reserve a local port"));
              else resolve(address.port as T);
            });
          });
        } finally {
          server.close();
        }
      }
      case "harness_http": {
        const url = loopbackUrl(args.url);
        const response = await fetch(url, {
          method: String(args.method),
          headers: args.headers as Record<string, string> | undefined,
          body: args.body as string | undefined,
          redirect: "error",
          signal: AbortSignal.timeout(
            typeof args.timeoutMs === "number" ? Math.max(1, args.timeoutMs) : 30_000,
          ),
        });
        return { status: response.status, body: await response.text() } as T;
      }
      case "harness_bind_http_host_run": {
        const run = args.hostRun as HostRunHandle,
          writers = this.requireRunWriters();
        const hint = this.httpSourceHint(args.httpSource);
        const original = this.httpTargets.capture(hint.baseUrl);
        return (await writers.runWork(
          run,
          () => this.httpTargets.bind(original, run, writers.executionSource(run), hint),
          { cwd: hint.directory, effectful: false },
        )) as T;
      }
      case "harness_http_host_run": {
        const run = args.hostRun as HostRunHandle,
          binding = args.binding as HostRunBinding;
        const writers = this.requireRunWriters(),
          hint = this.httpSourceHint(args.httpSource);
        const request = Object.freeze({
          url: loopbackUrl(args.url),
          method: String(args.method).toUpperCase(),
          body: typeof args.body === "string" ? args.body : undefined,
        });
        const headers =
          args.headers && typeof args.headers === "object"
            ? Object.freeze(
                Object.fromEntries(
                  Object.entries(args.headers).map(([key, value]) => {
                    if (typeof value !== "string") throw new Error("Invalid scoped HTTP header.");
                    return [key, value];
                  }),
                ),
              )
            : undefined;
        const timeoutMs = typeof args.timeoutMs === "number" ? Math.max(1, args.timeoutMs) : 30_000;
        const fetchOriginal = (
          url: string,
          method: string,
          body?: string,
          assertTarget?: () => void,
        ) =>
          writers.runWork(
            run,
            async () => {
              this.httpTargets.assertBound(binding, run, writers.executionSource(run));
              assertTarget?.();
              const response = await fetch(url, {
                method,
                headers,
                body,
                redirect: "error",
                signal: AbortSignal.timeout(timeoutMs),
              });
              return { status: response.status, body: await response.text() };
            },
            { cwd: hint.directory },
          );
        return (await writers.runWork(
          run,
          async () => {
            const reservation = await this.httpTargets.prepare(
              binding,
              run,
              writers.executionSource(run),
              hint,
              request,
              (url) => fetchOriginal(url, "GET"),
              () => {
                writers.executionSource(run);
              },
              (error) => writers.retainFailure(run, error),
            );
            try {
              reservation.assertCurrent();
              const response = await fetchOriginal(
                request.url,
                request.method,
                request.body,
                reservation.assertCurrent,
              );
              await reservation.complete(response);
              return response;
            } catch (error) {
              reservation.fail(error);
              throw error;
            }
          },
          { cwd: hint.directory, effectful: false },
        )) as T;
      }
      case "harness_sse_open": {
        const url = loopbackUrl(args.url);
        this.stopStream(id);
        const controller = new AbortController();
        this.streams.set(id, controller);
        void this.readStream(
          id,
          url,
          args.headers as Record<string, string> | undefined,
          controller,
        ).catch(() => undefined);
        return undefined as T;
      }
      case "harness_sse_close":
        this.stopStream(id);
        return undefined as T;
      case "harness_read_task_output": {
        const path = String(args.path ?? "");
        const taskId = String(args.taskId ?? "");
        if (
          !/^[a-zA-Z0-9_-]+$/.test(taskId) ||
          !isAbsolute(path) ||
          basename(path) !== `${taskId}.output` ||
          basename(dirname(path)) !== "tasks"
        )
          throw new Error("Invalid task output path");
        const resolved = await realpath(path);
        // Shell output is a regular task file, never a link to unrelated data.
        if (basename(resolved) !== `${taskId}.output` || basename(dirname(resolved)) !== "tasks")
          throw new Error("Invalid task output target");
        const file = await open(resolved, "r");
        try {
          const info = await file.stat();
          if (!info.isFile()) throw new Error("Not a task output file");
          const size = Math.min(info.size, 32 * 1024);
          const bytes = Buffer.alloc(size);
          const { bytesRead } = await file.read(bytes, 0, size, Math.max(0, info.size - size));
          return {
            text: bytes.subarray(0, bytesRead).toString("utf8"),
            truncated: info.size > size,
          } as T;
        } finally {
          await file.close();
        }
      }
      case "harness_read_text_file": {
        const path = String(args.path ?? "");
        const info = await stat(path);
        if (!info.isFile() || info.size > 8 * 1024 * 1024)
          throw new Error("File is not a readable text file of at most 8 MiB");
        const bytes = await readFile(path);
        if (bytes.includes(0)) throw new Error("Binary file is not readable as text");
        return new TextDecoder("utf-8", { fatal: true }).decode(bytes) as T;
      }
      case "harness_spawn":
        return (await this.start(id, args)) as T;
      case "harness_bind_host_run": {
        const child = this.requireChild(id, args.constructionId);
        return (await this.requireRunWriters().bind(
          args.hostRun as HostRunHandle,
          child,
          this.runProcessSource(id, args.constructionId as string, child),
        )) as T;
      }
      case "harness_write_host_run": {
        const child = this.requireChild(id, args.constructionId);
        const source = this.runProcessSource(id, args.constructionId as string, child);
        const line = String(args.line);
        await this.requireRunWriters().write(args.binding as HostRunBinding, child, source, () => {
          source.assertCurrent?.();
          this.requireRunWriters().assertControlWrite(args.binding as HostRunBinding, line);
          return this.writeFrame(id, child, line);
        });
        return undefined as T;
      }
      case "harness_write": {
        const child = this.requireChild(id, args.constructionId);
        await this.writeFrame(id, child, String(args.line));
        return undefined as T;
      }
      case "harness_kill":
        await this.retireChild(id, this.constructions.require(id, args.constructionId).child);
        return undefined as T;
      case "harness_with_account_stopped":
        return (await this.accountStop.run(
          args.account as ProviderAccountRef,
          args.work as () => Promise<unknown>,
        )) as T;
      case "harness_kill_all":
        await this.close();
        return undefined as T;
      default:
        throw new Error(`Unsupported headless process operation: ${command}`);
    }
  }

  private stopStream(id: string): void {
    this.streams.get(id)?.abort();
    this.streams.delete(id);
  }

  private async readStream(
    id: string,
    url: string,
    headers: Record<string, string> | undefined,
    controller: AbortController,
  ): Promise<void> {
    let error: string | undefined;
    try {
      const response = await fetch(url, {
        headers: { Accept: "text/event-stream", ...headers },
        redirect: "error",
        signal: controller.signal,
      });
      if (!response.ok || !response.body)
        throw new Error(`OpenCode event stream returned HTTP ${response.status}`);
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let data: string[] = [];
      let dataLength = 0;
      while (!controller.signal.aborted) {
        const next = await reader.read();
        if (next.done) break;
        buffer += decoder.decode(next.value, { stream: true });
        if (buffer.length > 8 * 1024 * 1024)
          throw new Error("OpenCode event stream frame is too large");
        let index: number;
        while ((index = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, index).replace(/\r$/, "");
          buffer = buffer.slice(index + 1);
          if (!line) {
            if (data.length)
              this.emit("harness-sse", {
                sessionId: id,
                data: data.join("\n"),
              });
            data = [];
            dataLength = 0;
          } else if (line.startsWith("data:")) {
            const piece = line.slice(5).replace(/^ /, "");
            dataLength += piece.length;
            if (dataLength > 8 * 1024 * 1024)
              throw new Error("OpenCode event stream frame is too large");
            data.push(piece);
          }
        }
      }
    } catch (reason) {
      if (!controller.signal.aborted)
        error = reason instanceof Error ? reason.message : String(reason);
    } finally {
      // A stream that was replaced or closed on purpose must not report its end: the id now
      // belongs to the successor, whose end handler would read it as an unexpected loss.
      if (this.streams.get(id) === controller) {
        this.streams.delete(id);
        this.emit("harness-sse-end", { sessionId: id, error });
      }
    }
  }

  private start(id: string, args: Record<string, unknown>): Promise<HarnessProcessReceipt> {
    const work = this.startOwned(id, args);
    this.startWork.add(work);
    void work.finally(() => this.startWork.delete(work)).catch(() => undefined);
    return work;
  }

  private async startOwned(
    id: string,
    args: Record<string, unknown>,
  ): Promise<HarnessProcessReceipt> {
    const autoCompact = opencodeSessionCompaction(args);
    const antigravityCompaction = antigravityCompactionEnv(args);
    if (this.closing) throw new Error("Host is stopping");
    if (this.pendingStarts.get(id)?.size)
      throw new Error("A provider is already starting for this session. Retry after it finishes.");
    const beforeSpawn = args.beforeSpawn;
    if (beforeSpawn !== undefined && typeof beforeSpawn !== "function")
      throw new Error("beforeSpawn must be an in-process function.");
    const attempt = {};
    const owner = spawnAccount(args);
    let tools: ToolPreparation | undefined;
    let published = false;
    let ownedChild: ProviderChild | undefined;
    const hostRun = args.hostRun as HostRunHandle | undefined;
    const runWriters = hostRun === undefined ? undefined : this.requireRunWriters();
    let runPreparation: HostRunProcessReservation | undefined;
    let cwd: string | undefined;
    let admitted = false;
    let failed = false;
    let failure: unknown;
    let outcome: HarnessProcessReceipt | undefined;
    let httpOrigin: HostHttpOrigin | undefined;
    let httpChildObserved = false;
    const constructionSlot = this.constructions.reserve(id);
    const pending = this.pendingStarts.get(id) ?? new Set<object>();
    pending.add(attempt);
    this.pendingStarts.set(id, pending);
    if (hostRun === undefined) {
      this.starts.set(id, attempt);
      admitted = true;
    }
    const check = () => {
      if (this.closing) throw new ProviderStartupCancelled("Host is stopping");
      this.accountStop.assertOpen(owner);
      if (this.pendingStarts.get(id) !== pending || !pending.has(attempt))
        throw new ProviderStartupCancelled("Provider startup cancelled");
      if (admitted && this.starts.get(id) !== attempt)
        throw new ProviderStartupCancelled("Provider startup cancelled");
      if (runPreparation) runWriters!.assertPreparedProcess(runPreparation);
    };
    const restrict = async () => {
      check();
      if (runPreparation) await runWriters!.validatePreparedProcess(runPreparation);
      if (beforeSpawn) await beforeSpawn();
      check();
    };
    try {
      if (runWriters && hostRun) {
        const requestedCwd = await canonicalWorkspacePath(await workingDirectory(String(args.cwd)));
        let cwdGrant: HostRunCwdGrant | undefined;
        if (
          args.binaryProvider === "antigravity" &&
          workspacePathKey(requestedCwd) !==
            workspacePathKey(runWriters.executionSource(hostRun).cwd)
        ) {
          const binary =
            typeof args.binaryPath === "string" && args.binaryPath.trim()
              ? await configuredBinary("antigravity", args.binaryPath, true)
              : await this.resolve("antigravity");
          const resolvedBinary = await realpath(binary);
          if (
            workspacePathKey(await realpath(String(args.command))) !==
            workspacePathKey(resolvedBinary)
          )
            throw new Error("Antigravity launcher does not match its actual Host resolution.");
          const launcherCwd = await canonicalWorkspacePath(dirname(resolvedBinary));
          cwdGrant =
            workspacePathKey(requestedCwd) === workspacePathKey(launcherCwd)
              ? await runWriters.grantCwd(hostRun, launcherCwd, "antigravity-launcher")
              : this.textWorkspaces.get(workspacePathKey(requestedCwd));
        }
        runPreparation = await runWriters.prepareProcess(hostRun, {
          sessionId: id,
          cwd: requestedCwd,
          provider: typeof args.binaryProvider === "string" ? args.binaryProvider : undefined,
          cwdGrant,
        });
        cwd = runPreparation.cwd;
        check();
        if (args.binaryProvider === "opencode") httpOrigin = this.httpTargets.reserveOrigin();
        this.starts.set(id, attempt);
        admitted = true;
      }
      if (beforeSpawn || runPreparation) await restrict();
      let genericEnv: Record<string, string> = {};
      if (args.genericAcpId) {
        if (!this.genericAcp) throw new Error("Generic ACP management is unavailable");
        const config = await this.genericAcp.get(String(args.genericAcpId));
        check();
        args = { ...args, command: config.command, args: config.args };
        genericEnv = config.env ?? {};
      }
      if (beforeSpawn || runPreparation) await restrict();
      const previous = this.children.get(id);
      if (previous && previous.exitCode === null && previous.signalCode === null) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            this.retireChild(id, previous),
            new Promise<never>((_, reject) => {
              timer = setTimeout(
                () =>
                  reject(
                    new Error("The original provider is still stopping. Retry when it exits."),
                  ),
                20_000,
              );
            }),
          ]);
        } catch (error) {
          if (previous.exitCode === null && previous.signalCode === null) throw error;
          console.warn("Provider exited with unverified cleanup:", error);
        } finally {
          clearTimeout(timer);
        }
        check();
      }
      await this.killCurrent(id);
      check();
      if (beforeSpawn || runPreparation) await restrict();
      tools = this.preparation(id, attempt);
      // No process has seen these tokens yet, so nothing older can count as this run.
      tools.caller = runPreparation && runWriters?.processRun(runPreparation);
      const account = await providerAccountEnvironment(
        args.account as { provider?: string; id?: string } | undefined,
      );
      check();
      if (beforeSpawn || runPreparation) await restrict();
      cwd ??= await workingDirectory(String(args.cwd));
      check();
      if (beforeSpawn || runPreparation) await restrict();
      const env: NodeJS.ProcessEnv = { ...process.env, ...genericEnv, ...account?.set };
      for (const key of Object.keys(env))
        if (
          ["BYCODA_SOCIAL_", "BYCODA_RUNTIME_LOGS_", "BYCODA_CONVERSATION_"].some((prefix) =>
            key.startsWith(prefix),
          )
        )
          delete env[key];
      // A management, utility, or auxiliary text child has no stored conversation to grant against:
      // it gets the same stripped environment and no issuance.
      const sessionless =
        args.purpose === "management" ||
        args.purpose === "utility" ||
        (!!runWriters && !!hostRun && runWriters.executionSource(hostRun).auxiliary);
      const launchArgs = Array.isArray(args.args) ? args.args : [];
      const toolFreePi =
        args.binaryProvider === "pi" &&
        ["--no-tools", "--no-extensions", "--no-mcp"].every((flag) => launchArgs.includes(flag));
      const bykitEnabled =
        !sessionless &&
        !toolFreePi &&
        (!this.bykitHooksEnabled || (await this.bykitHooksEnabled(id).catch(() => false)));
      configureProviderBykit(
        env,
        bykitEnabled,
        args.genericAcpId ? "generic-acp" : args.binaryProvider,
      );
      // Antigravity launches its native MCP outside the project and can report
      // multiple roots. Match the managed server's --cwd without duplicating it.
      // An explicit --cwd or BYKIT_CWD from the owner still takes precedence.
      if (env.BYKIT_AGENT === "antigravity" && !env.BYKIT_CWD && runWriters && hostRun) {
        env.BYKIT_CWD = runWriters.executionSource(hostRun).cwd;
      }
      const prepareToolsStart = monotonicNow();
      for (const group of sessionless || toolFreePi
        ? []
        : (["social", "conversation", "runtime-logs"] as const)) {
        const tool = await this.prepareTool(id, tools, group, check);
        check();
        if (beforeSpawn || runPreparation) await restrict();
        Object.assign(env, tool?.env);
        if (
          group === "conversation" &&
          tool &&
          args.binaryProvider === "opencode" &&
          (launchArgs[0] === "acp" || launchArgs[0] === "serve")
        ) {
          const version = launchArgs[0] === "acp" ? 2 : 1;
          const [published, bykitMcp, plugin] = await Promise.all([
            this.mcpHub?.externalMcp(tool.mcpUrl, tool.projectId, id, this.wiredOf),
            this.bykitMcp?.(id).catch(() => undefined),
            // OpenCode 1 has another plugin format.
            version === 2 ? hookPluginDir(id) : undefined,
          ]);
          Object.assign(env, opencodeLaunchEnv(published, version, bykitMcp, !bykitMcp, plugin));
        }
      }
      const prepareToolsMs = Math.round(elapsedSince(prepareToolsStart));
      Object.assign(env, opencodeCompactionEnv(env.OPENCODE_CONFIG_CONTENT, autoCompact));
      Object.assign(env, antigravityCompaction);
      const conversationGranted = !!env.BYCODA_CONVERSATION_TOKEN;
      const provider = args.binaryProvider;
      const disableComputerUse =
        conversationGranted &&
        (provider === "codex" || provider === "omp") &&
        !sessionless &&
        (await this.desktopControlEnabled?.(id));
      const grantedArgs = conversationGranted ? launchArgs : withoutConversationBridge(launchArgs);
      const providerArgs =
        !bykitEnabled && provider === "claude" && !sessionless
          ? withoutClaudeBykitTools(grantedArgs)
          : grantedArgs;
      if (conversationGranted) {
        const preparation = tools;
        const wired = wiredMcpServers(
          providerArgs,
          env.OPENCODE_CONFIG_CONTENT,
          env.BYCODA_CONVERSATION_ENDPOINT,
        );
        const launchMode = launchPermissionMode(provider, providerArgs);
        tools.wiredKeys = { hub: new Set(wired.keys), other: new Set(wired.otherKeys) };
        tools.hubLaunch = {
          wiredServers: wired.names,
          ...(launchMode ? { launchMode } : {}),
          tokenForGroup: async (group) =>
            preparation.live
              ? await preparation.hubCapabilities?.get(group)?.upstreamToken()
              : undefined,
        };
      }
      const launch = await providerLaunch(
        String(args.command),
        disableComputerUse
          ? await withoutNativeComputerUse(provider, providerArgs, this.artifactDirectory)
          : providerArgs,
      );
      check();
      // Only a grant that should have been issued is a warning; probes and other
      // sessionless children are expected to run without one (every probe logged it).
      (conversationGranted || sessionless ? console.debug : console.warn)(
        `[session tools] provider=${String(args.binaryProvider ?? "generic")} session=${id} conversation grant=${conversationGranted ? "ok" : "failed"} reason=${conversationGranted ? "issued" : sessionless ? "sessionless child" : "grant unavailable"}`,
      );
      for (const key of account?.remove ?? []) delete env[key];
      check();
      if (beforeSpawn || runPreparation) await restrict();
      // Preparation is local to this attempt. A cancelled older grant must not
      // replace the authority used by a newer child under the same session ID.
      for (const [prefix, target] of [
        ["BYCODA_SOCIAL_", this.socialEnvironments],
        ["BYCODA_RUNTIME_LOGS_", this.runtimeLogEnvironments],
        ["BYCODA_CONVERSATION_", this.conversationEnvironments],
      ] as const) {
        const scoped = Object.fromEntries(
          Object.entries(env).filter(([key]) => key.startsWith(prefix)),
        );
        target.delete(id);
        if (Object.keys(scoped).length) target.set(id, scoped);
      }
      const guardian = await prepareProviderGuardian(this.guardianDirectory);
      // A turn's agent goes before the model probes and text jobs of any provider.
      const priority = sessionless ? "normal" : "urgent";
      let workerGuard: ReturnType<typeof spawnWindowsProviderGuard> | undefined;
      const plainSpawn = () => {
        const args = [
          fileURLToPath(new URL("./provider-guard.mjs", import.meta.url)),
          launch.command,
          ...launch.args,
        ];
        const guardEnv = { ...env, BYCODA_HOST: "1" };
        if (process.platform === "win32") {
          workerGuard = spawnWindowsProviderGuard(args, cwd!, guardEnv, priority);
          return workerGuard;
        }
        return spawn(process.execPath, args, {
          cwd,
          stdio: ["pipe", "pipe", "pipe", "pipe", "ignore"],
          detached: true,
          windowsHide: true,
          env: guardEnv,
        }) as ChildProcessWithoutNullStreams;
      };
      let child: ProviderChild;
      try {
        check();
        if (beforeSpawn || runPreparation) await restrict();
        check();
        if (!sessionless)
          markAgentStartup(id, "launchRequested", {
            prepareToolsMs,
            strictMcp: providerArgs.includes("--strict-mcp-config"),
          });
        if (guardian) {
          try {
            child = guardian.spawn(
              {
                command: launch.command,
                args: launch.args,
                cwd,
                env: { ...env, BYCODA_HOST: "1" },
                priority,
              },
              restrict,
              check,
            );
          } catch (error) {
            if (!(error instanceof ProviderGuardianError)) throw error;
            // The installed guardian changed or is unusable: use the plain guard.
            console.warn(
              "Provider guardian is unavailable; using the plain provider guard:",
              error,
            );
            child = plainSpawn();
          }
        } else child = plainSpawn();
      } catch (error) {
        await guardian?.dispose();
        throw error;
      }
      this.processLifecycles.register(
        id,
        child,
        child instanceof NativeGuardianChild ? child.retirement : workerGuard?.retirement,
        { disposable: args.purpose === "management" },
      );
      if (runWriters && runPreparation)
        runWriters.observePreparedProcess(runPreparation, this.processLifecycles.completion(child));
      ownedChild = child;
      const guardianCleanup = guardian?.dispose();
      const constructionId = randomUUID();
      this.processCwds.set(child, cwd);
      if (runWriters && hostRun && runPreparation)
        runWriters.attachProcess(
          hostRun,
          child,
          { sessionId: id, constructionId, cwd },
          runPreparation,
        );
      this.constructions.publish(constructionSlot, constructionId, child);
      ownedChild = child;
      this.children.set(id, child);
      this.accountStop.own(child, owner);
      this.idle.touch(child);
      this.activeTools.set(id, tools);
      if (this.preparedTools.get(id) === tools) this.preparedTools.delete(id);
      child.stdin.on("error", () => {
        /* write callbacks report failures */
      });
      let exitReason: string | undefined;
      const overflow = (reason: string) => {
        if (exitReason) return;
        exitReason = reason;
        void this.retireChild(id, child).catch((error) =>
          console.error("Provider overflow retirement failed:", error),
        );
      };
      if (httpOrigin) {
        this.httpTargets.observeChildCompletion(
          httpOrigin,
          this.processLifecycles.completion(child),
        );
        httpChildObserved = true;
      }
      const httpScope =
        httpOrigin && hostRun && runWriters ? runWriters.executionSource(hostRun) : undefined;
      this.lines(
        child,
        id,
        constructionId,
        "stdout",
        overflow,
        httpOrigin && httpScope
          ? (line) => {
              const origin = parseServerUrlFromOutput(line);
              if (!origin) return;
              try {
                this.httpTargets.publishChild(httpOrigin!, origin, {
                  owner: child,
                  constructionId,
                  scope: httpScope,
                  assertCurrent: () => {
                    this.runProcessSource(id, constructionId, child).assertCurrent?.();
                    if (child.exitCode !== null || child.signalCode !== null)
                      throw new Error("Original OpenCode child exited.");
                  },
                });
              } catch (error) {
                this.httpTargets.retainUnknown(httpOrigin!);
                overflow(String(error));
              }
            }
          : undefined,
      );
      this.lines(child, id, constructionId, "stderr", overflow);
      child.on("close", (code) => {
        if (child instanceof NativeGuardianChild && !child.retirementVerified) {
          // A normal exit with unverified cleanup is a warning, not an exit failure.
          if (code === 0)
            console.warn("Provider cleanup could not be verified after a normal exit.");
          else
            exitReason ??=
              "Provider cleanup could not be verified. This session cannot start a replacement.";
        }
        if (this.children.get(id) === child) {
          this.children.delete(id);
          this.releaseActiveTools(id);
        }
        this.emit("harness-exit", {
          sessionId: id,
          constructionId,
          code,
          pid: child.pid,
          ...(exitReason ? { reason: exitReason } : {}),
        });
      });
      const started =
        child instanceof NativeGuardianChild
          ? child.started
          : new Promise<void>((resolve, reject) => {
              child.once("spawn", resolve);
              child.once("error", reject);
              if (workerGuard)
                child.once("close", () =>
                  reject(new ProviderStartupCancelled("Provider startup cancelled")),
                );
            });
      const launching = child instanceof NativeGuardianChild ? child : workerGuard;
      if (!sessionless)
        void launching?.processSpawned.then(() => {
          const timing = launching.launchTiming;
          markAgentStartup(
            id,
            "launched",
            timing && {
              launchWaitMs: Math.round(timing.waitMs),
              createProcessMs: Math.round(timing.launchMs),
            },
          );
        }, console.warn);
      await guardianCleanup;
      await started;
      if (!sessionless) {
        // Without a guardian nothing else reports the launch: it ended when the process started.
        if (!launching) markAgentStartup(id, "launched");
        markAgentStartup(id, "processStarted");
      }
      check();
      const receipt = requireHarnessProcessReceipt(
        { version: 1, backend: "host", sessionId: id, pid: child.pid, constructionId },
        id,
        "host",
      );
      published = true;
      outcome = receipt;
    } catch (error) {
      failed = true;
      failure = error;
    }
    try {
      this.constructions.release(constructionSlot);
      if (!published && tools) {
        if (this.preparedTools.get(id) === tools) this.preparedTools.delete(id);
        this.retireTools(tools);
        if (ownedChild) await this.retireChild(id, ownedChild);
      }
    } catch (error) {
      failure = failed
        ? new AggregateError([failure, error], "Original provider startup and cleanup failed.")
        : error;
      failed = true;
    } finally {
      if (runPreparation) {
        if (failed) runWriters!.completeProcess(runPreparation, failure);
        else runWriters!.completeProcess(runPreparation);
      }
      if (httpOrigin && !httpChildObserved) {
        if (ownedChild) this.httpTargets.retainUnknown(httpOrigin);
        else this.httpTargets.releaseUnused(httpOrigin);
      }
      if (this.starts.get(id) === attempt) this.starts.delete(id);
      pending.delete(attempt);
      if (!pending.size && this.pendingStarts.get(id) === pending) this.pendingStarts.delete(id);
    }
    if (failed) throw failure;
    return outcome as HarnessProcessReceipt;
  }

  private grantPruning?: ReturnType<typeof setInterval>;
  /** Expired memory-only grants are otherwise pruned only when another is issued. */
  private startGrantPruning(): void {
    if (this.grantPruning || this.closing) return;
    this.grantPruning = setInterval(() => {
      for (const access of [this.socialAccess, this.runtimeLogAccess, this.conversationAccess])
        access?.service.pruneExpiredGrants?.();
    }, 10 * 60_000);
    this.grantPruning.unref();
  }

  private retireTools(tools: ToolPreparation): void {
    tools.live = false;
    clearTimeout(tools.expiry);
    for (const capability of tools.capabilities) capability.dispose();
    tools.capabilities.clear();
    for (const revoke of tools.revokers) {
      try {
        revoke();
      } catch (error) {
        console.warn("Session tool grant could not be revoked:", error);
      }
    }
    tools.revokers.clear();
  }

  private releaseActiveTools(id: string): void {
    const tools = this.activeTools.get(id);
    if (tools) this.retireTools(tools);
    this.activeTools.delete(id);
    this.socialEnvironments.delete(id);
    this.runtimeLogEnvironments.delete(id);
    this.conversationEnvironments.delete(id);
  }

  private preparation(id: string, owner?: object): ToolPreparation {
    if (this.closing) throw new ProviderStartupCancelled("Host is stopping");
    let tools = this.preparedTools.get(id);
    if (tools && owner && tools.owner && tools.owner !== owner) {
      this.retireTools(tools);
      this.preparedTools.delete(id);
      tools = undefined;
    }
    if (!tools) {
      if (this.preparedTools.size >= 512)
        throw new Error("Session tool preparation capacity reached.");
      tools = { live: true, groups: new Map(), capabilities: new Set(), revokers: new Set() };
      this.preparedTools.set(id, tools);
      const current = tools;
      tools.expiry = setTimeout(() => {
        if (this.preparedTools.get(id) === current && !current.owner) {
          this.preparedTools.delete(id);
          this.retireTools(current);
        }
      }, 60_000);
      tools.expiry.unref();
    }
    if (owner) {
      tools.owner = owner;
      clearTimeout(tools.expiry);
    }
    return tools;
  }

  private async prepareTool(
    id: string,
    tools: ToolPreparation,
    group: SessionToolGroup,
    startupCheck = () => {},
  ): Promise<PreparedTool | undefined> {
    const check = () => {
      startupCheck();
      if (this.closing || !tools.live)
        throw new ProviderStartupCancelled("Provider startup cancelled");
    };
    if (group === "conversation" && tools.conversationSpawn) {
      const value = await tools.conversationSpawn;
      check();
      return value;
    }
    const existing = tools.groups.get(group);
    if (existing) {
      const value = await existing;
      check();
      return value;
    }
    const work = (async (): Promise<PreparedTool | undefined> => {
      const access =
        group === "social"
          ? this.socialAccess
          : group === "conversation"
            ? this.conversationAccess
            : this.runtimeLogAccess;
      if (!access) return undefined;
      const sessionId = id.replace(/#\d+$/, "");
      const prefix =
        group === "runtime-logs" ? "BYCODA_RUNTIME_LOGS" : `BYCODA_${group.toUpperCase()}`;
      try {
        if (group === "social") {
          const social = this.socialAccess!.service;
          const remote = await social.remoteAccess?.(sessionId);
          check();
          if (remote)
            return {
              env: {
                BYCODA_SOCIAL_ENDPOINT: remote.endpoint,
                BYCODA_SOCIAL_TOKEN: remote.token,
                BYCODA_SOCIAL_ENVIRONMENT: remote.environmentId,
              },
            };
          if (await social.isDelegated?.()) return undefined;
          check();
        }
        this.startGrantPruning();
        const issue = (scope?: unknown) =>
          group === "social"
            ? access.service.issueSessionGrant(sessionId, undefined, scope)
            : (access.service as RuntimeLogAccess).issueSessionGrant(
                sessionId,
                undefined,
                scope,
                undefined,
                () => (tools.live ? tools.caller : undefined),
                group === "conversation" ? () => tools.hubLaunch : undefined,
              );
        const grant = await issue();
        const issued = [grant.token];
        tools.revokers.add(() => {
          for (const token of issued) access.service.revokeSessionGrant?.(token);
        });
        check();
        const capability = await this.toolRelay.create({
          group,
          mcpOnly: true,
          upstream: access.endpoint,
          grant,
          renew: async (scope) => {
            if (this.closing || !tools.live) throw new Error("Session tool capability retired.");
            const localSocial = async () => {
              if (
                group === "social" &&
                ((await this.socialAccess!.service.isDelegated?.()) ||
                  (await this.socialAccess!.service.remoteAccess?.(sessionId)))
              )
                throw new Error("Social execution authority moved; reconnect explicitly.");
            };
            await localSocial();
            const fresh = await issue(scope);
            issued.push(fresh.token);
            await localSocial();
            if (this.closing || !tools.live) throw new Error("Session tool capability retired.");
            return fresh;
          },
        });
        if (!tools.live || this.closing) capability.dispose();
        tools.capabilities.add(capability);
        (tools.hubCapabilities ??= new Map()).set(group, capability);
        check();
        return {
          mcpUrl: `${capability.endpoint}/mcp/${group}`,
          projectId: grant.scope.projectId,
          env: {
            [`${prefix}_ENDPOINT`]: capability.endpoint,
            [`${prefix}_TOKEN`]: capability.token,
            [`${prefix}_ENVIRONMENT`]: grant.scope.environmentId,
          },
        };
      } catch (error) {
        check();
        // Helpers without an authoritative session must not inherit any access.
        if (error instanceof ProviderStartupCancelled) throw error;
        if (this.reportGrantWarning(sessionId, group))
          console.warn(
            `Session ${group} tool access was not granted to the provider for ${sessionId}:`,
            error,
          );
        return undefined;
      }
    })();
    tools.groups.set(group, work);
    void work.then(
      (tool) => {
        if (!tool && tools.groups.get(group) === work) tools.groups.delete(group);
      },
      () => {
        if (tools.groups.get(group) === work) tools.groups.delete(group);
      },
    );
    return work;
  }

  /**
   * How a provider may treat one tool call without its own prompt: `read` for a passive Hub read,
   * `host` for an MCP call the Host gates itself (a wired Hub server's tool, a Codex elicitation
   * from one, or a `bywire` call). The wired check uses the names this launch recorded,
   * never the shape of the tool name. Any doubt returns undefined, keeping the provider prompt.
   */
  private async hubToolScope(sessionId: string, args: Record<string, unknown>) {
    const { group, toolId, toolName, server, naming } = args;
    if (typeof toolName === "string" || typeof server === "string") {
      const active = this.activeTools.get(sessionId);
      if (!active?.live || !active.wiredKeys) return undefined;
      if (naming !== "opencode")
        return wiredHubTool(active.wiredKeys, { toolName, server }) ? ("host" as const) : undefined;
      // OpenCode also loads servers from its own files, which its launch configuration does not
      // list: the provider-only connections the Hub publishes count as its own keys.
      if (!openCodeWiredTool(active.wiredKeys, toolName)) return undefined;
      const tool = await active.groups.get("conversation")?.catch(() => undefined);
      const published = tool
        ? await this.mcpHub?.externalMcp(tool.mcpUrl, tool.projectId).catch(() => undefined)
        : undefined;
      const external = parseExternalMcp(published?.externalMcp);
      if (!external || !active.live) return undefined;
      const own = external.servers.flatMap((entry) => entry.passthrough?.aliases.opencode ?? []);
      return openCodeWiredTool(active.wiredKeys, toolName, own) ? ("host" as const) : undefined;
    }
    if (
      (group !== "conversation" && group !== "social" && group !== "runtime-logs") ||
      typeof toolId !== "string" ||
      !toolId ||
      toolId.length > 200
    )
      return undefined;
    const active = this.activeTools.get(sessionId);
    if (!active?.live) return undefined;
    const capability = active.hubCapabilities?.get(group);
    if (!capability) return undefined;
    // A single `bywire` call, resource or prompt. bycoda's own catalog does not hold it.
    const single = group === "conversation" && toolId === "conversation:mcp.tools.call";
    const called = single && typeof args.call === "string" ? bywireReference(args.call) : undefined;
    try {
      const response = await fetch(`${capability.endpoint}/mcp/${group}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${capability.token}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: single
            ? { name: BYWIRE, arguments: { search: (called?.tool ?? "").slice(0, 200), limit: 25 } }
            : { name: BYCODA_HUB_SEARCH, arguments: { query: toolId, limit: 1 } },
        }),
        redirect: "error",
        signal: AbortSignal.timeout(4_000),
      });
      if (!response.ok) {
        await response.body?.cancel();
        return undefined;
      }
      const reply = await response.json();
      const tools = reply?.result?.structuredContent?.data?.tools;
      if (!active.live || !Array.isArray(tools)) return undefined;
      if (single) {
        // Every MCP call reaches the Host's own approval policy, so only known reads skip it.
        const isRead =
          called &&
          (managedProvider(called.server)
            ? called.tool === "list" || called.tool === "status"
            : tools.some(
                (tool) => tool?.tool === `${called.server}/${called.tool}` && tool.write !== true,
              ));
        return isRead ? "read" : "host";
      }
      const tool = tools[0];
      if (tool?.id !== toolId) return undefined;
      if (
        tool.authorizationScope === "read" &&
        Array.isArray(tool.effects) &&
        tool.effects.length > 0 &&
        tool.effects.every((effect: unknown) => effect === "read" || effect === "presentation")
      )
        return "read";
    } catch {
      // A failed scope lookup leaves the existing provider approval in force.
    }
    return undefined;
  }

  private lines(
    child: ProviderChild,
    id: string,
    constructionId: string,
    stream: "stdout" | "stderr",
    onOverflow: (reason: string) => void,
    onLine?: (line: string) => void,
  ): void {
    const maxBytes = stream === "stdout" ? PROVIDER_STDOUT_LINE_BYTES : PROVIDER_STDERR_LINE_BYTES;
    const tokens = [
      this.socialEnvironments.get(id)?.BYCODA_SOCIAL_TOKEN,
      this.runtimeLogEnvironments.get(id)?.BYCODA_RUNTIME_LOGS_TOKEN,
      this.conversationEnvironments.get(id)?.BYCODA_CONVERSATION_TOKEN,
    ].filter((token): token is string => !!token);
    const lines = new ProviderLines(
      maxBytes,
      (line) => {
        for (const token of tokens) line = line.replaceAll(token, "[session credential redacted]");
        onLine?.(line);
        this.idle.touch(child);
        this.emit(`harness-${stream}`, {
          sessionId: id,
          constructionId,
          line,
        });
      },
      () =>
        onOverflow(
          `Provider ${stream} message exceeded the ${maxBytes / 1024 / 1024} MiB limit; bycoda host stopped the process.`,
        ),
    );
    child[stream].setEncoding("utf8");
    child[stream].on("data", (data: string) => lines.push(data));
    child[stream].on("end", () => lines.end());
  }

  private signal(child: ProviderChild, signal: NodeJS.Signals): void {
    try {
      if (process.platform === "win32") child.kill(signal);
      else if (child.pid) process.kill(-child.pid, signal);
    } catch {
      /* already exited */
    }
  }

  async kill(id: string): Promise<void> {
    this.pendingStarts.delete(id);
    this.starts.delete(id);
    const prepared = this.preparedTools.get(id);
    if (prepared) this.retireTools(prepared);
    this.preparedTools.delete(id);
    await this.killCurrent(id);
  }

  private requireChild(id: string, constructionId: unknown): ProviderChild {
    if (!isHarnessConstructionId(constructionId))
      throw new Error("Provider process identity is required.");
    const construction = this.constructions.require(id, constructionId);
    if (this.children.get(id) !== construction.child)
      throw new Error("Provider process identity changed or is no longer running.");
    return construction.child;
  }

  private requireRunWriters(): HostRunWriters {
    if (!this.runWriters) throw new Error("Host run writer authority is unavailable.");
    return this.runWriters;
  }

  private httpSourceHint(value: unknown): HostHttpSourceHint {
    if (!value || typeof value !== "object")
      throw new Error("Original HTTP source metadata is required.");
    const source = value as Record<string, unknown>;
    if (
      typeof source.baseUrl !== "string" ||
      typeof source.directory !== "string" ||
      (source.providerSessionId !== undefined && typeof source.providerSessionId !== "string")
    )
      throw new Error("Invalid original HTTP source metadata.");
    return Object.freeze({
      baseUrl: source.baseUrl,
      directory: source.directory,
      providerSessionId: source.providerSessionId,
    });
  }

  private serviceOrigin(output: string): string | undefined {
    const value = output
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => /^http:\/\/(?:127\.0\.0\.1|localhost):\d+\/?$/i.test(line));
    return value ? new URL(value).origin : undefined;
  }

  private runProcessSource(
    id: string,
    constructionId: string,
    child: ProviderChild,
  ): HostRunProcessSource {
    const cwd = this.processCwds.get(child);
    if (!cwd) throw new Error("Original provider execution directory is unavailable.");
    return Object.freeze({
      sessionId: id,
      constructionId,
      cwd,
      assertCurrent: () => {
        if (this.requireChild(id, constructionId) !== child)
          throw new Error("Original provider construction changed.");
      },
    });
  }

  private writeFrame(id: string, child: ProviderChild, line: string): Promise<void> {
    if (child.stdin.destroyed) throw new Error("Provider process is not running");
    this.idle.touch(child);
    const authorizedExt: string[] = [];
    const frame = authorizeConversationAcpFrame(
      authorizeRuntimeLogsAcpFrame(
        authorizeSocialAcpFrame(line, this.socialEnvironments.get(id) ?? {}),
        this.runtimeLogEnvironments.get(id) ?? {},
      ),
      this.conversationEnvironments.get(id) ?? {},
      { command: process.execPath, args: [process.argv[1]] },
      (name) => authorizedExt.push(name),
    );
    if (authorizedExt.length) {
      const active = this.activeTools.get(id);
      if (active?.live && active.hubLaunch) {
        const wired = new Set(active.hubLaunch.wiredServers);
        let added = false;
        for (const name of authorizedExt) {
          if (!wired.has(name)) {
            wired.add(name);
            added = true;
          }
        }
        if (added) active.hubLaunch = { ...active.hubLaunch, wiredServers: [...wired] };
        // ACP providers show these servers under their entry name.
        active.wiredKeys ??= { hub: new Set(), other: new Set() };
        for (const name of authorizedExt) active.wiredKeys.hub.add(name);
      }
    }
    return this.processLifecycles.write(
      child,
      `${frame}\n`,
      new Error(
        `Provider stdin write timed out (session ${id}, pid ${child.pid}, ${Buffer.byteLength(line)} bytes)`,
      ),
      () => this.retireChild(id, child),
    );
  }

  private async killCurrent(id: string): Promise<void> {
    const child = this.children.get(id);
    if (!child) {
      this.releaseActiveTools(id);
    } else await this.retireChild(id, child);
    // Also drain the captured lifecycle after the close callback removes the child.
    await this.processLifecycles.drainSession(id);
  }

  private retireChild(_id: string, child: ProviderChild): Promise<void> {
    // Original callbacks may arrive after replacement. They can retire only
    // their captured process, never a newer child or pending startup by ID.
    // Keep the current child discoverable until its close callback, including
    // when a bounded caller stops waiting for retirement.
    return this.processLifecycles.retire(child, () => this.stopChild(child));
  }

  private async stopChild(child: ProviderChild): Promise<void> {
    if (child instanceof NativeGuardianChild) {
      await child.stop();
      return;
    }
    if (process.platform === "win32") {
      // Cancel a queued launch or close the original guard's watchdog. Keep its stdin
      // alive until the guard has stopped the provider and its descendants.
      child.kill();
      return;
    }
    child.stdin.destroy();
    if (child.exitCode === null && child.signalCode === null) {
      this.signal(child, "SIGTERM");
      const timer = setTimeout(() => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        this.signal(child, "SIGKILL");
        // The guard needs a full second to escalate against the provider's
        // separate process group before we may kill the guard itself.
      }, 3_000);
      child.once("close", () => clearTimeout(timer));
    }
    // The lifecycle owner joins the actual close observed since construction.
    // OS request completion, exitCode and escalation timers do not certify it.
  }

  /** Call when the Host starts to stop, before anything waits for a provider to end. */
  prepareShutdown(): void {
    this.processLifecycles.prepareShutdown();
  }

  /** Provider processes that still hold up a stop, for its log. */
  pendingShutdown(): string[] {
    return [
      ...this.processLifecycles.pendingSessions().map((id) => `provider ${id}`),
      ...(this.startWork.size ? [`${this.startWork.size} provider start(s)`] : []),
    ];
  }

  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closing = true;
    this.prepareShutdown();
    this.idle.stop();
    clearInterval(this.grantPruning);
    this.starts.clear();
    this.pendingStarts.clear();
    for (const tools of this.preparedTools.values()) this.retireTools(tools);
    this.preparedTools.clear();
    for (const id of this.activeTools.keys()) this.releaseActiveTools(id);
    for (const id of this.streams.keys()) this.stopStream(id);
    const work = [
      ...[...this.children.keys()].map(async (id) => this.kill(id)),
      ...this.startWork,
      this.toolRelay.close(),
    ];
    this.closePromise = Promise.allSettled(work).then(async (results) => {
      const errors = results.flatMap((result) =>
        result.status === "rejected" && !(result.reason instanceof ProviderStartupCancelled)
          ? [result.reason]
          : [],
      );
      try {
        await this.processLifecycles.drainAll();
      } catch (error) {
        if (error instanceof AggregateError) errors.push(...error.errors);
        else errors.push(error);
      }
      if (errors.length)
        throw new AggregateError(errors, "Provider shutdown could not drain every operation.");
    });
    return this.closePromise;
  }
}

class ProviderStartupCancelled extends Error {}
