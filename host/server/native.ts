import { createHash } from "node:crypto";
import { z } from "zod";
import { NativeAssistantBrowserPanelParamsSchema } from "../../src/shared/model/host-contracts/native-services";
import {
  ingestNativeObservations,
  nativeObservationOperation,
} from "../assistant/observations/assistant-native-observations";
import { createRoomNativeSourceAdapter } from "../assistant/room/assistant-room-native-adapter";
import { validateConversationTool } from "../conversation/conversation-tools";
import { createHostAutomationsService } from "../domains/automations/service";
import { createAutomationProposer } from "../automations/proposal";
import { ownerSaves, withOwnerWords } from "./owner-words";
import { HostDomainRefusalError, type HostDomainContext } from "../domains/context";
import { createHostCrewsService } from "../domains/crews/service";
import { withWorkFiles, validateWorkFiles } from "../attachments/work-attachments";
import { createHostPersistenceService } from "../domains/environment/persistence-service";
import { createModelsService } from "../domains/models/service";
import { createNativeDeliveryService } from "../domains/native-delivery/service";
import { createNativeDevicesService } from "../domains/native-devices/service";
import { createNativeServicesService } from "../domains/native-services/service";
import { createNativeServiceUploadService } from "../domains/native-services/upload";
import { createNativeWorkspacesService } from "../domains/native-workspaces/service";
import { createHostStewardsService } from "../domains/stewards/service";
import { createNativeDeliveryStore } from "../native-delivery/native-delivery-store";
import { bindNativeDeliveryOwner } from "../ports/native-delivery";
import { bindNativeDevicesOwner } from "../ports/native-devices";
import { bindNativeServicesOwner } from "../ports/native-services";
import { nativeUploadPlatform } from "../ports/native-workspaces";
import { hostProviderAccounts } from "../providers/provider-accounts";
import {
  applyProviderAccountStyles,
  readProviderAccountStyles,
} from "../providers/provider-account-styles";
import { readDisabledModels } from "../providers/disabled-models";
import { readDisabledProviders } from "../providers/disabled-providers";
import { reusedProviderAuthStatus } from "../providers/provider-auth";
import {
  createProviderAccountStatusCache,
  withProviderAccountStatus,
} from "../providers/provider-account-status";
import type { ServerBindings } from "./bindings";
import { loadWorkVisibility } from "./work-visibility";
import { resolveBinary } from "./support";

/** One Host-wide cache: every catalog read shares the last known sign-in results. */
const accountStatusListeners = new Set<() => void>();
/** Runs when a provider account's definitive sign-in status changes; returns the unsubscribe. */
export function onProviderAccountStatusChange(listener: () => void): () => void {
  accountStatusListeners.add(listener);
  return () => accountStatusListeners.delete(listener);
}
const accountStatuses = createProviderAccountStatusCache({
  probe: async (provider, id) =>
    reusedProviderAuthStatus(provider, (await resolveBinary[provider]()).path, id),
  onChange: () => {
    for (const listener of accountStatusListeners) listener();
  },
});
export function createNativeRuntime(
  dependencies: Pick<
    ServerBindings,
    | "automations"
    | "stewards"
    | "crews"
    | "engine"
    | "attachmentOwnership"
    | "desktop"
    | "managed"
    | "workspaceForOwnerRpc"
    | "managedWorkspaces"
    | "models"
    | "modelTransportLimits"
    | "providers"
    | "deviceHost"
    | "devicePreviews"
    | "nativeAdmissionOwner"
    | "roomAttestationSigner"
    | "assistant"
    | "roomDelegationTarget"
    | "social"
    | "socialPeers"
    | "conversationAccess"
    | "runtimeLogAccess"
    | "terminalLogs"
    | "conversationDesktop"
    | "desktopControl"
    | "visibilityFence"
    | "observationJournal"
    | "withRoomProjectScope"
    | "roomBrowser"
    | "assistantWorkspaceOwner"
    | "assistantBackgroundEffect"
    | "nativeVoiceLeases"
    | "retireNativeVoiceGenerations"
    | "visibilityAdmission"
    | "workspace"
    | "inHost"
    | "mcpBridgeMetadata"
  >,
) {
  const automations = createHostAutomationsService({
    visibility: loadWorkVisibility(dependencies),
    automations: dependencies.automations,
    propose: createAutomationProposer({
      store: dependencies.engine.store,
      profile: () => dependencies.assistant.profile(),
      preview: (schedule) => dependencies.automations.preview(schedule),
    }),
  });
  const { store } = dependencies.engine;
  const automationsService = {
    ...automations,
    save: withOwnerWords(
      store,
      withWorkFiles(dependencies, "automation", automations.save),
      ownerSaves.automation(async (id) =>
        (await dependencies.automations.list()).find((automation) => automation.id === id),
      ),
    ),
  };
  const stewards = createHostStewardsService({
    stewards: dependencies.stewards,
  });
  const stewardsService = {
    ...stewards,
    save: withWorkFiles(dependencies, "steward", stewards.save),
  };
  const crews = createHostCrewsService({ crews: dependencies.crews });
  const crewsService = {
    async call(...args: Parameters<typeof crews.call>) {
      const [method, raw, context] = args;
      if (method === "crews.start" || method === "crews.assign" || method === "crews.member.ask")
        await validateWorkFiles(dependencies, raw, context);
      return crews.call(...args);
    },
  };
  const startCrew = withOwnerWords(
    store,
    (raw: unknown, context: HostDomainContext) => crewsService.call("crews.start", raw, context),
    ownerSaves.crew,
  );
  const askMember = withOwnerWords(
    store,
    (raw: unknown, context: HostDomainContext) =>
      crewsService.call("crews.member.ask", raw, context),
    ownerSaves.member,
  );
  const crewOperation = (method: Parameters<typeof crewsService.call>[0]) => {
    if (method === "crews.start") return startCrew;
    if (method === "crews.member.ask") return askMember;
    return (params: Record<string, unknown>, context: HostDomainContext) =>
      crewsService.call(method, params, context);
  };
  const persistenceService = createHostPersistenceService({
    status: () => dependencies.engine.store.db.persistenceHealth(),
    recover: (authorized) =>
      dependencies.engine.store.db.withAuthorization(authorized, () =>
        dependencies.engine.store.db.recoverPersistence(),
      ),
  });
  const nativeWorkspacesService = createNativeWorkspacesService({
    managed: dependencies.managed,
    workspace: dependencies.workspaceForOwnerRpc,
    touchActivity: (id) => dependencies.managedWorkspaces.touchActivity(id),
  });
  const modelsService = createModelsService({
    read: dependencies.models,
    transportLimits: () => dependencies.modelTransportLimits(),
    accounts: async (onPending) => {
      const inventory = await hostProviderAccounts();
      const [styles, statuses] = await Promise.all([
        readProviderAccountStyles(dependencies.engine.store).catch(() => ({})),
        accountStatuses.read(inventory, onPending),
      ]);
      return withProviderAccountStatus(applyProviderAccountStyles(inventory, styles), statuses);
    },
    providers: dependencies.providers,
    disabledModels: () => readDisabledModels(dependencies.engine.store),
    disabledProviders: () => readDisabledProviders(dependencies.engine.store),
  });
  const nativeDevicesService = createNativeDevicesService();
  const nativeDevicesOwner = (token: string) =>
    bindNativeDevicesOwner(
      {
        store: dependencies.engine.store,
        host: dependencies.deviceHost,
        previews: dependencies.devicePreviews,
      },
      createHash("sha256").update(token).digest("hex"),
      () => dependencies.engine.store.authenticated(token),
    );
  const nativeServicesService = createNativeServicesService();
  const nativeDeliveryService = createNativeDeliveryService();
  const nativeDeliveryJournal = createNativeDeliveryStore(dependencies.engine.store);
  const nativeServiceUploads = createNativeServiceUploadService({
    environmentId: dependencies.engine.store.environmentId,
    platform: nativeUploadPlatform,
    execute: (target, params, context) => nativeServicesService.call(target, params, context),
    deliver: (target, identity, paramsJson, context) =>
      nativeDeliveryService.call(
        "native.services.delivery.apply",
        { ...identity, target, paramsJson },
        context,
      ),
  });
  type NativeBrowserResultLifetime = (
    read: (publish: (value: unknown, valid: () => boolean) => Promise<void>) => Promise<void>,
  ) => Promise<unknown>;
  const nativeServicesOwner = (token: string, retainBrowserResult?: NativeBrowserResultLifetime) =>
    bindNativeServicesOwner(
      {
        store: dependencies.engine.store,
        delegation: async (action, input, authorized) => {
          if (
            action !== "publicKey" &&
            action !== "nativeChallenge" &&
            action !== "origin" &&
            action !== "attest"
          )
            return dependencies.roomDelegationTarget(action, input, authorized);
          const reply = await createRoomNativeSourceAdapter({
            environmentId: dependencies.engine.store.environmentId,
            admission: dependencies.nativeAdmissionOwner,
            signer: dependencies.roomAttestationSigner,
            thread: (id) => dependencies.assistant.threadBinding(id),
          })(action, input, authorized);
          // The policy lives in memory: a Host restart or a registry change drops it, and only the
          // app can commit it again. Say so here, where the app can still answer by doing that.
          if (
            action === "nativeChallenge" &&
            (input.action === "assistant.visibility.capture" ||
              input.action === "assistant.account.capture") &&
            !(await dependencies.visibilityAdmission.qualified(String(input.installationId)))
          )
            throw new HostDomainRefusalError(
              "CONTEXT_CHANGED",
              "conflict",
              true,
              "NATIVE_VISIBILITY_UNQUALIFIED: this app has not confirmed its visible projects on this Host yet.",
            );
          return reply;
        },
        social: dependencies.social,
        peers: dependencies.socialPeers,
        conversation: dependencies.conversationAccess,
        runtimeLogs: dependencies.runtimeLogAccess,
        terminalLogs: dependencies.terminalLogs,
        desktop: dependencies.conversationDesktop,
        desktopControl: dependencies.desktopControl,
        assistantName: () => dependencies.assistant.identityName(),
        assistantPresence: () => dependencies.assistant.nativePresenceStatus(),
        visibilityEpoch: async () => ({
          epoch: dependencies.visibilityFence.currentEpoch(),
        }),
        observationsIngest: async (raw) => {
          const envelope = z
            .strictObject({
              operationJson: z.string().max(32768),
              proof: z.unknown(),
            })
            .parse(raw);
          const operation = nativeObservationOperation.parse(JSON.parse(envelope.operationJson));
          const proof =
            envelope.proof as import("../assistant/native/assistant-native-admission").NativeAdmissionProof;
          if (
            operation.hostId !== dependencies.engine.store.environmentId ||
            proof?.challenge?.installationId !== operation.installationId
          )
            throw new Error("Native observation source changed.");
          const revision = await dependencies.nativeAdmissionOwner.consume(
            {
              installationId: operation.installationId,
              hostId: dependencies.engine.store.environmentId,
              action: "assistant.observations.ingest",
              requestDigest: createHash("sha256").update(envelope.operationJson).digest("hex"),
            },
            proof,
          );
          const projects = await dependencies.engine.store.projects();
          const scopes = operation.entries.flatMap((entry) => {
            const project = entry.sourceCwd
              ? projects.find((project) => project.cwd === entry.sourceCwd)
              : undefined;
            return project ? [{ projectId: project.id, cwd: project.cwd }] : [];
          });
          return dependencies.nativeAdmissionOwner.withEffect(
            operation.installationId,
            revision,
            (lease) =>
              dependencies.engine.store.withProjectIdentityRead(scopes, (projectValid) =>
                ingestNativeObservations({
                  store: dependencies.engine.store,
                  journal: dependencies.observationJournal,
                  operation,
                  verifiedHostId: dependencies.engine.store.environmentId,
                  verifiedInstallationId: operation.installationId,
                  valid: () => lease.valid() && projectValid(),
                  resolve: async (cwd) => {
                    const project = scopes.find((project) => project.cwd === cwd);
                    return project
                      ? {
                          projectId: project.projectId,
                          valid: () => lease.valid() && projectValid(),
                        }
                      : null;
                  },
                  resolvePersonal: async () => ({
                    valid: () => lease.valid() && projectValid(),
                  }),
                }),
              ),
          );
        },
        browserPanel: retainBrowserResult
          ? async (raw) => {
              const params = NativeAssistantBrowserPanelParamsSchema.parse(raw);
              if (
                !params.projectCwd ||
                params.projectCwd.length > 4096 ||
                params.projectCwd.includes("\u0000")
              )
                throw new Error("Invalid Room browser project path.");
              if (params.environmentId !== dependencies.engine.store.environmentId)
                throw new Error("Room browser Host changed.");
              const thread = await dependencies.assistant.threadBinding(params.threadId);
              if (!thread || (thread.projectId && thread.projectId !== params.projectId))
                throw new Error("Room browser source changed.");
              if (
                (await dependencies.engine.store.project(params.projectId)).cwd !==
                params.projectCwd
              )
                throw new Error("Room browser project changed.");
              const { requestId: inputRequestId, takeover, ...input } = params.input;
              if (params.action === "browser.input" && inputRequestId !== params.requestId)
                throw new Error("Original browser input identity changed.");
              if (
                takeover !== undefined &&
                (params.action !== "browser.claim" || typeof takeover !== "boolean")
              )
                throw new Error("Invalid browser control request.");
              // The native panel echoes its current lease on status/claim. It is
              // not a target override and does not grant control for either read.
              if (params.action === "browser.status" || params.action === "browser.claim")
                delete input.leaseId;
              validateConversationTool(params.action, input);
              const deviceHash = createHash("sha256").update(token).digest("hex");
              const authorized = async () =>
                !!(await dependencies.engine.store.authenticated(token)) &&
                !!(await dependencies.assistant.threadBinding(params.threadId));
              const call = {
                threadId: params.threadId,
                projectId: params.projectId,
                family: "conversation" as const,
                action: params.action,
                input,
                requestId: params.requestId,
              };
              return retainBrowserResult(async (publish) =>
                dependencies.withRoomProjectScope(
                  call,
                  authorized,
                  async (valid, captured) => {
                    if (captured.projectCwd !== params.projectCwd)
                      throw new Error("Room browser project changed during qualification.");
                    const rawResult = await dependencies.roomBrowser.call(
                      params.action,
                      input,
                      {
                        environmentId: params.environmentId,
                        projectId: params.projectId,
                        projectCwd: captured.projectCwd,
                        threadId: params.threadId,
                        deviceHash,
                      },
                      params.requestId,
                      async () => valid() && (await authorized()) && valid(),
                      { takeover: takeover === true },
                    );
                    let value = rawResult;
                    if (params.action === "browser.input") {
                      const receipt = rawResult as {
                        state?: string;
                        result?: object;
                      };
                      if (receipt.state !== "completed" || !receipt.result)
                        throw new Error(
                          `Browser input outcome is unknown. Original operation: ${params.requestId}. Check its status; do not resend it.`,
                        );
                      value = {
                        ...receipt.result,
                        operationId: params.requestId,
                      };
                    }
                    await publish(value, valid);
                  },
                  deviceHash,
                ),
              );
            }
          : undefined,
        authorizeAssistantNotification: (input) =>
          dependencies.assistant.authorizeObservedNotification(
            input,
            createHash("sha256").update(token).digest("hex"),
          ),
        authorizeAssistantWorkspace: (input) =>
          dependencies.assistantWorkspaceOwner.authorize(
            {
              ...input,
              environmentId: dependencies.engine.store.environmentId,
            },
            createHash("sha256").update(token).digest("hex"),
          ),
        executeAssistantBackground: (input, actor) => {
          const authorized = async () =>
            (await actor.authorized()) &&
            (await dependencies.assistant.globalRoomBinding())?.id === input.threadId &&
            (await dependencies.conversationDesktop.authorizeBackgroundCallback(
              input.relayId,
              actor.deviceHash,
              input,
            )) &&
            (await actor.authorized());
          return dependencies.assistantBackgroundEffect.execute(input, {
            deviceHash: actor.deviceHash,
            authorized,
          });
        },
        visibilityRevoke: async () => {
          const drained = dependencies.visibilityFence.revokeAll();
          const epoch = dependencies.visibilityFence.currentEpoch();
          return dependencies.nativeVoiceLeases.retireAll(
            dependencies.retireNativeVoiceGenerations,
            async (valid) => {
              await drained;
              if (!valid()) throw new Error("Native voice closure is not confirmed.");
              return { epoch };
            },
          );
        },
        visibilityReopen: (input, authorized) =>
          dependencies.visibilityAdmission.reopen(input, authorized),
        setAssistantPresence: async (state) => {
          await dependencies.assistant.request({ op: "presence.set", state }, "owner");
        },
        workspace: dependencies.workspace,
        inHost: dependencies.inHost,
        describe: dependencies.mcpBridgeMetadata,
      },
      createHash("sha256").update(token).digest("hex"),
      () => dependencies.engine.store.authenticated(token),
    );
  const nativeDeliveryOwner = (token: string) =>
    bindNativeDeliveryOwner(
      {
        store: dependencies.engine.store,
        journal: nativeDeliveryJournal,
        services: nativeServicesOwner(token),
      },
      createHash("sha256").update(token).digest("hex"),
      () => dependencies.engine.store.authenticated(token),
    );
  return {
    automationsService,
    stewardsService,
    crewsService,
    crewOperation,
    persistenceService,
    nativeWorkspacesService,
    modelsService,
    nativeDevicesService,
    nativeDevicesOwner,
    nativeServicesService,
    nativeDeliveryService,
    nativeDeliveryJournal,
    nativeServiceUploads,
    nativeServicesOwner,
    nativeDeliveryOwner,
  };
}
