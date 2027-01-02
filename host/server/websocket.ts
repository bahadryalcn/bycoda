import { createHash } from "node:crypto";
import { DEVICE_PROOF_CAPABILITY } from "../../src/integrations/device-proof";
import { HOST_MODEL_ROUTING } from "../../src/shared/model/host-contracts/model-routing";
import { HOST_PROVIDER_DEFAULTS } from "../../src/shared/model/host-contracts/provider-defaults";
import { PROJECTLESS_SESSIONS_CAPABILITY } from "../../src/shared/model/host-contracts/projectless-sessions";
import { MESSAGE_SUGGESTION_CAPABILITY } from "../../src/shared/model/host-contracts/side-chat";
import { SIDE_THREADS_CAPABILITY } from "../../src/shared/model/host-contracts/side-threads";
import { SESSION_LAYOUT_CAPABILITY } from "../../src/shared/model/host-contracts/session-layout";
import { DEVICE_MEDIA_CAPABILITY } from "../../src/shared/model/host-contracts/native-devices";
import { SUBAGENT_MESSAGE_CAPABILITY } from "../../src/shared/model/host-contracts/subagent-message";
import {
  SESSION_WORK_CAPABILITY,
  WORK_ATTACHMENTS_CAPABILITY,
  WORK_COMPOSE_CAPABILITY,
} from "../../src/shared/model/host-contracts/work-draft";
import {
  PROJECTS_CLONE_JOBS_CAPABILITY,
  PROJECTS_ICONS_CAPABILITY,
} from "../../src/shared/model/host-contracts/projects";
import {
  PULL_REQUESTS_GUIDE_CAPABILITY,
  PULL_REQUESTS_SERVICE_CAPABILITY,
  PULL_REQUESTS_STREAM_CAPABILITY,
  PULL_REQUESTS_WRITE_CAPABILITY,
} from "../../src/shared/model/host-contracts/pull-requests";
import { attachDevServerTunnel, TUNNEL_CAPABILITY } from "../dev-servers/dev-server-tunnel";
import { agentDefaultsCapabilities } from "../settings-defaults/archive-capability";
import { hostBulkDependencies } from "../transport/http/bulk";
import { attachHostWebSocketTransport } from "../transport/ws/server";
import { requestingDeviceName } from "../desktop/remoteActivity";
import { memoized } from "../desktop/requester-name";
import type { ServerBindings } from "./bindings";
import { attachBrowserMedia } from "../browser/browser-media";
import { attachDeviceMedia } from "../devices/device-media";
import { attachEmbeddedBrowser } from "../browser/embedded/embedded-attach";
import { resolveBrowserScope } from "./rpc-browser";
export function createWebsocketRuntime(
  dependencies: Pick<
    ServerBindings,
    | "server"
    | "engine"
    | "mobileIngressSecret"
    | "deviceProofGate"
    | "domainDispatcher"
    | "subscriptionHub"
    | "bulkTransfers"
    | "devServerAccess"
    | "tunnels"
    | "nativeDevicesOwner"
    | "nativeDeliveryOwner"
    | "nativeServicesOwner"
    | "requestWorkspaceOwner"
    | "withWorkspaceOwner"
    | "tasks"
    | "attachmentOwnership"
    | "sharedBrowser"
    | "deviceHost"
    | "featureMeta"
  >,
) {
  const websocket = attachHostWebSocketTransport({
    server: dependencies.server,
    environmentId: dependencies.engine.store.environmentId,
    mobileIngressSecret: dependencies.mobileIngressSecret,
    methods: dependencies.domainDispatcher.methods,
    capabilities: [
      TUNNEL_CAPABILITY,
      "dev.servers.tunnel.v2",
      "browser.sessionScopes.v1",
      "browser.activityRead.v1",
      "browser.ownerPresentationScopes.v1",
      "transport.ws.models.v1",
      HOST_MODEL_ROUTING,
      HOST_PROVIDER_DEFAULTS,
      "transport.ws.devices.v1",
      "transport.ws.devices.video.v1",
      DEVICE_MEDIA_CAPABILITY,
      "devices.touch.v1",
      "devices.recording.v1",
      "transport.ws.devices.preview.mobile.v1",
      "transport.ws.voice.v1",
      // The phone's background voice socket has no HTTP fallback: without this its spoken
      // message ("assistant.request") is refused as incompatible before it is ever sent.
      "assistant.v1",
      "desktop.control.v1",
      "native.services.v1",
      "native.workspaces.v1",
      "native.services.delivery.v1",
      "native.services.workspace.format.bounded.v1",
      "native.services.delivery.ack.v1",
      "native.services.delivery.admission.v1",
      "native.delivery.epochs.v2",
      "native.delivery.epochs.gaps.v1",
      "transport.ws.workspaces.cleanup.v1",
      "transport.ws.sessions.v2",
      "sessions.references.v1",
      "sessions.approvalOccurrence.v1",
      "sessions.approvalGrants.v1",
      "sessions.desktopControlReceipts.v1",
      SIDE_THREADS_CAPABILITY,
      MESSAGE_SUGGESTION_CAPABILITY,
      SUBAGENT_MESSAGE_CAPABILITY,
      "secrets.remoteAnswer.v1",
      ...agentDefaultsCapabilities(),
      PROJECTLESS_SESSIONS_CAPABILITY,
      "transport.ws.queue.v2",
      PULL_REQUESTS_SERVICE_CAPABILITY,
      PULL_REQUESTS_STREAM_CAPABILITY,
      PULL_REQUESTS_WRITE_CAPABILITY,
      PULL_REQUESTS_GUIDE_CAPABILITY,
      "transport.ws.files.v2",
      "transport.ws.terminals.v2",
      "transport.ws.terminals.command.v1",
      "transport.ws.git.v2",
      "transport.ws.notes.v2",
      "transport.ws.tasks.v2",
      "transport.ws.epics.v2",
      PROJECTS_ICONS_CAPABILITY,
      PROJECTS_CLONE_JOBS_CAPABILITY,
      WORK_ATTACHMENTS_CAPABILITY,
      SESSION_LAYOUT_CAPABILITY,
      WORK_COMPOSE_CAPABILITY,
      SESSION_WORK_CAPABILITY,
      "transport.ws.stewards.v2",
      "automations.titles.v1",
      "transport.ws.crews.v2",
      "transport.ws.devServers.v2",
      "transport.ws.sprints.v2",
      "transport.ws.automations.v2",
      "transport.ws.health.v2",
      "transport.ws.bulk.v2",
      DEVICE_PROOF_CAPABILITY,
    ],
    proof: (request, token) => dependencies.deviceProofGate(request, token),
    subscriptions: dependencies.subscriptionHub,
    bulk: dependencies.bulkTransfers,
    // A client may still hold the id of a project that was merged into another one, in links,
    // drafts and caches.
    resolveParams: (params) => dependencies.engine.store.currentProjectIds(params),
    bulkDependencies: async (method, params) => {
      const cwd =
        method === "notes.list" &&
        params.sessionId === undefined &&
        typeof params.projectId === "string"
          ? (await dependencies.engine.store.project(params.projectId)).cwd
          : undefined;
      return hostBulkDependencies(method, params, cwd);
    },
    authenticate: async (token) =>
      await dependencies.engine.store.db.outsideScope(async () => {
        if (!(await dependencies.engine.store.authenticated(token))) return null;
        return {
          id: createHash("sha256").update(token).digest("hex"),
          requesterName: memoized(() => requestingDeviceName(dependencies.engine.store, token)),
          nativeDevices: dependencies.nativeDevicesOwner(token),
          nativeDelivery: dependencies.nativeDeliveryOwner(token),
          nativeServices: dependencies.nativeServicesOwner(token),
          workspaceOwner: dependencies.requestWorkspaceOwner(token),
          retargetTask: (id, target, autoMerge) =>
            dependencies.withWorkspaceOwner(token, (owner) =>
              dependencies.tasks.retarget(id, target, autoMerge, owner),
            ),
          // Domain transactions already own the serialized database scope. Re-entering
          // outsideScope here would queue authorization behind the transaction itself.
          authorized: async () => await dependencies.engine.store.authenticated(token),
          exposeQueueAttachments: (ids, params) =>
            dependencies.engine.store.db.withAuthorization(
              () => dependencies.engine.store.authenticated(token),
              () => dependencies.attachmentOwnership.expose(token, ids, params),
            ),
        };
      }),
    dispatch: async (method, params, context) =>
      await dependencies.engine.store.db.outsideScope(
        async () => await dependencies.domainDispatcher.dispatch(method, params, context),
      ),
  });
  // The tunnel shares the Host listener and its lifecycle: closing the websocket runtime
  // also closes every open dev-server tunnel.
  const tunnel = attachDevServerTunnel({
    server: dependencies.server,
    mobileIngressSecret: dependencies.mobileIngressSecret,
    authenticate: async (token) =>
      await dependencies.engine.store.db.outsideScope(async () =>
        (await dependencies.engine.store.authenticated(token))
          ? {
              id: createHash("sha256").update(token).digest("hex"),
              authorized: async () => await dependencies.engine.store.authenticated(token),
            }
          : null,
      ),
    proof: (request, token) => dependencies.deviceProofGate(request, token),
    portAccess: dependencies.tunnels,
    ownPort: (port) => dependencies.devServerAccess.ownPort(port),
    endpoint: async (params) => await dependencies.devServerAccess.endpoint(params),
  });
  const closeBrowserMedia = attachBrowserMedia({
    server: dependencies.server,
    environmentId: dependencies.engine.store.environmentId,
    mobileIngressSecret: dependencies.mobileIngressSecret,
    proof: (request, token) => dependencies.deviceProofGate(request, token),
    authorized: async (token, scope) =>
      await dependencies.engine.store.db.outsideScope(async () => {
        if (!(await dependencies.engine.store.authenticated(token))) return false;
        if (scope) await resolveBrowserScope(dependencies, scope);
        return true;
      }),
    open: async (params, token) =>
      await dependencies.engine.store.db.outsideScope(async () => {
        const scope = await resolveBrowserScope(dependencies, params);
        await dependencies.sharedBrowser.preparePage(scope, token);
        return {
          ...dependencies.sharedBrowser.openFrameStream(scope, token),
          input: (event: Record<string, unknown>) =>
            dependencies.engine.store.db.outsideScope(() =>
              dependencies.sharedBrowser.dispatch("browser.input", { ...event, ...scope }, token),
            ),
        };
      }),
  });
  const { deviceHost } = dependencies;
  const closeDeviceMedia = deviceHost.media
    ? attachDeviceMedia({
        server: dependencies.server,
        environmentId: dependencies.engine.store.environmentId,
        mobileIngressSecret: dependencies.mobileIngressSecret,
        proof: (request, token) => dependencies.deviceProofGate(request, token),
        authorized: async (token, scope) =>
          await dependencies.engine.store.db.outsideScope(async () => {
            if (!(await dependencies.engine.store.authenticated(token))) return false;
            if (scope?.projectId) await dependencies.engine.store.project(scope.projectId);
            return true;
          }),
        media: deviceHost.media,
        lease: async (token, deviceId, leaseId) => {
          const { db } = dependencies.engine.store;
          // The owner a `devices.control.claim` of this credential is recorded under.
          const owner = `paired:${createHash("sha256").update(token).digest("hex")}`;
          const { control } = deviceHost;
          return {
            ended: await db.outsideScope(() => control.ended(deviceId, owner, leaseId)),
            held: () =>
              db.outsideScope(() =>
                control.assert(deviceId, owner, leaseId).then(
                  () => true,
                  () => false,
                ),
              ),
            press: (write) => db.outsideScope(() => control.touch(deviceId, owner, leaseId, write)),
          };
        },
      })
    : undefined;
  // Only this computer's own desktop app may offer its native page to the Host.
  const closeEmbeddedBrowser = attachEmbeddedBrowser({
    server: dependencies.server,
    environmentId: dependencies.engine.store.environmentId,
    mobileIngressSecret: dependencies.mobileIngressSecret,
    proof: (request, token) => dependencies.deviceProofGate(request, token),
    authorized: async (token, scope) =>
      await dependencies.engine.store.db.outsideScope(async () => {
        const { store } = dependencies.engine;
        if (!(await store.authenticated(token))) return false;
        if ((await store.deviceAuthority(token))?.localDesktop !== true) return false;
        await resolveBrowserScope(dependencies, scope);
        return true;
      }),
    attach: async (scope, token, link, hello) =>
      await dependencies.engine.store.db.outsideScope(() =>
        dependencies.sharedBrowser.attachEmbedded(scope, token, link, hello),
      ),
  });
  return {
    websocket: {
      ...websocket,
      close: async () => {
        closeBrowserMedia();
        closeEmbeddedBrowser();
        closeDeviceMedia?.();
        await tunnel.close();
        await websocket.close();
      },
    },
  };
}
