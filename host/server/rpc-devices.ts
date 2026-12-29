import {
  desktopActorId,
  desktopOperationId,
  openDesktopResource,
  openDesktopReview,
  sealDesktopResource,
  sealDesktopReview,
  type DesktopReviewScope,
} from "../desktop/reviewed-desktop-scope";
import { deviceProofThumbprint, parseDeviceProofJwk } from "../../src/integrations/device-proof";
import { isTunnelIngress } from "../security/ingress";
import { requireDeviceProof } from "../security/device-proof";
import { readHostAccess } from "../security/access/access-center";
import { inlineSessionSync } from "../sessions/inlineSessionSync";
import { previewRewindHistory } from "../sessions/transcriptPage";
import { RemoteChanges } from "../workspaces/remoteChanges";
import { SessionRowsSchema } from "../../src/shared/model/host-contracts/session-rows";
import type { ServerBindings } from "./bindings";
import type { OwnerRpcRequest } from "./owner-rpc-context";
import { saveDisabledModels } from "../providers/disabled-models";
import { saveDisabledProviders } from "../providers/disabled-providers";
import {
  readBykitEnabled,
  readBykitStatus,
  saveBykitAutoUpdate,
  saveBykitEnabled,
} from "../bykit/bykit-hint";
import { clearConversationToolsBridgeCache } from "../../src/integrations/harness/core/conversationToolsBridge";
import { invalidateBykitLaunches } from "../../src/integrations/harness/core/bykitLaunch";
import { readAgentDevicesEnabled, saveAgentDevicesEnabled } from "../devices/device-agent-access";
import { deviceRecordingsOf } from "../devices/device-recording";
import { handleSshSourceRpc, type SshSourceMethod } from "../devices/ssh/ssh-source-rpc";
import {
  readStallProfilesEnabled,
  saveStallProfilesEnabled,
} from "../diagnostics/stall-profile-setting";
import {
  readProviderAccountStyles,
  saveProviderAccountStyles,
} from "../providers/provider-account-styles";
import { monotonicNow } from "../../src/shared/lib/time/timestamps";
import { pruneRemovedAccountsFromSessions } from "./rpc-model-routing";

/** Bound how long one `machine.changes` call waits on cold Git watch resolution (`git rev-parse`). */
export const MACHINE_CHANGES_GIT_WATCH_BUDGET_MS = 500;

async function readSettings(
  { tasks, engine, bykitUpdater }: Pick<ServerBindings, "tasks" | "engine" | "bykitUpdater">,
  includeUsage: boolean,
) {
  const [settings, providerAccountStyles, stallProfiles, agentDevices, bykitStatus] =
    await Promise.all([
      includeUsage ? tasks.limits.state() : tasks.limits.settings(),
      readProviderAccountStyles(engine.store),
      readStallProfilesEnabled(engine.store),
      readAgentDevicesEnabled(engine.store),
      readBykitStatus(engine.store, { updater: bykitUpdater }),
    ]);
  return { ...settings, providerAccountStyles, stallProfiles, agentDevices, bykitStatus };
}

async function requireDeviceManagement(
  { engine }: Pick<ServerBindings, "engine">,
  { tokenHash }: Pick<OwnerRpcRequest, "tokenHash">,
): Promise<void> {
  // Beside the writer queue: the desktop asks every few seconds.
  const allowed = await engine.store.db.readScope(() =>
    engine.store.db.prepare("SELECT id FROM devices WHERE hash=? AND management>0").get(tokenHash),
  );
  if (!allowed) throw new Error("Device management permission required.");
}

export async function handleDevicesRpc(
  dependencies: Pick<
    ServerBindings,
    | "nativeDevicesService"
    | "deviceHost"
    | "tasks"
    | "mobilePairing"
    | "engine"
    | "mobileLan"
    | "mobileTailnet"
    | "desktopTls"
    | "lanDiscovery"
    | "nearbyRequests"
    | "tunnels"
    | "tunnelIngress"
    | "workspace"
    | "diagnostics"
    | "sharedBrowser"
    | "conversationPreviews"
    | "heldPolls"
    | "remoteChanges"
    | "sessionSourceEpoch"
    | "projectChangeSnapshot"
    | "taskChangeEtag"
    | "gitWatches"
    | "desktopSigningSecret"
    | "scopedDesktopCall"
    | "invalidateModelCatalog"
    | "bykitUpdater"
    | "mcpHub"
  >,
  request: OwnerRpcRequest,
): Promise<void> {
  switch (request.input.method) {
    case "devices.preview.mobile.start":
    case "devices.preview.mobile.status":
    case "devices.preview.impact":
    case "devices.setup":
    case "devices.stop":
    case "devices.status":
    case "devices.preflight":
    case "devices.preview":
    case "devices.preview.status":
    case "devices.start":
    case "devices.list":
    case "devices.boot":
    case "devices.capture":
    case "devices.stream":
    case "devices.touch":
    case "devices.control.status":
    case "devices.control.claim":
    case "devices.control.release":
    case "devices.control.renew":
    case "devices.inspect":
    case "devices.action":
      request.result = await dependencies.nativeDevicesService.call(
        request.input.method,
        request.params,
        request.domainContext,
        {
          legacy: true,
        },
      );
      break;
    case "devices.sources.list":
    case "devices.sources.save":
    case "devices.sources.remove":
    case "devices.sources.connect": {
      // Owner credentials only: these methods are in no agent, Room or voice catalog.
      const sources = dependencies.deviceHost.sources;
      if (!sources) throw new Error("DEVICE_SOURCE_UNKNOWN: This Host has no device sources.");
      request.result = await handleSshSourceRpc(sources, {
        method: request.input.method as SshSourceMethod,
        params: request.params,
        thisComputer: request.thisComputer,
      });
      break;
    }
    case "devices.recording.start":
    case "devices.recording.stop":
    case "devices.recording.status":
      // Owner calls only; agents reach the same service through their conversation tools.
      request.result = await deviceRecordingsOf(dependencies.engine).call(
        request.input.method,
        request.params,
        { scope: "owner", agent: false },
      );
      break;
    case "host.settings.get":
      request.result = await readSettings(dependencies, request.params.includeUsage !== false);
      break;
    case "host.settings.save":
      if (request.params.providerAccountStyles !== undefined) {
        const { previous: prevStyles, next: nextStyles } = await saveProviderAccountStyles(
          dependencies.engine.store,
          request.params.providerAccountStyles,
        );
        const removed = new Set<string>();
        for (const provider of ["claude", "codex", "grok", "antigravity"] as const) {
          const prev = prevStyles[provider];
          const next = nextStyles[provider];
          if (!prev || !next) continue;
          const nextHasEntries = Object.keys(next).length > 0;
          for (const id of Object.keys(prev)) {
            if (id in next) continue;
            if (id !== "default" || nextHasEntries) removed.add(`${provider}\n${id}`);
          }
        }
        if (removed.size > 0) {
          await pruneRemovedAccountsFromSessions(dependencies.engine, (harness, accountId) =>
            removed.has(`${harness}\n${accountId}`),
          );
        }
      }
      if (request.params.disabledModels !== undefined)
        await saveDisabledModels(dependencies.engine.store, request.params.disabledModels);
      if (request.params.disabledProviders !== undefined)
        await saveDisabledProviders(dependencies.engine.store, request.params.disabledProviders);
      if (
        request.params.providerAccountStyles !== undefined ||
        request.params.disabledModels !== undefined
      )
        dependencies.invalidateModelCatalog();
      if (request.params.bykitInstructions !== undefined) {
        const previous = await readBykitEnabled(dependencies.engine.store);
        const enabled = await saveBykitEnabled(
          dependencies.engine.store,
          request.params.bykitInstructions,
        );
        if (enabled !== previous) {
          invalidateBykitLaunches();
          // Warm providers compare the publication generation before reusing their launch.
          dependencies.mcpHub.resetPublications();
          clearConversationToolsBridgeCache();
        }
      }
      if (request.params.bykitAutoUpdate !== undefined)
        await saveBykitAutoUpdate(dependencies.engine.store, request.params.bykitAutoUpdate);
      if (request.params.stallProfiles !== undefined)
        await saveStallProfilesEnabled(dependencies.engine.store, request.params.stallProfiles);
      if (request.params.agentDevices !== undefined)
        await saveAgentDevicesEnabled(dependencies.engine.store, request.params.agentDevices);
      if (request.params.settings !== undefined)
        await dependencies.tasks.limits.save(request.params.settings);
      // Background publishers only need confirmation after all writes have succeeded.
      request.result =
        request.params.ackOnly === true
          ? { saved: true }
          : await readSettings(dependencies, request.params.includeUsage !== false);
      void dependencies.tasks
        .tick()
        .catch((error) => console.warn("Task scheduler tick failed", error));
      break;
    case "bykit.update.check": {
      const check = await dependencies.bykitUpdater.checkAvailable();
      const bykitStatus = await readBykitStatus(dependencies.engine.store, {
        updater: dependencies.bykitUpdater,
      });
      request.result = { check, bykitStatus };
      break;
    }
    case "bykit.update.install": {
      const result = await dependencies.bykitUpdater.installUpdate();
      clearConversationToolsBridgeCache();
      const bykitStatus = await readBykitStatus(dependencies.engine.store, {
        updater: dependencies.bykitUpdater,
      });
      request.result = { result, bykitStatus };
      break;
    }
    case "mobile.pairing.create":
      request.result = await dependencies.mobilePairing.create(request.token, request.params);
      break;
    case "mobile.pairing.status":
      request.result = await dependencies.mobilePairing.status(
        request.token,
        request.params.pairingId,
      );
      break;
    case "mobile.pairing.cancel":
      request.result = await dependencies.mobilePairing.cancel(
        request.token,
        request.params.pairingId,
      );
      break;
    case "host.access.read":
      request.result = await readHostAccess(
        dependencies.engine.store.environmentId,
        {
          devices: async () =>
            await (request.params.includeDevicePermissions === true ||
            request.params.includeFileAccess === true
              ? dependencies.engine.store.pairedDeviceDetails(request.token)
              : dependencies.engine.store.pairedDevices(request.token)),
          lan: async () => await dependencies.mobileLan.status(),
          privateNetwork: async () => await dependencies.mobileTailnet.status(),
          tunnels: async () => await dependencies.tunnels.status(),
        },
        undefined,
        { includeFileAccess: request.params.includeFileAccess === true },
      );
      break;
    case "devices.paired":
      if (
        !request.input.params ||
        typeof request.input.params !== "object" ||
        Array.isArray(request.input.params) ||
        Object.keys(request.params).length !== 0
      )
        throw new Error("Unexpected devices.paired parameters");
      request.result = await dependencies.engine.store.pairedDeviceDetails(request.token);
      break;
    case "devices.applyRecovery":
      await dependencies.engine.store.applyDeviceRecovery(
        HostDeviceAccessRequest.parse(request.input.params),
        request.token,
      );
      request.result = { applied: true };
      break;
    case "devices.setManagement":
      if (
        Object.keys(request.params).some((key) => key !== "id" && key !== "enabled") ||
        typeof request.params.id !== "string" ||
        !/^[a-zA-Z0-9_-]{1,128}$/.test(request.params.id) ||
        typeof request.params.enabled !== "boolean"
      )
        throw new Error("Invalid paired device permission");
      request.result = {
        updated: await dependencies.engine.store.setDeviceManagement(
          request.params.id,
          request.token,
          request.params.enabled,
        ),
      };
      break;
    case "devices.setFileAccess":
      if (
        Object.keys(request.params).some((key) => key !== "id" && key !== "enabled") ||
        typeof request.params.id !== "string" ||
        !/^[a-zA-Z0-9_-]{1,128}$/.test(request.params.id) ||
        typeof request.params.enabled !== "boolean"
      )
        throw new Error("Invalid paired device permission");
      request.result = {
        updated: await dependencies.engine.store.setDeviceFileAccess(
          request.params.id,
          request.token,
          request.params.enabled,
        ),
      };
      break;
    case "devices.revokeOther":
      if (
        Object.keys(request.params).some((key) => key !== "id") ||
        typeof request.params.id !== "string" ||
        !/^[a-zA-Z0-9_-]{1,128}$/.test(request.params.id)
      )
        throw new Error("Invalid paired device identity");
      request.result = {
        revoked: await dependencies.engine.store.revokeOtherDevice(
          String(request.params.id),
          request.token,
        ),
      };
      break;
    case "mobile.access.status":
      if (
        request.params.mode !== undefined &&
        !["lan", "tailscale"].includes(String(request.params.mode))
      )
        throw new Error("Invalid phone connection mode.");
      request.result =
        request.params.mode === "lan"
          ? await dependencies.mobileLan.status()
          : await dependencies.mobileTailnet.status();
      break;
    case "mobile.access.enable":
      if (
        request.params.mode !== undefined &&
        !["lan", "tailscale"].includes(String(request.params.mode))
      )
        throw new Error("Invalid phone connection mode.");
      request.result =
        request.params.mode === "lan"
          ? await dependencies.mobileLan.enable(request.params.address)
          : await dependencies.mobileTailnet.enable(request.params.address);
      // LAN phone access decides whether an unchosen Tailscale listener runs.
      if (request.params.mode === "lan") await dependencies.mobileTailnet.refresh().catch(() => {});
      break;
    case "mobile.access.disable":
      if (
        request.params.mode !== undefined &&
        !["lan", "tailscale"].includes(String(request.params.mode))
      )
        throw new Error("Invalid phone connection mode.");
      request.result =
        request.params.mode === "tailscale"
          ? await dependencies.mobileTailnet.disable()
          : await dependencies.mobileLan.disable();
      if (request.params.mode !== "tailscale")
        await dependencies.mobileTailnet.refresh().catch(() => {});
      break;
    case "desktop.access.status":
      request.result = await dependencies.desktopTls.status();
      break;
    case "desktop.access.setEnabled": {
      if (
        Object.keys(request.params).some((key) => key !== "enabled") ||
        typeof request.params.enabled !== "boolean"
      )
        throw new Error("Invalid desktop access setting.");
      await requireDeviceManagement(dependencies, request);
      const status = await dependencies.desktopTls.setEnabled(request.params.enabled);
      // Discovery answers only while desktop access is on.
      await dependencies.lanDiscovery.setEnabled(status.enabled);
      request.result = status;
      break;
    }
    case "desktop.nearby.list":
      await requireDeviceManagement(dependencies, request);
      request.result = { requests: dependencies.nearbyRequests.list() };
      break;
    case "desktop.nearby.answer":
      await requireDeviceManagement(dependencies, request);
      request.result = dependencies.nearbyRequests.answer(request.params);
      break;
    case "tunnels.status":
      request.result = await dependencies.tunnels.status();
      break;
    case "tunnels.start":
      request.result = await dependencies.tunnels.start(request.params);
      break;
    case "tunnels.stop":
      request.result = await dependencies.tunnels.stop(request.params);
      break;
    case "tunnels.phones":
      request.result = await dependencies.tunnels.setPhonesOverPublic(request.params);
      // Turning it off also ends the phone sockets a public tunnel already carries.
      if (!dependencies.tunnels.allowsPhonesOverPublic())
        await dependencies.tunnelIngress.closeRefused();
      break;
    case "tunnels.credential":
      request.result = await dependencies.tunnels.credential(request.params);
      break;
    case "devices.bindProofKey": {
      // Binds the calling credential to a client key, once. Public tunnels never carry it.
      if (isTunnelIngress(request.request))
        throw new Error("A device key is bound over a private connection, not a public tunnel.");
      const jwk = parseDeviceProofJwk(request.params.proofKey);
      if (!jwk) throw new Error("A device proof key is required.");
      const key = { jkt: deviceProofThumbprint(jwk), x: jwk.x };
      const bound = (await dependencies.engine.store.deviceAuthority(request.token))?.binding;
      // A bound caller already showed a proof for its stored key at the gate; this only
      // confirms it is the same key. An unbound caller proves possession of the new key here.
      if (!bound) {
        const proof = requireDeviceProof({
          request: request.request,
          token: request.token,
          environmentId: dependencies.engine.store.environmentId,
          binding: key,
        });
        if (!proof.ok) throw new Error(`Device proof is missing or invalid (${proof.reason}).`);
      }
      const outcome = await dependencies.engine.store.bindDeviceProofKey(request.token, key);
      if (outcome === "different")
        throw new Error("This credential is already bound to a different key.");
      if (outcome === "unknown") throw new Error("Device credential is invalid or revoked");
      request.result = { proofBound: true, jkt: key.jkt };
      break;
    }
    case "devices.revokeSelf":
      dependencies.workspace.cancelSearches(request.tokenHash);
      dependencies.diagnostics.revoke(request.token);
      dependencies.sharedBrowser.revoke(request.token);
      dependencies.conversationPreviews.revoke(request.tokenHash);
      // Only the caller's own credential. Sessions and other devices
      // are unaffected; the host keeps running.
      request.result = {
        revoked: await dependencies.engine.store.revokeToken(request.token),
      };
      break;
    case "machine.changes": {
      dependencies.heldPolls.set(request.pollState, request.token);
      request.response.once("close", () => {
        dependencies.heldPolls.delete(request.pollState);
      });
      const inlineSessionIds = request.params.inlineSessionIds;
      if (
        inlineSessionIds !== undefined &&
        (!Array.isArray(inlineSessionIds) ||
          inlineSessionIds.length > 64 ||
          inlineSessionIds.some(
            (id) => typeof id !== "string" || id.length === 0 || id.length > 1024,
          ))
      )
        throw new Error("Invalid inline session selection");
      const gitInput = Array.isArray(request.params.git)
        ? (request.params.git as { cwd: string; known?: string }[])
        : undefined;
      if (gitInput) {
        for (const entry of gitInput) {
          if (entry && typeof entry.cwd === "string" && entry.cwd)
            dependencies.gitWatches.touch?.(entry.cwd);
        }
      }
      const gitWatchDeadline = monotonicNow() + MACHINE_CHANGES_GIT_WATCH_BUDGET_MS;
      request.result = await dependencies.remoteChanges.read(
        {
          inlineSync: request.params.inlineSync === true,
          instanceId:
            typeof request.params.instanceId === "string" ? request.params.instanceId : undefined,
          sessions: Array.isArray(request.params.sessions)
            ? (request.params.sessions as {
                sessionId: string;
                revision: number;
                sourceEpoch?: string;
              }[])
            : [],
          projects: Array.isArray(request.params.projects)
            ? (request.params.projects as { projectId: string; known?: string }[])
            : [],
          rows: SessionRowsSchema.optional().parse(request.params.rows),
          tasksKnown:
            typeof request.params.tasksKnown === "string" ? request.params.tasksKnown : undefined,
          git: gitInput,
          waitMs: Number(request.params.waitMs),
          demandChanged: request.params.demandChanged === true,
        },
        async (sessionId) => {
          if (!(await dependencies.engine.store.sessionReadMetadata(sessionId))) return undefined;
          const epoch = await dependencies.sessionSourceEpoch(sessionId);
          const host = await dependencies.engine.store.sessionReadMetadata(sessionId);
          if (!host) return undefined;
          if (epoch !== (await dependencies.sessionSourceEpoch(sessionId)))
            throw new Error("Session read owner changed; retry");
          return { revision: host.revision, sourceEpoch: epoch };
        },
        dependencies.projectChangeSnapshot,
        () => request.closing || request.response.destroyed || request.pollState.revoked,
        dependencies.taskChangeEtag,
        async (cwd) => {
          if (dependencies.gitWatches.watching?.(cwd)) return dependencies.gitWatches.read(cwd);
          const pending = dependencies.gitWatches.read(cwd);
          const remainingMs = Math.max(0, gitWatchDeadline - monotonicNow());
          let timer: ReturnType<typeof setTimeout> | undefined;
          const settled = await Promise.race([
            pending.then((value) => ({ done: true as const, value })),
            new Promise<{ done: false }>((resolve) => {
              timer = setTimeout(() => resolve({ done: false }), remainingMs);
              timer.unref?.();
            }),
          ]);
          clearTimeout(timer);
          if (settled.done) return settled.value;
          void pending.then(
            () => dependencies.engine.store.changes?.notify(),
            () => undefined,
          );
          // Not "unwatchable": that answer makes clients drop the watch and poll Git again.
          return { etag: "", watching: false, pending: true };
        },
        request.tokenHash,
        () => dependencies.engine.store.authenticated(request.token),
      );
      request.result = await inlineSessionSync(
        {
          inlineSync: request.params.inlineSync === true,
          inlineSessionIds: inlineSessionIds as string[] | undefined,
          sessions: request.params.sessions as {
            sessionId: string;
            revision: number;
            sourceEpoch?: string;
          }[],
          projects: [],
        },
        request.result as Awaited<ReturnType<RemoteChanges["read"]>>,
        async (id, revision) => {
          const metadata = await dependencies.engine.store.sessionReadMetadata(id);
          if (!metadata) return undefined;
          const sourceEpoch = await dependencies.sessionSourceEpoch(id);
          const sync = await dependencies.engine.store.sync(id, revision);
          if (sourceEpoch !== (await dependencies.sessionSourceEpoch(id))) return undefined;
          return sync.kind === "delta"
            ? {
                ...sync,
                value: {
                  ...sync.value,
                  sourceEpoch,
                  session: {
                    ...sync.value.session,
                    ...previewRewindHistory(sync.value.session),
                  },
                },
              }
            : undefined;
        },
      );
      if (!(await dependencies.engine.store.authenticated(request.token)))
        throw new Error("Device authorization was revoked");
      break;
    }
    case "ssh.workspace.catalog.read":
    case "ssh.workspace.review":
    case "ssh.workspace.approve":
    case "ssh.workspace.status":
    case "ssh.workspace.close.review":
    case "ssh.workspace.close.approve": {
      const mode = request.input.method.slice("ssh.workspace.".length);
      const secret = await dependencies.desktopSigningSecret();
      const scope: DesktopReviewScope = {
        environmentId: dependencies.engine.store.environmentId,
        projectId: String(request.params.projectId ?? ""),
        sessionId: String(request.params.sessionId ?? ""),
        feature: "ssh-workspace",
      };
      const fields =
        mode === "catalog.read"
          ? []
          : mode === "review"
            ? ["connectionId"]
            : mode === "close.review"
              ? ["workspaceId"]
              : mode === "status"
                ? ["requestId", "workspaceId"]
                : ["reviewId", "requestId"];
      if (
        mode === "status" &&
        Object.hasOwn(request.params, "requestId") === Object.hasOwn(request.params, "workspaceId")
      )
        throw new Error("SSH status requires exactly one owned identity");
      const bound = { ...request.params };
      if (Object.hasOwn(request.params, "requestId"))
        bound.requestId = desktopOperationId(
          secret,
          request.token,
          scope,
          request.params.requestId,
        );
      if (Object.hasOwn(request.params, "reviewId"))
        bound.reviewId = openDesktopReview(secret, request.token, scope, request.params.reviewId);
      if (Object.hasOwn(request.params, "workspaceId"))
        bound.workspaceId = openDesktopResource(
          secret,
          request.token,
          scope,
          "workspace",
          request.params.workspaceId,
        );
      request.result = await dependencies.scopedDesktopCall(
        request.token,
        request.input.method,
        bound,
        fields,
        {
          actorId: desktopActorId(secret, request.token, scope),
        },
      );
      if (!request.result || typeof request.result !== "object" || Array.isArray(request.result))
        throw new Error("Invalid SSH workspace response");
      const response = { ...(request.result as Record<string, unknown>) };
      if (mode === "review" || mode === "close.review")
        response.reviewId = sealDesktopReview(
          secret,
          request.token,
          scope,
          response.reviewId,
          response.expiresAt,
        );
      if (Object.hasOwn(response, "workspaceId"))
        response.workspaceId = sealDesktopResource(
          secret,
          request.token,
          scope,
          "workspace",
          response.workspaceId,
        );
      request.result = response;
      break;
    }
  }
}
import { HostDeviceAccessRequest } from "@bycoda/account-contracts";
