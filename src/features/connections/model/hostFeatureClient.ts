import { Channel, invoke } from "@tauri-apps/api/core";
import { t } from "../../../shared/i18n";
import { errorText } from "../../../shared/lib/errors";
import { pathKey } from "../../../shared/lib/paths";
import { withTimeout } from "../../../shared/lib/withTimeout";
import { LIVE_STREAM_RPC } from "../../../shared/model/host-contracts/live-stream";
import { backgroundMachineFor, hostProjectFor } from "../../automations/model/hostAutomationClient";
import { machineCapabilities, machineProjects } from "../../automations/model/machineSnapshot";
import { cachedRemoteSessionSummary, remoteRequest } from "./connections";
import {
  localHostIdentity,
  localHostProject,
  localHostSessionRow,
  sameLocalHostFolder,
  subscribeLocalHost,
} from "./localHostState";
import { acquireRemoteHostRuntime } from "./remoteMachineChannel";
import { bindMachineEnvironment } from "./remoteLifecycle";
import {
  DEVICE_ACTIONS_V2_CAPABILITY,
  DEVICE_MEDIA_CAPABILITY,
  DEVICE_VIEWER_CAPABILITY,
  DeviceStreamChunkSchema,
  type DeviceStreamChunk,
} from "../../../shared/model/host-contracts/native-devices";
import { subscribeRemoteRecovered } from "./remoteHealth";
import { parseRemotePath, subscribeRemoteProjects } from "./remoteProjects";
import type { RemoteMachine } from "./protocol";
import {
  dedupeHostToolMachines,
  hostToolTargetKey,
  targetIsProjectHost,
  type HostToolTarget,
} from "./hostToolTarget";

/** Host capability for SSH device sources: `devices.sources.*`, `sourceId` and composite device IDs. */
export const SSH_DEVICE_SOURCES_CAPABILITY = "devices.sources.ssh.v1";

type ResolvedHost = { machine: RemoteMachine; projectId: string };

/** Resolving a local project may spawn the host launcher, so one answer per
 * project is shared by every tool request. Failures are never kept. */
const resolved = new Map<string, Promise<ResolvedHost>>();
const resolvedLocalProjectIds = new Map<string, { projectId: string; knownInIndex: boolean }>();
const toolHosts = new Map<string, Promise<RemoteMachine>>();

function localIdentityKey(): string {
  const identity = localHostIdentity();
  return identity ? `${identity.machineId}\n${identity.environmentId}` : "";
}

let lastLocalIdentityKey = localIdentityKey();

export function invalidateFeatureHosts() {
  resolved.clear();
  resolvedLocalProjectIds.clear();
  toolHosts.clear();
  lastLocalIdentityKey = localIdentityKey();
}

function invalidateLocalFeatureHosts() {
  const nextIdentity = localIdentityKey();
  if (nextIdentity !== lastLocalIdentityKey) {
    lastLocalIdentityKey = nextIdentity;
    for (const cwd of resolved.keys()) {
      if (!parseRemotePath(cwd)) resolved.delete(cwd);
    }
    resolvedLocalProjectIds.clear();
    toolHosts.delete("local");
    return;
  }
  for (const [cwd, entry] of resolvedLocalProjectIds) {
    const current = localHostProject(cwd)?.id;
    if (entry.knownInIndex) {
      if (current !== entry.projectId) {
        resolved.delete(cwd);
        resolvedLocalProjectIds.delete(cwd);
      }
    } else if (current === entry.projectId) {
      entry.knownInIndex = true;
    } else if (current !== undefined) {
      resolved.delete(cwd);
      resolvedLocalProjectIds.delete(cwd);
    }
  }
}

function invalidateRemoteFeatureHosts() {
  for (const cwd of resolved.keys()) {
    if (parseRemotePath(cwd)) resolved.delete(cwd);
  }
}

subscribeLocalHost(invalidateLocalFeatureHosts);
if (typeof window !== "undefined") {
  window.addEventListener("bycoda:remote-machines", invalidateFeatureHosts);
  subscribeRemoteRecovered(invalidateFeatureHosts);
  subscribeRemoteProjects(invalidateRemoteFeatureHosts);
}

async function resolveHost(cwd: string): Promise<ResolvedHost> {
  // A local project belongs to the host running on this computer now; an older
  // saved local link may point at a previous host that lacks newer features.
  let machine = parseRemotePath(cwd)
    ? undefined
    : ((await invoke<RemoteMachine | null>("local_host_connect").catch(() => null)) ?? undefined);
  if (!machine) {
    const machines = await invoke<RemoteMachine[]>("remote_machines");
    machine = backgroundMachineFor(machines, cwd);
  }
  if (!machine) throw new Error("This project's machine is not connected.");
  const project = await hostProjectFor(machine, cwd);
  return { machine, projectId: project.id };
}

function projectHost(cwd: string): Promise<ResolvedHost> {
  if (!cwd.trim()) throw new Error("Choose a project before opening host tools.");
  let pending = resolved.get(cwd);
  if (!pending) {
    pending = withTimeout(resolveHost(cwd), 20_000, "Host discovery");
    resolved.set(cwd, pending);
    pending.catch(() => {
      if (resolved.get(cwd) === pending) resolved.delete(cwd);
    });
  }
  return pending;
}

/** Resolve only the owning machine. Missing remote access must never fall back locally. */
export async function featureHost(cwd: string, capability: string) {
  const host = await projectHost(cwd);
  const capabilities = await machineCapabilities(host.machine);
  if (!capabilities.includes(capability))
    throw new Error("Update bycoda Host on this project's machine to use this feature.");
  return host;
}

/**
 * Whether the Host that owns `cwd` advertises `capability`. Unlike `featureHost` an outdated
 * Host answers false instead of failing; an unreachable one still fails.
 */
export async function hostSupports(cwd: string, capability: string): Promise<boolean> {
  const host = await projectHost(cwd);
  return (await machineCapabilities(host.machine)).includes(capability);
}

/** Session-scoped refusals prove the project and machine route itself are still valid. */
const SESSION_SCOPE_REFUSAL =
  /^Host rejected request: (?:Session not found on this machine|Session belongs to another project\.)$/;

function isSessionScopeRefusal(error: unknown): boolean {
  return SESSION_SCOPE_REFUSAL.test(errorText(error));
}

/**
 * When a folder has alias Host project rows (e.g. different Windows path spellings), a session
 * may live under a sibling row for the exact same folder. Only resolve an alias proven to point
 * at the same folder on the same machine; never cross into a different project.
 */
export async function resolveSessionProjectId(
  cwd: string,
  machine: RemoteMachine,
  projectId: string,
  sessionId: unknown,
): Promise<string> {
  if (typeof sessionId !== "string" || !sessionId) return projectId;
  const remote = parseRemotePath(cwd);
  if (!remote) {
    const identity = localHostIdentity();
    if (
      !identity ||
      identity.machineId !== machine.id ||
      identity.environmentId !== machine.environmentId
    )
      return projectId;
    const row = localHostSessionRow(sessionId);
    if (row && row.projectId !== projectId && sameLocalHostFolder(row.projectId, projectId))
      return row.projectId;
    return projectId;
  }
  if (typeof cachedRemoteSessionSummary !== "function" || typeof machineProjects !== "function")
    return projectId;
  const summary = cachedRemoteSessionSummary(cwd, sessionId);
  if (!summary?.projectId || summary.projectId === projectId) return projectId;
  const projects = await machineProjects(machine).catch(() => []);
  const alias = projects.find(
    (entry) => entry.id === summary.projectId && pathKey(entry.cwd) === pathKey(remote.hostPath),
  );
  return alias ? alias.id : projectId;
}

export async function hostFeatureRequest<T>(
  cwd: string,
  capability: string,
  method: string,
  params: Record<string, unknown> = {},
): Promise<T> {
  const { machine, projectId } = await featureHost(cwd, capability);
  if (!parseRemotePath(cwd)) {
    resolvedLocalProjectIds.set(cwd, {
      projectId,
      knownInIndex: localHostProject(cwd)?.id === projectId,
    });
  }
  const effectiveProjectId = await resolveSessionProjectId(
    cwd,
    machine,
    projectId,
    params.sessionId,
  );
  try {
    return await remoteRequest<T>(machine.id, method, {
      ...params,
      projectId: effectiveProjectId,
    });
  } catch (error) {
    // A removed project or replaced machine must be resolved again next time;
    // a session-only refusal does not invalidate the project's Host mapping.
    if (!isSessionScopeRefusal(error)) {
      resolved.delete(cwd);
      resolvedLocalProjectIds.delete(cwd);
    }
    throw error;
  }
}

/** The current desktop host and saved remote hosts, without opening a project. */
export async function listHostToolMachines(): Promise<RemoteMachine[]> {
  const [local, saved] = await Promise.all([
    invoke<RemoteMachine | null>("local_host_connect").catch(() => null),
    invoke<RemoteMachine[]>("remote_machines"),
  ]);
  return dedupeHostToolMachines(local, Array.isArray(saved) ? saved : []);
}

async function explicitToolHost(target: Exclude<HostToolTarget, { kind: "project" }>) {
  // An SSH device source runs on this computer's Host, which proxies its calls over ssh.
  if (target.kind === "deviceSource") target = { kind: "local" };
  const key = hostToolTargetKey(target);
  let pending = toolHosts.get(key);
  if (!pending) {
    pending = withTimeout(
      (async () => {
        if (target.kind === "local") {
          const machine = await invoke<RemoteMachine | null>("local_host_connect");
          if (!machine) throw new Error("This computer's bycoda Host is not connected.");
          return { ...machine, localHost: true };
        }
        const machines = await invoke<RemoteMachine[]>("remote_machines");
        const machine = machines.find((entry) => entry.id === target.machineId);
        if (!machine) throw new Error("The selected computer is no longer connected.");
        return machine;
      })(),
      20_000,
      "Host discovery",
    );
    toolHosts.set(key, pending);
    pending.catch(() => {
      if (toolHosts.get(key) === pending) toolHosts.delete(key);
    });
  }
  return pending;
}

export type EmbeddedBrowserScope = {
  machineId: string;
  environmentId: string;
  projectId?: string;
  sessionId?: string;
  ownerPresentationScope?: string;
};

/** The same Host and scope as `browser.status`, for the desktop's native page. */
export async function embeddedBrowserScope(
  cwd: string,
  target: HostToolTarget,
  scope: { sessionId?: string; ownerPresentationScope?: string },
): Promise<EmbeddedBrowserScope> {
  const host = target.kind === "project" ? await featureHost(cwd, "browser.shared") : undefined;
  const machine = target.kind === "project" ? host!.machine : await explicitToolHost(target);
  return {
    machineId: machine.id,
    environmentId: machine.environmentId,
    ...(host
      ? { projectId: host.projectId, sessionId: scope.sessionId }
      : { ownerPresentationScope: scope.ownerPresentationScope }),
  };
}

/** Separate native calls may arrive out of order, so each send waits for the one before it. */
function sendInOrder<T>(send: (message: T) => Promise<void>) {
  let sent = Promise.resolve();
  return (message: T) => {
    const next = sent.then(() => send(message));
    sent = next.catch(() => {});
    return next;
  };
}

/** Open the native media socket on the same machine and scope as browser.frame. `send` exists when
 * the Host takes input on it; `onEvent` then receives its `cursor` and `inputFailed` messages. */
export async function openBrowserFrameStream(
  cwd: string,
  target: HostToolTarget,
  scope: { sessionId?: string; ownerPresentationScope?: string },
  onEvent: (message: string) => void = () => {},
) {
  const capability = "browser.frames.binary.v1";
  const host = target.kind === "project" ? await featureHost(cwd, capability) : undefined;
  const machine = target.kind === "project" ? host!.machine : await explicitToolHost(target);
  if (!host && !(await machineCapabilities(machine)).includes(capability))
    throw new Error("Binary browser frames are unavailable");
  const takesInput = (await machineCapabilities(machine)).includes("browser.input.stream.v1");
  const events = new Channel<string>();
  events.onmessage = onEvent;
  const viewerId = await invoke<string>("remote_browser_frames_open", {
    machineId: machine.id,
    environmentId: machine.environmentId,
    scope: host
      ? { projectId: host.projectId, sessionId: scope.sessionId }
      : { ownerPresentationScope: scope.ownerPresentationScope },
    events,
  });
  return {
    read: (after: number) => invoke<ArrayBuffer>("remote_browser_frames_read", { viewerId, after }),
    close: () => invoke<void>("remote_browser_frames_close", { viewerId }),
    ...(takesInput
      ? {
          send: sendInOrder((message: string) =>
            invoke<void>("remote_browser_frames_send", { viewerId, message }),
          ),
        }
      : {}),
  };
}

const HOST_SCOPED_TOOL_METHODS = new Set([
  "voice.local.setup",
  "voice.local.setupStatus",
  "voice.local.models",
  "voice.local.modelAction",
  "voice.local.modelStatus",
  "voice.local.modelCancel",
  "voice.local.start",
  "voice.local.inspect",
  "voice.local.speak",
  "voice.local.speechNext",
  "voice.local.speechCancel",
  "voice.local.transcribe",
  "voice.local.keepAlive",
  "voice.local.release",
  "voice.realtime.secret",
  "voice.call.desktopDefault",
  "voice.cloud.status",
  "voice.cloud.setKey",
  "voice.cloud.transcribe",
  "voice.cloud.models",
  "voice.dictation.process",
  "voice.dictation.cancel",
  "runtimeLogs.read",
  "runtimeLogs.sources",
  "browser.status",
  "browser.claim",
  "browser.release",
  "browser.open",
  "browser.resize",
  "browser.frame",
  "browser.input",
  "browser.dialog",
  "browser.appearance",
  "browser.close",
  "browser.setup",
  "devices.status",
  "devices.setup",
  "devices.start",
  "devices.stop",
  "devices.list",
  "devices.preflight",
  "devices.boot",
  "devices.capture",
  "devices.stream",
  "devices.touch",
  "devices.control.status",
  "devices.control.claim",
  "devices.control.release",
  "devices.control.renew",
  "devices.inspect",
  "devices.action",
  "resources.read",
]);
const PROJECT_BROWSER_METHODS = new Set([
  "browser.annotation.start",
  "browser.annotation.hover",
  "browser.annotation.select",
  "browser.annotation.parent",
  "browser.annotation.traverse",
  "browser.annotation.clear",
  "browser.annotation.read",
  "browser.annotation.cancel",
]);
const OWNER_HOST_METHOD_CAPABILITIES: Readonly<Record<string, string>> = {
  ...Object.fromEntries(Object.keys(LIVE_STREAM_RPC).map((method) => [method, "liveStream.v1"])),
  "browser.profiles.list": "browser.profiles.v1",
  "browser.profiles.sources": "browser.profiles.v1",
  "browser.profiles.update": "browser.profiles.v1",
  "assistant.request": "assistant.v1",
  "voice.tools.list": "voice.tools.v1",
  "voice.tools.call": "voice.tools.v1",
  "voice.tools.cancelDesktop": "voice.tools.v1",
  "desktop.request": "desktop.control.v1",
  "desktop.helper.request": "desktop.control.v1",
  "personal.accounts": "personal.accounts.v1",
  "smartHome.status": "smartHome.v1",
  "smartHome.save": "smartHome.v1",
  "smartHome.test": "smartHome.v1",
  "smartHome.remove": "smartHome.v1",
  "smartHome.everyday": "smartHome.v1",
  "webResearch.status": "webResearch.v1",
  "devices.sources.list": SSH_DEVICE_SOURCES_CAPABILITY,
  "devices.sources.save": SSH_DEVICE_SOURCES_CAPABILITY,
  "devices.sources.remove": SSH_DEVICE_SOURCES_CAPABILITY,
  "devices.sources.connect": SSH_DEVICE_SOURCES_CAPABILITY,
  "studio.settings.get": "studio.v1",
  "studio.settings.update": "studio.v1",
  "studio.capabilities": "studio.v1",
  "studio.status": "studio.v1",
  "studio.jobs.list": "studio.v1",
  "studio.jobs.cancel": "studio.v1",
};
/** Device-less device methods name their SSH source; device-scoped ones carry composite device IDs. */
const SOURCE_SCOPED_DEVICE_METHODS = new Set([
  "devices.status",
  "devices.setup",
  "devices.start",
  "devices.stop",
  "devices.list",
  "devices.preflight",
]);

/**
 * Whether the Host behind this tool target advertises `capability`. A Host that cannot be reached
 * or resolved counts as lacking it, so callers fall back to the older behavior.
 */
export async function hostToolSupports(
  cwd: string,
  target: HostToolTarget,
  capability: string,
): Promise<boolean> {
  try {
    if (target.kind === "project") {
      await featureHost(cwd, capability);
      return true;
    }
    return (await machineCapabilities(await explicitToolHost(target))).includes(capability);
  } catch {
    return false;
  }
}

async function deviceToolMachine(cwd: string, target: HostToolTarget) {
  return target.kind === "project"
    ? (await featureHost(cwd, "device.host")).machine
    : await explicitToolHost(target);
}

export async function deviceViewerAvailable(cwd: string, target: HostToolTarget) {
  const capabilities = await machineCapabilities(await deviceToolMachine(cwd, target));
  return capabilities.includes(DEVICE_VIEWER_CAPABILITY);
}

export async function deviceTouchAvailable(cwd: string, target: HostToolTarget) {
  const capabilities = await machineCapabilities(await deviceToolMachine(cwd, target));
  return capabilities.includes("devices.touch.v1");
}

/** Hosts with `devices.actions.v2` map frame pixels to iOS points for press and swipe. */
export async function deviceFrameInputAvailable(cwd: string, target: HostToolTarget) {
  const capabilities = await machineCapabilities(await deviceToolMachine(cwd, target));
  return capabilities.includes(DEVICE_ACTIONS_V2_CAPABILITY);
}

export interface DeviceMediaConnection {
  send(message: string): Promise<void>;
  close(): void;
}

/** Open the native binary device media socket on the same Host and scope as device reads. */
export async function openDeviceMedia(
  cwd: string,
  target: HostToolTarget,
  deviceId: string,
  onPacket: (packet: Uint8Array) => void,
  onClose: () => void,
): Promise<DeviceMediaConnection> {
  if (target.kind === "deviceSource")
    throw new Error("DEVICE_MEDIA_UNSUPPORTED: SSH device sources use legacy device streams.");
  let host: ResolvedHost | undefined;
  let machine: RemoteMachine;
  if (target.kind === "project") {
    host = await projectHost(cwd);
    machine = host.machine;
  } else {
    machine = await explicitToolHost(target);
  }
  const capabilities = await machineCapabilities(machine);
  if (!capabilities.includes("device.host"))
    throw new Error("DEVICE_STREAM_UNSUPPORTED: Device support is unavailable.");
  if (!capabilities.includes(DEVICE_MEDIA_CAPABILITY))
    throw new Error("DEVICE_MEDIA_UNSUPPORTED: Binary device media is unavailable.");
  let closed = false;
  const packets = new Channel<ArrayBuffer | Uint8Array>();
  packets.onmessage = (payload) => {
    if (closed) return;
    const bytes = ArrayBuffer.isView(payload)
      ? new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength)
      : new Uint8Array(payload);
    if (!bytes.byteLength) {
      closed = true;
      onClose();
      return;
    }
    onPacket(bytes);
  };
  let mediaId: string;
  try {
    mediaId = await invoke<string>("device_media_open", {
      machineId: machine.id,
      environmentId: machine.environmentId,
      scope: host ? { projectId: host.projectId } : {},
      deviceId,
      packets,
    });
  } catch (error) {
    closed = true;
    throw error;
  }
  return {
    // A lease must reach the Host before its touch.
    send: sendInOrder(async (message) => {
      if (closed) throw new Error("Device media stream ended");
      await invoke<void>("device_media_send", { mediaId, message });
    }),
    close: () => {
      if (closed) return;
      closed = true;
      void invoke<void>("device_media_close", { mediaId }).catch(() => {});
    },
  };
}

/** Use the same resolved computer and authenticated connection as device reads. */
export async function subscribeDeviceVideo(
  cwd: string,
  target: HostToolTarget,
  deviceId: string,
  onChunk: (chunk: DeviceStreamChunk) => void,
  onError: (failure: unknown) => void,
): Promise<() => void> {
  const machine = await deviceToolMachine(cwd, target);
  const capabilities = await machineCapabilities(machine);
  if (!capabilities.includes("device.host"))
    throw new Error("DEVICE_STREAM_UNSUPPORTED: Device support is unavailable.");
  if (!capabilities.includes("transport.ws.devices.video.v1"))
    throw new Error("RPC_WS_UNSUPPORTED: Host video subscriptions are unavailable.");
  bindMachineEnvironment(machine.id, machine.environmentId);
  const route = acquireRemoteHostRuntime(machine.id);
  if (!route) throw new Error("RPC_WS_UNSUPPORTED: Host video connection is unavailable.");
  let release = () => {};
  let current = true;
  let started = false;
  const close = () => {
    if (!current) return;
    current = false;
    release();
    route.release();
  };
  try {
    const first = new Promise<void>((resolve, reject) => {
      const fail = (error: unknown) => {
        if (!current) return;
        if (started) onError(error);
        else reject(error);
      };
      release = route.runtime.retain(
        { kind: "deviceVideo", deviceId, viewerId: crypto.randomUUID() },
        {
          parse: (value) => DeviceStreamChunkSchema.safeParse(value),
          commit: (value, input) => {
            if (!current || !input.isCurrent()) return;
            if (!value.success) {
              fail(new Error("DEVICE_STREAM_UNSUPPORTED: The Host could not start device video."));
              return;
            }
            started = true;
            onChunk(value.data);
            resolve();
          },
          closed: () => fail(new Error("Device video connection closed.")),
          onError: fail,
        },
      );
    });
    await withTimeout(first, 6_000, "Device video subscription");
    return close;
  } catch (error) {
    close();
    throw error;
  }
}
async function ownerToolMachine(
  target: Exclude<HostToolTarget, { kind: "project" | "deviceSource" }>,
  expectedEnvironmentId?: string,
) {
  const machine =
    target.kind === "local"
      ? await invoke<RemoteMachine | null>("local_host_connect")
      : (await invoke<RemoteMachine[]>("remote_machines")).find(
          (value) => value.id === target.machineId,
        );
  if (
    !machine ||
    !machine.environmentId ||
    (expectedEnvironmentId && machine.environmentId !== expectedEnvironmentId)
  )
    throw new Error(t("The captured Host is no longer available. Retry its original connection."));
  return structuredClone(machine);
}

/** Global assistant authority belongs to this exact Host, independent of a project. */
export async function captureVoiceToolHost(expectedEnvironmentId?: string) {
  const target = { kind: "local" } as const;
  const machine = await withTimeout(
    ownerToolMachine(target, expectedEnvironmentId),
    20_000,
    "Host discovery",
  );
  return {
    machine,
    request: <T>(
      method: "voice.tools.list" | "voice.tools.call" | "voice.tools.cancelDesktop",
      params: Record<string, unknown>,
    ) => hostToolRequest<T>("", "voice.tools.v1", method, params, target, machine.environmentId),
  };
}

/** Browser/device/resource operations may use an explicitly selected paired host.
 * Other tools keep their conversation project and cannot be retargeted here. */
export async function hostToolRequest<T>(
  cwd: string,
  capability: string,
  method: string,
  params: Record<string, unknown> = {},
  target: HostToolTarget = { kind: "project" },
  expectedEnvironmentId?: string,
): Promise<T> {
  if (target.kind === "deviceSource") {
    if (!method.startsWith("devices.") || expectedEnvironmentId)
      throw new Error("An SSH device source only serves device tools.");
    const local = { kind: "local" } as const;
    const capabilities = await machineCapabilities(await explicitToolHost(local));
    if (!capabilities.includes(SSH_DEVICE_SOURCES_CAPABILITY))
      throw new Error("Update bycoda Host on this computer to use SSH device sources.");
    const scoped = SOURCE_SCOPED_DEVICE_METHODS.has(method)
      ? { ...params, sourceId: target.sourceId }
      : params;
    return hostToolRequest<T>(cwd, capability, method, scoped, local);
  }
  const ownerCapability = OWNER_HOST_METHOD_CAPABILITIES[method];
  if (ownerCapability) {
    if (capability !== ownerCapability || target.kind === "project")
      throw new Error("This owner operation requires its explicit computer and capability.");
    const machine = await ownerToolMachine(target, expectedEnvironmentId),
      environmentId = expectedEnvironmentId ?? machine.environmentId;
    const capabilities = await machineCapabilities(machine);
    if (!capabilities.includes(ownerCapability))
      throw new Error("Update bycoda Host on the selected computer to use this feature.");
    const current = await ownerToolMachine(target, environmentId);
    const route = (value: RemoteMachine) =>
      JSON.stringify([value.id, value.environmentId, value.endpoint, value.ssh ?? null]);
    if (route(current) !== route(machine))
      throw new Error(t("The captured Host connection changed. Retry its original connection."));
    // Owner requests carry canonical IDs already verified on this exact Host.
    // The Native expected-environment guard also fences endpoint resolution/disclosure.
    const result = await remoteRequest<T>(machine.id, method, params, false, false, environmentId);
    if (route(await ownerToolMachine(target, environmentId)) !== route(machine))
      throw new Error(
        "The Host connection changed before its reply. The outcome is unknown; retry the original request.",
      );
    return result;
  }
  if (expectedEnvironmentId)
    throw new Error("This tool does not support a captured owner Host target.");
  if (target.kind === "project") return hostFeatureRequest<T>(cwd, capability, method, params);
  const annotation = PROJECT_BROWSER_METHODS.has(method);
  if (!HOST_SCOPED_TOOL_METHODS.has(method) && !annotation)
    throw new Error(
      "This tool follows the conversation's project and cannot use another computer.",
    );
  const key = hostToolTargetKey(target);
  const machine = await explicitToolHost(target);
  if (annotation && !targetIsProjectHost(cwd, target, [machine]))
    throw new Error("Browser annotations are available only on this project's computer.");
  if (annotation) return hostFeatureRequest<T>(cwd, capability, method, params);
  const capabilities = await machineCapabilities(machine);
  if (!capabilities.includes(capability))
    throw new Error("Update bycoda Host on the selected computer to use this feature.");
  if (
    (method.startsWith("devices.") || method === "browser.setup") &&
    !capabilities.includes("host.tools.machine-targets")
  )
    throw new Error("Update bycoda Host on the selected computer to use machine selection.");
  try {
    // A project/session ID from the conversation has no meaning on another host.
    const { projectId: _projectId, sessionId: _sessionId, ...hostParams } = params;
    return await remoteRequest<T>(machine.id, method, hostParams);
  } catch (error) {
    toolHosts.delete(key);
    throw error;
  }
}
