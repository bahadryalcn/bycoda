import {
  personalAccountsRequestSchema,
  personalAccountsResponseSchema,
  personalAccountSchema,
  personalAccountInputSchema,
  personalMailSchema,
  personalOAuthStatusSchema,
} from "./personal-accounts";
import {
  SmartHomeEverydayRequestSchema,
  SmartHomeEverydayResultSchema,
  SmartHomeEverydayEntitySchema,
  SmartHomeConnectionStatusSchema,
  SmartHomeRemoveResultSchema,
  SmartHomeSaveRequestSchema,
  SmartHomeTestRequestSchema,
  SmartHomeTestResultSchema,
} from "./smart-home";
import { WEB_RESEARCH_RPC_SCHEMAS } from "./web-research";
import { nativeRuntimeLogMethods } from "./native-runtime-log-methods";
import {
  GITHUB_WORK_ITEMS,
  workItemGetParams,
  workItemResult,
  workItemSearchParams,
} from "./work-items";
import { MESSAGE_SUGGESTION_CAPABILITY, SIDE_CHAT_RPC } from "./side-chat";
import { SUBAGENT_MESSAGE_CAPABILITY, SUBAGENT_MESSAGE_RPC } from "./subagent-message";
import { SESSION_APPROVAL_GRANTS_CAPABILITY } from "../sessionApprovalGrant";
import {
  RevokeSessionApprovalGrantParamsSchema,
  SessionApprovalGrantsParamsSchema,
  SessionApprovalGrantsResultSchema,
} from "./session-approval-grants";
import {
  SessionOperatorEndParamsSchema,
  SessionOperatorEndResultSchema,
  SessionOperatorGetParamsSchema,
  SessionOperatorGetResultSchema,
  SessionOperatorPrepareParamsSchema,
  SessionOperatorPrepareResultSchema,
} from "./session-operator";
import { VOICE_CAPABILITY, VOICE_RPC_SCHEMAS, type VoiceMethod } from "./voice";
import {
  SecretInputListParamsSchema,
  SecretInputListResultSchema,
  SecretInputAnswerParamsSchema,
  SecretInputAnswerResultSchema,
} from "./secrets-input";
import * as modelRoutingDto from "./model-routing";
import * as providerDefaultsDto from "./provider-defaults";
import { desktopStatusMethods } from "./desktop-status-methods";
import {
  DEVICES_RECORDING_WIRE_CAPABILITY,
  DEVICE_LIFECYCLE_RPC_SCHEMAS,
  MOBILE_DEVICE_PREVIEW_RPC_SCHEMAS,
  NATIVE_DEVICES_RPC_SCHEMAS,
  nativeDeviceReadOnly,
  type DeviceLifecycleMethod,
  type MobileDevicePreviewMethod,
  type NativeDeviceMethod,
} from "./native-devices";
import { NATIVE_DELIVERY_RPC_SCHEMAS, type NativeDeliveryMethod } from "./native-delivery";
import {
  NATIVE_DELIVERY_EPOCH_GAP_CAPABILITY,
  NATIVE_DELIVERY_EPOCH_GAP_METHOD,
} from "./native-delivery-epochs";
import { z } from "zod";
import { AssistantRequestSchema, AssistantResponseSchema } from "./assistant";
import { VoiceWindowRequestSchema } from "./voice-window";
import { DesktopControlRequestSchema, DesktopControlResponseSchema } from "./desktop-control";
import { featureMethods } from "./feature-methods";
import { pullRequestsMethods } from "./pull-requests";
import { socialNativeMethods } from "./social-native-methods";
import { DesktopHelperRequestSchema, DesktopHelperResponseSchema } from "./desktop-helper";
import { hostRpcWireMethod } from "./aliases";
import { QUEUE_COMMAND_ADMISSION_TIMEOUT_MS } from "./method-timeouts";
import { ModelsListParamsSchema, ModelsListResultSchema } from "./models";
import { generatorMethods } from "./generator-methods";
import {
  NATIVE_SERVICES_RPC_SCHEMAS,
  nativeServiceReadOnly,
  type NativeServiceMethod,
} from "./native-services";
import {
  NATIVE_SERVICE_UPLOAD_RPC_SCHEMAS,
  type NativeServiceUploadMethod,
} from "./native-service-upload";
import { NATIVE_WORKSPACE_RPC_SCHEMAS, type NativeWorkspaceMethod } from "./native-workspaces";
import { WS_LIMITS } from "./policy";
import * as gitDto from "./git";
import * as notesDto from "./notes";
import * as projectsDto from "./projects";
import * as groupLockDto from "./group-lock";
import * as tasksDto from "./tasks";
import * as epicsDto from "./epics";
import * as workDraftDto from "./work-draft";
import * as devDto from "./dev-servers";
import * as sprintsDto from "./sprints";
import * as automationsDto from "./automations";
import * as stewardsDto from "./stewards";
import { CREWS_RPC_SCHEMAS } from "./crews";
import { HostPersistenceParamsSchema, HostPersistenceStatusSchema } from "./persistence";
import {
  HostTerminalSchema,
  HostTerminalListSchema,
  HostTerminalReadSchema,
  TerminalsListParamsSchema,
  TerminalsCreateParamsSchema,
  TerminalsReadParamsSchema,
  TerminalsWriteParamsSchema,
  TerminalsResizeParamsSchema,
  TerminalsControlParamsSchema,
} from "./terminals";
import {
  FilesReadParamsSchema,
  FilesListParamsSchema,
  FilesIndexParamsSchema,
  FilesSearchParamsSchema,
  FilesSearchContentParamsSchema,
  FilesCreateParamsSchema,
  FilesWriteParamsSchema,
  HostFileListSchema,
  HostContentSearchResultSchema,
} from "./files";
import {
  CommandDispatchParamsSchema,
  CommandReceiptSchema,
  CommandsStatusParamsSchema,
  CommandsStatusResultSchema,
} from "./session-commands";
import { sessionReadMethods } from "./session-reads";
import { mcpAppMethods } from "./mcp-apps";
import {
  SessionsQueueGetParamsSchema,
  SessionsQueueChangeParamsSchema,
  SessionsQueueClaimParamsSchema,
  SessionsQueueFinishParamsSchema,
  SessionsQueueLeaseParamsSchema,
  SessionsQueueReleaseParamsSchema,
  SharedSessionQueueSchema,
} from "./session-queue";
import {
  ConnectionHelloParamsSchema,
  ConnectionHelloResultSchema,
  ConnectionProbeParamsSchema,
  ConnectionProbeResultSchema,
  ControlAcceptedSchema,
  IdentifierSchema,
  JsonObjectSchema,
  JsonValueSchema,
  RequestCancelParamsSchema,
  SubscriptionAckParamsSchema,
  SubscriptionCloseParamsSchema,
  SubscriptionOpenParamsSchema,
  SubscriptionOpenResultSchema,
  type JsonObject,
} from "./schemas";

export type HostRpcMethodDefinition = {
  readonly kind: "query" | "command" | "control" | "subscription";
  readonly scope: "device";
  readonly retry: "safe-query" | "receipt-lookup" | "never";
  readonly cancellation: "query" | "wait-only";
  readonly cost: "read" | "control";
  readonly requiredCapability?: string;
  /** Command variants which use reserved control capacity. This is not a retry rule. */
  readonly controlTypes?: readonly string[];
  readonly responseTimeoutMs: number;
  readonly admissionTimeoutMs: number;
  readonly paramsSchema: z.ZodType;
  readonly resultSchema: z.ZodType;
};
const read = (
  paramsSchema: z.ZodType,
  resultSchema: z.ZodType = JsonValueSchema,
): HostRpcMethodDefinition => ({
  kind: "query",
  scope: "device",
  retry: "safe-query",
  cancellation: "query",
  cost: "read",
  requiredCapability: "transport.ws.read.v2",
  responseTimeoutMs: WS_LIMITS.defaultResponseTimeoutMs,
  admissionTimeoutMs: WS_LIMITS.defaultAdmissionTimeoutMs,
  paramsSchema,
  resultSchema,
});
const control = (
  paramsSchema: z.ZodType,
  resultSchema: z.ZodType,
  kind: "control" | "subscription" = "control",
): HostRpcMethodDefinition => ({
  kind,
  scope: "device",
  retry: "never",
  cancellation: "wait-only",
  cost: "control",
  responseTimeoutMs: WS_LIMITS.defaultResponseTimeoutMs,
  admissionTimeoutMs: WS_LIMITS.defaultAdmissionTimeoutMs,
  paramsSchema,
  resultSchema,
});
/** Healthy slow Host reads (git, files, session sync, queue, project browse) must outlive the 12 s default. */
const SLOW_READ_RESPONSE_TIMEOUT_MS = 30_000;
const queueOperation = (paramsSchema: z.ZodType): HostRpcMethodDefinition => ({
  ...control(paramsSchema, SharedSessionQueueSchema),
  admissionTimeoutMs: QUEUE_COMMAND_ADMISSION_TIMEOUT_MS,
  responseTimeoutMs: SLOW_READ_RESPONSE_TIMEOUT_MS,
  // Polling get also mutates leases. It must not exhaust Stop/receipt capacity.
  cost: "read",
  requiredCapability: "transport.ws.queue.v2",
});
/** Outlasts the phone's 120 s wait for an assistant reply, so the client, not the socket, decides. */
export const ASSISTANT_REQUEST_RESPONSE_TIMEOUT_MS = 150_000;
/** Outlasts synchronous Host commands such as `regenerateTitle` (45 s provider timeout plus startup/commit). */
export const COMMAND_DISPATCH_RESPONSE_TIMEOUT_MS = 90_000;
const GIT_ACTION_RESPONSE_TIMEOUT_MS = 600_000;
const sessionRead = (
  params: z.ZodType,
  result: z.ZodType = JsonValueSchema,
): HostRpcMethodDefinition => ({
  ...read(params, result),
  responseTimeoutMs: SLOW_READ_RESPONSE_TIMEOUT_MS,
  requiredCapability: "transport.ws.sessions.v2",
});
/** A session request that is never replayed; it shares read capacity, not Stop's. */
const sessionCommand = (params: z.ZodType, result: z.ZodType): HostRpcMethodDefinition => ({
  ...control(params, result),
  cost: "read",
  responseTimeoutMs: SLOW_READ_RESPONSE_TIMEOUT_MS,
  requiredCapability: "transport.ws.sessions.v2",
});
const fileRead = (params: z.ZodType, result: z.ZodType): HostRpcMethodDefinition => ({
  ...read(params, result),
  responseTimeoutMs: SLOW_READ_RESPONSE_TIMEOUT_MS,
  requiredCapability: "transport.ws.files.v2",
});
const fileMutation = (params: z.ZodType, result: z.ZodType): HostRpcMethodDefinition => ({
  ...control(params, result),
  cost: "read",
  responseTimeoutMs: SLOW_READ_RESPONSE_TIMEOUT_MS,
  requiredCapability: "transport.ws.files.v2",
});
const terminalOperation = (
  params: z.ZodType,
  result: z.ZodType,
  query = false,
  reserved = false,
): HostRpcMethodDefinition => ({
  ...(query ? read(params, result) : control(params, result)),
  cost: reserved ? "control" : "read",
  requiredCapability: "transport.ws.terminals.v2",
});
const gitOperation = (
  params: z.ZodType,
  result: z.ZodType,
  mutation = false,
): HostRpcMethodDefinition => ({
  ...(mutation ? control(params, result) : read(params, result)),
  cost: "read",
  requiredCapability: "transport.ws.git.v2",
  responseTimeoutMs: mutation ? 120_000 : SLOW_READ_RESPONSE_TIMEOUT_MS,
});
const notesOperation = (
  params: z.ZodType,
  result: z.ZodType,
  mutation = false,
): HostRpcMethodDefinition => ({
  ...(mutation ? control(params, result) : read(params, result)),
  cost: "read",
  requiredCapability: "transport.ws.notes.v2",
});
const projectOperation = (
  params: z.ZodType,
  result: z.ZodType,
  mutation = false,
): HostRpcMethodDefinition => ({
  ...(mutation ? control(params, result) : read(params, result)),
  cost: "read",
  responseTimeoutMs: SLOW_READ_RESPONSE_TIMEOUT_MS,
  requiredCapability: "transport.ws.read.v2",
});
const taskOperation = (
  params: z.ZodType,
  result: z.ZodType,
  query = false,
): HostRpcMethodDefinition => ({
  ...(query ? read(params, result) : control(params, result)),
  cost: "read",
  requiredCapability: "transport.ws.tasks.v2",
});
const epicOperation = (params: z.ZodType, result: z.ZodType): HostRpcMethodDefinition => ({
  ...control(params, result),
  cost: "read",
  requiredCapability: "transport.ws.epics.v2",
});
const devServerOperation = (
  params: z.ZodType,
  result: z.ZodType,
  query = false,
): HostRpcMethodDefinition => ({
  ...(query ? read(params, result) : control(params, result)),
  cost: "read",
  requiredCapability: "transport.ws.devServers.v2",
});

const workflowOperation = (
  requiredCapability: string,
  params: z.ZodType,
  result: z.ZodType,
  query = false,
): HostRpcMethodDefinition => ({
  ...(query ? read(params, result) : control(params, result)),
  cost: "read",
  requiredCapability,
});
/** A schema inventory, not an advertisement of routed or authorized capability. */
const crewOperation = (method: keyof typeof CREWS_RPC_SCHEMAS): HostRpcMethodDefinition => ({
  ...workflowOperation(
    "transport.ws.crews.v2",
    CREWS_RPC_SCHEMAS[method].params,
    CREWS_RPC_SCHEMAS[method].result,
    /^crews\.(schema|inspect|get|active\.list|pools\.list)$/.test(method),
  ),
  cost: method === "crews.stop" ? "control" : "read",
});

const nativeWorkspaceOperation = (method: NativeWorkspaceMethod): HostRpcMethodDefinition => {
  const schema = NATIVE_WORKSPACE_RPC_SCHEMAS[method];
  const readOnly =
    method === "native.rewind.lookup" ||
    method === "workspaces.cleanup.plan" ||
    method === "workspaces.cleanup.status";
  return {
    ...(readOnly ? read(schema.params, schema.result) : control(schema.params, schema.result)),
    // Buffer reporting and Git capture must not exhaust Stop/receipt capacity.
    cost: "read",
    requiredCapability: method.startsWith("workspaces.")
      ? "transport.ws.workspaces.cleanup.v1"
      : "native.workspaces.v1",
    responseTimeoutMs: 30_000,
  };
};

const nativeServiceOperation = (method: NativeServiceMethod): HostRpcMethodDefinition => ({
  ...(nativeServiceReadOnly(method)
    ? read(NATIVE_SERVICES_RPC_SCHEMAS[method].params, NATIVE_SERVICES_RPC_SCHEMAS[method].result)
    : control(
        NATIVE_SERVICES_RPC_SCHEMAS[method].params,
        NATIVE_SERVICES_RPC_SCHEMAS[method].result,
      )),
  cost: "read",
  requiredCapability: "native.services.v1",
  responseTimeoutMs: 30_000,
});
const nativeServiceUploadOperation = (
  method: NativeServiceUploadMethod,
): HostRpcMethodDefinition => ({
  ...(method === "native.services.upload.status"
    ? read(
        NATIVE_SERVICE_UPLOAD_RPC_SCHEMAS[method].params,
        NATIVE_SERVICE_UPLOAD_RPC_SCHEMAS[method].result,
      )
    : control(
        NATIVE_SERVICE_UPLOAD_RPC_SCHEMAS[method].params,
        NATIVE_SERVICE_UPLOAD_RPC_SCHEMAS[method].result,
      )),
  cost: "read",
  requiredCapability: "native.services.v1",
  responseTimeoutMs: 30_000,
});

const nativeDeviceOperation = (method: NativeDeviceMethod): HostRpcMethodDefinition => ({
  ...(nativeDeviceReadOnly(method) ? read : control)(
    NATIVE_DEVICES_RPC_SCHEMAS[method].params,
    NATIVE_DEVICES_RPC_SCHEMAS[method].result,
  ),
  cost: "read",
  requiredCapability: method.startsWith("devices.recording.")
    ? DEVICES_RECORDING_WIRE_CAPABILITY
    : "transport.ws.devices.v1",
  responseTimeoutMs:
    method === "devices.boot"
      ? 240_000
      : method === "devices.start"
        ? 60_000
        : method === "devices.action" || method === "devices.capture"
          ? 180_000
          : method === "devices.recording.stop"
            ? 150_000
            : method === "devices.recording.start"
              ? 120_000
              : 30_000,
});
const deviceLifecycleOperation = (method: DeviceLifecycleMethod): HostRpcMethodDefinition => ({
  ...control(
    DEVICE_LIFECYCLE_RPC_SCHEMAS[method].params,
    DEVICE_LIFECYCLE_RPC_SCHEMAS[method].result,
  ),
  cost: "read",
  requiredCapability: "transport.ws.devices.v1",
  responseTimeoutMs: method === "devices.setup" ? 1_230_000 : 30_000,
});
const mobileDevicePreviewOperation = (
  method: MobileDevicePreviewMethod,
): HostRpcMethodDefinition => ({
  ...(method === "devices.preview.mobile.start"
    ? control(
        MOBILE_DEVICE_PREVIEW_RPC_SCHEMAS[method].params,
        MOBILE_DEVICE_PREVIEW_RPC_SCHEMAS[method].result,
      )
    : read(
        MOBILE_DEVICE_PREVIEW_RPC_SCHEMAS[method].params,
        MOBILE_DEVICE_PREVIEW_RPC_SCHEMAS[method].result,
      )),
  cost: "read",
  requiredCapability: "transport.ws.devices.preview.mobile.v1",
  responseTimeoutMs: 30_000,
});
const nativeDeliveryOperation = (method: NativeDeliveryMethod): HostRpcMethodDefinition => ({
  ...(method.endsWith(".status") || method.endsWith(".result.read")
    ? read(NATIVE_DELIVERY_RPC_SCHEMAS[method].params, NATIVE_DELIVERY_RPC_SCHEMAS[method].result)
    : control(
        NATIVE_DELIVERY_RPC_SCHEMAS[method].params,
        NATIVE_DELIVERY_RPC_SCHEMAS[method].result,
      )),
  cost: "read",
  requiredCapability:
    method === NATIVE_DELIVERY_EPOCH_GAP_METHOD
      ? NATIVE_DELIVERY_EPOCH_GAP_CAPABILITY
      : method.startsWith("native.delivery.epochs.")
        ? "native.delivery.epochs.v2"
        : method.endsWith(".ack")
          ? "native.services.delivery.ack.v1"
          : "native.services.delivery.v1",
  responseTimeoutMs: 30_000,
});
/** A voice call owns its own socket; recognizer start and transcription may load a model first. */
const voiceOperation = (method: VoiceMethod): HostRpcMethodDefinition => ({
  ...control(VOICE_RPC_SCHEMAS[method].params, VOICE_RPC_SCHEMAS[method].result),
  cost: "read",
  requiredCapability: VOICE_CAPABILITY,
  responseTimeoutMs:
    method === "voice.local.start" ? 90_000 : method.endsWith(".transcribe") ? 60_000 : 30_000,
});
const connectionOperation = (
  params: z.ZodType,
  result: z.ZodType,
  requiredCapability: string,
): HostRpcMethodDefinition => ({
  ...control(params, result),
  requiredCapability,
  responseTimeoutMs: 60_000,
});
// Portable wire shapes. Service boundaries apply the full provider, URL, time zone,
// email and UUID checks, which cannot be expressed by the shared wire subset.
const research = WEB_RESEARCH_RPC_SCHEMAS["webResearch.status"];
const fingerprint = z.string().min(64).max(64);
const [listMarks, setMark] = SmartHomeEverydayRequestSchema.options;
const [listed, marked] = SmartHomeEverydayResultSchema.options;
const markedEntity = SmartHomeEverydayEntitySchema.extend({ fingerprint });
const everydayParams = z.union([
  listMarks,
  setMark.extend({ fingerprint: fingerprint.optional() }),
]);
const everydayResult = z.union([
  listed.extend({ entities: z.array(markedEntity).max(1000) }),
  marked.extend({ entity: markedEntity.optional() }),
]);
const homeAddress = z.string().min(1).max(2048);
const wireId = z.string().min(36).max(36);
const zone = z.string().min(1).max(80);
const mailHost = z.string().max(253);
const wireAccount = z.strictObject({
  ...personalAccountInputSchema.shape,
  address: z.string().max(254),
  timeZone: zone,
  appPassword: z.string().min(1).max(4096).optional(),
  mail: personalMailSchema
    .extend({
      imapHost: mailHost,
      smtpHost: mailHost,
      archive: z.string().min(1).max(128).optional(),
    })
    .optional(),
  calendar: z
    .union([
      z.strictObject({ kind: z.literal("ics"), url: z.string().max(4096) }),
      z.strictObject({ kind: z.literal("caldav") }),
    ])
    .optional(),
});
const [start, poll, cancel, list, add, test, remove] = personalAccountsRequestSchema.options;
const personalParams = z.union([
  start.extend({ timeZone: zone }),
  poll.extend({ id: wireId }),
  cancel.extend({ id: wireId }),
  list,
  add.extend({ account: wireAccount }),
  test.extend({ id: wireId }),
  remove.extend({ id: wireId }),
]);
const [started, snapshot] = personalAccountsResponseSchema.options;
const personalResult = z.union([
  started.extend({ oauth: started.shape.oauth.extend({ id: wireId, url: z.string() }) }),
  snapshot.extend({
    accounts: z.array(personalAccountSchema.extend({ id: wireId, address: z.string() })),
    oauth: personalOAuthStatusSchema.extend({ id: wireId }).optional(),
  }),
]);
export const HOST_RPC_METHODS = Object.freeze({
  "personal.accounts": connectionOperation(personalParams, personalResult, "personal.accounts.v1"),
  "smartHome.status": connectionOperation(
    z.strictObject({}),
    SmartHomeConnectionStatusSchema,
    "smartHome.v1",
  ),
  "smartHome.everyday": connectionOperation(everydayParams, everydayResult, "smartHome.v1"),
  "smartHome.save": connectionOperation(
    SmartHomeSaveRequestSchema.extend({ baseUrl: homeAddress, token: homeAddress.optional() }),
    SmartHomeConnectionStatusSchema,
    "smartHome.v1",
  ),
  "smartHome.test": connectionOperation(
    SmartHomeTestRequestSchema.extend({
      baseUrl: homeAddress.optional(),
      token: homeAddress.optional(),
    }),
    SmartHomeTestResultSchema,
    "smartHome.v1",
  ),
  "smartHome.remove": connectionOperation(
    z.strictObject({}),
    SmartHomeRemoveResultSchema,
    "smartHome.v1",
  ),
  "webResearch.status": connectionOperation(
    research.params,
    research.result.extend({
      order: z
        .array(z.enum(["openai", "xai"]))
        .min(2)
        .max(2),
    }),
    "webResearch.v1",
  ),
  "voice.local.start": voiceOperation("voice.local.start"),
  "voice.local.transcribe": voiceOperation("voice.local.transcribe"),
  "voice.cloud.transcribe": voiceOperation("voice.cloud.transcribe"),
  "voice.local.speak": voiceOperation("voice.local.speak"),
  "voice.local.speechNext": voiceOperation("voice.local.speechNext"),
  "voice.local.keepAlive": voiceOperation("voice.local.keepAlive"),
  "voice.local.release": voiceOperation("voice.local.release"),
  "voice.realtime.start": voiceOperation("voice.realtime.start"),
  "voice.realtime.audio": voiceOperation("voice.realtime.audio"),
  "voice.realtime.next": voiceOperation("voice.realtime.next"),
  "voice.realtime.interrupt": voiceOperation("voice.realtime.interrupt"),
  "voice.realtime.text": voiceOperation("voice.realtime.text"),
  "voice.realtime.end": voiceOperation("voice.realtime.end"),
  "voice.call.settings.get": voiceOperation("voice.call.settings.get"),
  "voice.call.settings.set": voiceOperation("voice.call.settings.set"),
  "assistant.request": {
    ...workflowOperation(
      "assistant.v1",
      z.union([AssistantRequestSchema, VoiceWindowRequestSchema]),
      AssistantResponseSchema,
    ),
    // A Room send waits for the assistant's reply, which routinely takes longer than the 12 s
    // default: the socket cut every longer reply and the phone's voice call read it as "connection
    // interrupted". Owner HTTP adds no deadline here; this outlasts the phone's own 120 s wait.
    responseTimeoutMs: ASSISTANT_REQUEST_RESPONSE_TIMEOUT_MS,
  },
  "desktop.request": workflowOperation(
    "desktop.control.v1",
    DesktopControlRequestSchema,
    DesktopControlResponseSchema,
  ),
  "desktop.helper.request": workflowOperation(
    "desktop.control.v1",
    DesktopHelperRequestSchema,
    DesktopHelperResponseSchema,
  ),
  ...featureMethods(workflowOperation),
  ...pullRequestsMethods(workflowOperation),
  "native.delivery.epochs.open": nativeDeliveryOperation("native.delivery.epochs.open"),
  "native.delivery.epochs.status": nativeDeliveryOperation("native.delivery.epochs.status"),
  "native.delivery.epochs.compact": nativeDeliveryOperation("native.delivery.epochs.compact"),
  "native.delivery.epochs.close": nativeDeliveryOperation("native.delivery.epochs.close"),
  [NATIVE_DELIVERY_EPOCH_GAP_METHOD]: nativeDeliveryOperation(NATIVE_DELIVERY_EPOCH_GAP_METHOD),
  "native.services.delivery.ack": nativeDeliveryOperation("native.services.delivery.ack"),
  "native.services.delivery.apply": nativeDeliveryOperation("native.services.delivery.apply"),
  "native.services.delivery.status": nativeDeliveryOperation("native.services.delivery.status"),
  "native.services.delivery.result.read": nativeDeliveryOperation(
    "native.services.delivery.result.read",
  ),
  "devices.setup": deviceLifecycleOperation("devices.setup"),
  "devices.stop": deviceLifecycleOperation("devices.stop"),
  "devices.preview.mobile.start": mobileDevicePreviewOperation("devices.preview.mobile.start"),
  "devices.preview.mobile.status": mobileDevicePreviewOperation("devices.preview.mobile.status"),
  "devices.preview.impact": mobileDevicePreviewOperation("devices.preview.impact"),

  "devices.status": nativeDeviceOperation("devices.status"),
  "devices.preflight": nativeDeviceOperation("devices.preflight"),
  "devices.preview": nativeDeviceOperation("devices.preview"),
  "devices.preview.status": nativeDeviceOperation("devices.preview.status"),
  "devices.list": nativeDeviceOperation("devices.list"),
  "devices.start": nativeDeviceOperation("devices.start"),
  "devices.boot": nativeDeviceOperation("devices.boot"),
  "devices.capture": nativeDeviceOperation("devices.capture"),
  "devices.stream": nativeDeviceOperation("devices.stream"),
  "devices.touch": {
    ...nativeDeviceOperation("devices.touch"),
    requiredCapability: "devices.touch.v1",
    responseTimeoutMs: 30_000,
  },
  "devices.control.status": nativeDeviceOperation("devices.control.status"),
  "devices.control.claim": nativeDeviceOperation("devices.control.claim"),
  "devices.control.release": nativeDeviceOperation("devices.control.release"),
  "devices.control.renew": nativeDeviceOperation("devices.control.renew"),
  "devices.inspect": nativeDeviceOperation("devices.inspect"),
  "devices.action": nativeDeviceOperation("devices.action"),
  "devices.recording.start": nativeDeviceOperation("devices.recording.start"),
  "devices.recording.stop": nativeDeviceOperation("devices.recording.stop"),
  "devices.recording.status": nativeDeviceOperation("devices.recording.status"),

  "native.services.upload.begin": nativeServiceUploadOperation("native.services.upload.begin"),
  "native.services.upload.append": nativeServiceUploadOperation("native.services.upload.append"),
  "native.services.upload.commit": nativeServiceUploadOperation("native.services.upload.commit"),
  "native.services.upload.status": nativeServiceUploadOperation("native.services.upload.status"),
  "native.services.upload.cancel": nativeServiceUploadOperation("native.services.upload.cancel"),
  ...nativeRuntimeLogMethods(nativeServiceOperation),
  "native.services.conversation.bridge.describe": nativeServiceOperation(
    "native.services.conversation.bridge.describe",
  ),
  "native.services.conversation.access.issue": nativeServiceOperation(
    "native.services.conversation.access.issue",
  ),
  "native.services.conversation.desktop.take": nativeServiceOperation(
    "native.services.conversation.desktop.take",
  ),
  "native.services.desktop.stop": nativeServiceOperation("native.services.desktop.stop"),
  "native.services.assistant.presence.get": nativeServiceOperation(
    "native.services.assistant.presence.get",
  ),
  "native.services.assistant.delegation.publicKey": nativeServiceOperation(
    "native.services.assistant.delegation.publicKey",
  ),
  "native.services.assistant.delegation.origin": nativeServiceOperation(
    "native.services.assistant.delegation.origin",
  ),
  "native.services.assistant.delegation.nativeChallenge": nativeServiceOperation(
    "native.services.assistant.delegation.nativeChallenge",
  ),
  "native.services.assistant.delegation.attest": nativeServiceOperation(
    "native.services.assistant.delegation.attest",
  ),
  "native.services.assistant.delegation.issue": nativeServiceOperation(
    "native.services.assistant.delegation.issue",
  ),
  "native.services.assistant.delegation.issue.status": nativeServiceOperation(
    "native.services.assistant.delegation.issue.status",
  ),
  "native.services.assistant.delegation.challenge": nativeServiceOperation(
    "native.services.assistant.delegation.challenge",
  ),
  "native.services.assistant.delegation.call": nativeServiceOperation(
    "native.services.assistant.delegation.call",
  ),
  "native.services.assistant.delegation.revoke": nativeServiceOperation(
    "native.services.assistant.delegation.revoke",
  ),
  "native.services.assistant.visibility.epoch": nativeServiceOperation(
    "native.services.assistant.visibility.epoch",
  ),
  "native.services.assistant.notification.authorize": nativeServiceOperation(
    "native.services.assistant.notification.authorize",
  ),
  "native.services.assistant.workspace.authorize": nativeServiceOperation(
    "native.services.assistant.workspace.authorize",
  ),
  "native.services.assistant.background.execute": nativeServiceOperation(
    "native.services.assistant.background.execute",
  ),
  "native.services.assistant.browser.panel": nativeServiceOperation(
    "native.services.assistant.browser.panel",
  ),
  "native.services.assistant.observations.ingest": nativeServiceOperation(
    "native.services.assistant.observations.ingest",
  ),
  "native.services.assistant.visibility.revoke": nativeServiceOperation(
    "native.services.assistant.visibility.revoke",
  ),
  "native.services.assistant.visibility.reopen": nativeServiceOperation(
    "native.services.assistant.visibility.reopen",
  ),
  "native.services.assistant.presence.set": nativeServiceOperation(
    "native.services.assistant.presence.set",
  ),
  ...desktopStatusMethods(nativeServiceOperation),
  "native.services.conversation.desktop.finish": nativeServiceOperation(
    "native.services.conversation.desktop.finish",
  ),
  "native.services.conversation.desktop.authorize": nativeServiceOperation(
    "native.services.conversation.desktop.authorize",
  ),
  ...socialNativeMethods(nativeServiceOperation),
  "native.services.workspace.format": nativeServiceOperation("native.services.workspace.format"),
  ...generatorMethods(control, read),
  "models.list": {
    ...read(ModelsListParamsSchema, ModelsListResultSchema),
    requiredCapability: "transport.ws.models.v1",
    responseTimeoutMs: 60_000,
  },
  "native.turn.begin": nativeWorkspaceOperation("native.turn.begin"),
  "native.turn.end": nativeWorkspaceOperation("native.turn.end"),
  "native.activity.start": nativeWorkspaceOperation("native.activity.start"),
  "native.activity.end": nativeWorkspaceOperation("native.activity.end"),
  "native.buffers.update": nativeWorkspaceOperation("native.buffers.update"),
  "native.buffers.heartbeat": nativeWorkspaceOperation("native.buffers.heartbeat"),
  "native.buffers.retire": nativeWorkspaceOperation("native.buffers.retire"),
  "native.buffers.reconcile": nativeWorkspaceOperation("native.buffers.reconcile"),
  "native.rewind.plan": nativeWorkspaceOperation("native.rewind.plan"),
  "native.rewind.prepare": nativeWorkspaceOperation("native.rewind.prepare"),
  "native.rewind.apply": nativeWorkspaceOperation("native.rewind.apply"),
  "native.rewind.status": nativeWorkspaceOperation("native.rewind.status"),
  "native.rewind.lookup": nativeWorkspaceOperation("native.rewind.lookup"),
  "native.rewind.cancelPreparation": nativeWorkspaceOperation("native.rewind.cancelPreparation"),
  "native.rewind.ack": nativeWorkspaceOperation("native.rewind.ack"),
  "workspaces.cleanup.plan": nativeWorkspaceOperation("workspaces.cleanup.plan"),
  "workspaces.cleanup.apply": nativeWorkspaceOperation("workspaces.cleanup.apply"),
  "workspaces.cleanup.status": nativeWorkspaceOperation("workspaces.cleanup.status"),
  "crews.active.list": crewOperation("crews.active.list"),
  "crews.member.ask": crewOperation("crews.member.ask"),
  "crews.list": crewOperation("crews.list"),
  "crews.schema": crewOperation("crews.schema"),
  "crews.inspect": crewOperation("crews.inspect"),
  "crews.save": crewOperation("crews.save"),
  "crews.delete": crewOperation("crews.delete"),
  "crews.deleteRun": crewOperation("crews.deleteRun"),
  "crews.agent.save": crewOperation("crews.agent.save"),
  "crews.agent.delete": crewOperation("crews.agent.delete"),
  "crews.agent.group.update": crewOperation("crews.agent.group.update"),
  "modelRouting.get": {
    ...read(
      modelRoutingDto.ModelRoutingGetParamsSchema,
      modelRoutingDto.ModelRoutingGetResultSchema,
    ),
    requiredCapability: modelRoutingDto.HOST_MODEL_ROUTING,
  },
  "modelRouting.save": {
    ...control(
      modelRoutingDto.ModelRoutingSaveParamsSchema,
      modelRoutingDto.ModelRoutingSaveResultSchema,
    ),
    requiredCapability: modelRoutingDto.HOST_MODEL_ROUTING,
  },
  "providerDefaults.get": {
    ...read(
      providerDefaultsDto.ProviderDefaultsGetParamsSchema,
      providerDefaultsDto.ProviderDefaultsGetResultSchema,
    ),
    requiredCapability: providerDefaultsDto.HOST_PROVIDER_DEFAULTS,
  },
  "providerDefaults.save": {
    ...control(
      providerDefaultsDto.ProviderDefaultsSaveParamsSchema,
      providerDefaultsDto.ProviderDefaultsSaveResultSchema,
    ),
    requiredCapability: providerDefaultsDto.HOST_PROVIDER_DEFAULTS,
  },
  "modelRouting.status": {
    ...read(
      modelRoutingDto.ModelRoutingStatusParamsSchema,
      modelRoutingDto.ModelRoutingStatusResultSchema,
    ),
    requiredCapability: modelRoutingDto.HOST_MODEL_ROUTING,
  },
  "modelRouting.resolve": {
    ...read(
      modelRoutingDto.ModelRoutingResolveParamsSchema,
      modelRoutingDto.ModelRoutingResolveResultSchema,
    ),
    requiredCapability: modelRoutingDto.HOST_MODEL_ROUTING,
  },
  "modelRouting.catalogFacts": {
    ...read(
      modelRoutingDto.ModelRoutingCatalogFactsParamsSchema,
      modelRoutingDto.ModelRoutingCatalogFactsResultSchema,
    ),
    requiredCapability: modelRoutingDto.HOST_MODEL_ROUTING,
  },
  "crews.start": crewOperation("crews.start"),
  "crews.get": crewOperation("crews.get"),
  "crews.assign": crewOperation("crews.assign"),
  "crews.request": crewOperation("crews.request"),
  "crews.resolve": crewOperation("crews.resolve"),
  "crews.respond": crewOperation("crews.respond"),
  "crews.answer": crewOperation("crews.answer"),
  "crews.pause": crewOperation("crews.pause"),
  "crews.stop": crewOperation("crews.stop"),
  "crews.resume": crewOperation("crews.resume"),
  "crews.accept": crewOperation("crews.accept"),
  "crews.finish": crewOperation("crews.finish"),
  "connection.hello": control(ConnectionHelloParamsSchema, ConnectionHelloResultSchema),
  "connection.probe": control(ConnectionProbeParamsSchema, ConnectionProbeResultSchema),
  "subscriptions.open": {
    ...control(SubscriptionOpenParamsSchema, SubscriptionOpenResultSchema, "subscription"),
    requiredCapability: "transport.ws.streams.v2",
  },
  "subscriptions.ack": {
    ...control(SubscriptionAckParamsSchema, ControlAcceptedSchema, "subscription"),
    requiredCapability: "transport.ws.streams.v2",
  },
  "subscriptions.close": {
    ...control(SubscriptionCloseParamsSchema, ControlAcceptedSchema, "subscription"),
    requiredCapability: "transport.ws.streams.v2",
  },
  "requests.cancel": control(RequestCancelParamsSchema, ControlAcceptedSchema),
  "environment.describe": read(
    z.strictObject({ supportedProviders: z.array(IdentifierSchema).max(32).optional() }),
  ),
  "workItems.search": {
    ...projectOperation(workItemSearchParams, workItemResult),
    requiredCapability: GITHUB_WORK_ITEMS,
  },
  "workItems.get": {
    ...projectOperation(workItemGetParams, workItemResult),
    requiredCapability: GITHUB_WORK_ITEMS,
  },
  "projects.list": projectOperation(
    projectsDto.ProjectsEmptyParamsSchema,
    z.array(projectsDto.HostProjectSchema),
  ),
  "projects.directory": projectOperation(
    projectsDto.ProjectsEmptyParamsSchema,
    projectsDto.ProjectDirectorySchema,
  ),
  "projects.sessionLayout.read": {
    ...projectOperation(projectsDto.SessionLayoutReadSchema, projectsDto.SessionLayoutResultSchema),
    requiredCapability: projectsDto.SESSION_LAYOUT_CAPABILITY,
  },
  "projects.sessionLayout.apply": {
    ...projectOperation(
      projectsDto.SessionLayoutApplySchema,
      projectsDto.SessionLayoutResultSchema,
      true,
    ),
    requiredCapability: projectsDto.SESSION_LAYOUT_CAPABILITY,
  },
  "projects.icons": {
    ...projectOperation(
      projectsDto.ProjectsEmptyParamsSchema,
      projectsDto.ProjectIconsResultSchema,
    ),
    requiredCapability: projectsDto.PROJECTS_ICONS_CAPABILITY,
  },
  "projects.browse": projectOperation(
    projectsDto.ProjectsBrowseParamsSchema,
    projectsDto.HostDirectorySchema,
  ),
  "projects.createDirectory": projectOperation(
    projectsDto.ProjectsCreateDirectoryParamsSchema,
    projectsDto.HostDirectorySchema,
    true,
  ),
  "projects.open": projectOperation(
    projectsDto.ProjectsOpenParamsSchema,
    projectsDto.HostProjectSchema,
    true,
  ),
  "projects.clone": {
    ...projectOperation(
      projectsDto.ProjectsCloneParamsSchema,
      projectsDto.ProjectsCloneResultSchema,
      true,
    ),
    responseTimeoutMs: 630_000,
  },
  "projects.clone.progress": projectOperation(
    projectsDto.ProjectsCloneProgressParamsSchema,
    projectsDto.ProjectsCloneProgressResultSchema,
  ),
  "projects.clone.start": {
    ...projectOperation(
      projectsDto.ProjectsCloneStartParamsSchema,
      projectsDto.ProjectsCloneStartResultSchema,
      true,
    ),
    requiredCapability: projectsDto.PROJECTS_CLONE_JOBS_CAPABILITY,
  },
  "projects.clone.status": {
    ...projectOperation(
      projectsDto.ProjectsCloneProgressParamsSchema,
      projectsDto.ProjectsCloneStatusResultSchema,
    ),
    requiredCapability: projectsDto.PROJECTS_CLONE_JOBS_CAPABILITY,
  },
  "projects.clone.cancel": {
    ...projectOperation(
      projectsDto.ProjectsCloneProgressParamsSchema,
      projectsDto.ProjectsCloneCancelResultSchema,
      true,
    ),
    requiredCapability: projectsDto.PROJECTS_CLONE_JOBS_CAPABILITY,
  },
  "environment.persistence.status": {
    ...read(HostPersistenceParamsSchema, HostPersistenceStatusSchema),
    cost: "control",
    requiredCapability: "transport.ws.health.v2",
  } satisfies HostRpcMethodDefinition,
  "environment.persistence.recover": {
    ...control(HostPersistenceParamsSchema, HostPersistenceStatusSchema),
    cost: "read",
    requiredCapability: "transport.ws.health.v2",
  } satisfies HostRpcMethodDefinition,
  "files.read": fileRead(FilesReadParamsSchema, z.string()),
  "files.list": fileRead(FilesListParamsSchema, HostFileListSchema),
  "files.index": fileRead(FilesIndexParamsSchema, z.array(z.string())),
  "files.search": fileRead(FilesSearchParamsSchema, HostFileListSchema),
  "files.searchContent": fileRead(FilesSearchContentParamsSchema, HostContentSearchResultSchema),
  "files.create": fileMutation(FilesCreateParamsSchema, z.string()),
  "files.write": fileMutation(FilesWriteParamsSchema, z.null()),
  "sprints.list": workflowOperation(
    "transport.ws.sprints.v2",
    sprintsDto.SprintsEmptyParamsSchema,
    sprintsDto.SprintBoardSchema,
    true,
  ),
  "sprints.get": workflowOperation(
    "transport.ws.sprints.v2",
    sprintsDto.SprintsIdParamsSchema,
    sprintsDto.SprintsGetResultSchema,
    true,
  ),
  "sprints.report": workflowOperation(
    "transport.ws.sprints.v2",
    sprintsDto.SprintsIdParamsSchema,
    sprintsDto.SprintReportSchema,
    true,
  ),
  "sprints.create": workflowOperation(
    "transport.ws.sprints.v2",
    sprintsDto.SprintsCreateParamsSchema,
    sprintsDto.HostSprintSchema,
  ),
  "sprints.update": workflowOperation(
    "transport.ws.sprints.v2",
    sprintsDto.SprintsUpdateParamsSchema,
    sprintsDto.HostSprintSchema,
  ),
  "sprints.start": workflowOperation(
    "transport.ws.sprints.v2",
    sprintsDto.SprintsCommandParamsSchema,
    sprintsDto.HostSprintSchema,
  ),
  "sprints.complete": workflowOperation(
    "transport.ws.sprints.v2",
    sprintsDto.SprintsCompleteParamsSchema,
    sprintsDto.HostSprintSchema,
  ),
  "sprints.archive": workflowOperation(
    "transport.ws.sprints.v2",
    sprintsDto.SprintsCommandParamsSchema,
    sprintsDto.HostSprintSchema,
  ),
  "sprints.plan": workflowOperation(
    "transport.ws.sprints.v2",
    sprintsDto.SprintsPlanParamsSchema,
    sprintsDto.SprintPlanItemSchema,
  ),
  "sprints.ingest": workflowOperation(
    "transport.ws.sprints.v2",
    sprintsDto.SprintsIngestParamsSchema,
    sprintsDto.SprintSourceStateSchema,
  ),
  "sprints.epicContext": workflowOperation(
    "transport.ws.sprints.v2",
    sprintsDto.SprintsEpicContextParamsSchema,
    sprintsDto.SprintEpicContextSchema,
  ),
  "automations.list": workflowOperation(
    "transport.ws.automations.v2",
    automationsDto.AutomationsEmptyParamsSchema,
    z.array(automationsDto.HostAutomationSchema),
    true,
  ),
  "automations.preview": workflowOperation(
    "transport.ws.automations.v2",
    automationsDto.AutomationsPreviewParamsSchema,
    automationsDto.AutomationsPreviewResultSchema,
    true,
  ),
  "automations.propose": workflowOperation(
    "transport.ws.automations.v2",
    automationsDto.AutomationsProposeParamsSchema,
    automationsDto.AutomationsProposeResultSchema,
    true,
  ),
  "automations.save": workflowOperation(
    "transport.ws.automations.v2",
    automationsDto.AutomationsSaveParamsSchema,
    automationsDto.HostAutomationSchema,
  ),
  "automations.delete": workflowOperation(
    "transport.ws.automations.v2",
    automationsDto.AutomationsIdParamsSchema,
    automationsDto.AutomationsDeleteResultSchema,
  ),
  "automations.runs": workflowOperation(
    "transport.ws.automations.v2",
    automationsDto.AutomationsIdParamsSchema,
    z.array(automationsDto.HostAutomationRunSchema),
    true,
  ),
  "automations.stopRun": workflowOperation(
    workDraftDto.SESSION_WORK_CAPABILITY,
    automationsDto.AutomationsStopRunParamsSchema,
    automationsDto.HostAutomationRunSchema,
  ),
  "automations.runNow": workflowOperation(
    "transport.ws.automations.v2",
    automationsDto.AutomationsIdParamsSchema,
    automationsDto.HostAutomationRunSchema,
  ),
  "automations.decide": workflowOperation(
    "transport.ws.automations.v2",
    automationsDto.AutomationsDecideParamsSchema,
    automationsDto.HostAutomationRunSchema,
  ),
  "devServers.list": devServerOperation(
    devDto.DevServersListParamsSchema,
    devDto.DevServersListResultSchema,
    true,
  ),
  "devServers.details": devServerOperation(
    devDto.DevServersTargetParamsSchema,
    devDto.DevServersDetailsResultSchema,
    true,
  ),
  "devServers.start": devServerOperation(
    devDto.DevServersStartParamsSchema,
    devDto.DevServersStartRpcResultSchema,
  ),
  "devServers.stop": devServerOperation(
    devDto.DevServersTargetParamsSchema,
    devDto.DevServersStopResultSchema,
  ),
  "devServers.kill": devServerOperation(
    devDto.DevServersTargetParamsSchema,
    devDto.DevServersStopResultSchema,
  ),
  "devServers.restart": devServerOperation(
    devDto.DevServersRestartParamsSchema,
    devDto.DevServersStartResultSchema,
  ),
  "devServers.logs": devServerOperation(
    devDto.DevServersTargetParamsSchema,
    devDto.DevServersLogsResultSchema,
    true,
  ),
  "devServers.openExternal": devServerOperation(
    devDto.DevServersOpenExternalParamsSchema,
    devDto.DevServersOpenExternalResultSchema,
  ),
  "devServers.linkTarget": workflowOperation(
    "dev.servers.tunnel.v2",
    devDto.LinkTargetParamsSchema,
    devDto.LinkTargetSchema,
    true,
  ),
  "devServers.tunnelAccess": workflowOperation(
    "dev.servers.tunnel.v2",
    z.strictObject({}),
    devDto.TunnelAccessSchema,
    true,
  ),
  "devServers.setTunnelAccess": workflowOperation(
    "dev.servers.tunnel.v2",
    devDto.TunnelAccessSchema,
    devDto.TunnelAccessSchema,
  ),
  // Keep the Epics RPC family's wait-only transport policy for snapshot reads.
  "epics.list": epicOperation(epicsDto.EpicsEmptyParamsSchema, epicsDto.EpicsListResultSchema),
  "epics.create": epicOperation(epicsDto.EpicsCreateParamsSchema, epicsDto.HostEpicSchema),
  "epics.finalReview.recheck": epicOperation(
    epicsDto.EpicsRecheckParamsSchema,
    epicsDto.HostEpicSchema,
  ),
  "epics.approve": epicOperation(epicsDto.EpicsApproveParamsSchema, epicsDto.HostEpicSchema),
  "epics.update": epicOperation(epicsDto.EpicsUpdateParamsSchema, epicsDto.HostEpicSchema),
  "epics.replan": epicOperation(epicsDto.EpicsReplanParamsSchema, epicsDto.HostEpicSchema),
  "epics.cancel": epicOperation(epicsDto.EpicsIdParamsSchema, epicsDto.HostEpicSchema),
  "epics.delete": epicOperation(epicsDto.EpicsDeleteParamsSchema, epicsDto.EpicsDeleteResultSchema),
  "work.forSession": workflowOperation(
    workDraftDto.SESSION_WORK_CAPABILITY,
    workDraftDto.SessionWorkParamsSchema,
    workDraftDto.SessionWorkResultSchema,
    true,
  ),
  // One creation call for tasks, epics and repeats; the Host routes it to their owners.
  "work.compose": workflowOperation(
    workDraftDto.WORK_COMPOSE_CAPABILITY,
    workDraftDto.WorkComposeParamsSchema,
    workDraftDto.WorkComposeResultSchema,
  ),
  "stewards.list": workflowOperation(
    "transport.ws.stewards.v2",
    stewardsDto.StewardsEmptyParamsSchema,
    stewardsDto.StewardsListResultSchema,
    true,
  ),
  "stewards.save": workflowOperation(
    "transport.ws.stewards.v2",
    stewardsDto.StewardsSaveParamsSchema,
    stewardsDto.HostStewardSchema,
  ),
  "stewards.delete": workflowOperation(
    "transport.ws.stewards.v2",
    stewardsDto.StewardsIdParamsSchema,
    stewardsDto.StewardsDeleteResultSchema,
  ),
  "stewards.runNow": workflowOperation(
    "transport.ws.stewards.v2",
    stewardsDto.StewardsIdParamsSchema,
    stewardsDto.HostStewardSchema,
  ),
  "stewards.decline": workflowOperation(
    "transport.ws.stewards.v2",
    stewardsDto.StewardsDeclineParamsSchema,
    stewardsDto.StewardsDeclineResultSchema,
  ),
  "tasks.snapshotWithCursor": taskOperation(
    tasksDto.TasksEmptyParamsSchema,
    tasksDto.TasksSnapshotResultSchema,
    true,
  ),
  "tasks.events": taskOperation(
    tasksDto.TasksEventsParamsSchema,
    tasksDto.TasksEventsResultSchema,
    true,
  ),
  "tasks.list": taskOperation(
    tasksDto.TasksListParamsSchema,
    z.array(tasksDto.HostTaskSchema),
    true,
  ),
  "tasks.save": taskOperation(tasksDto.TasksSaveParamsSchema, tasksDto.HostTaskSchema),
  "tasks.move": taskOperation(tasksDto.TasksMoveParamsSchema, tasksDto.HostTaskSchema),
  "tasks.start": taskOperation(tasksDto.TasksIdParamsSchema, tasksDto.HostTaskSchema),
  "tasks.reorder": taskOperation(
    tasksDto.TasksReorderParamsSchema,
    z.array(tasksDto.HostTaskSchema),
  ),
  "tasks.retarget": taskOperation(tasksDto.TasksRetargetParamsSchema, tasksDto.HostTaskSchema),
  "tasks.review.recheck": taskOperation(tasksDto.TasksIdParamsSchema, tasksDto.HostTaskSchema),
  "tasks.finishWithFindings": taskOperation(
    tasksDto.TasksFinishWithFindingsParamsSchema,
    tasksDto.HostTaskSchema,
  ),
  // Read marks review notes as seen and writes a new version in the owner.
  "tasks.notes.read": taskOperation(tasksDto.TasksNotesReadParamsSchema, tasksDto.HostTaskSchema),
  "tasks.notes.resolve": taskOperation(
    tasksDto.TasksNotesResolveParamsSchema,
    tasksDto.HostTaskSchema,
  ),
  "tasks.helpers": taskOperation(
    tasksDto.TasksHelpersParamsSchema,
    tasksDto.TasksHelpersResultSchema,
    true,
  ),
  "tasks.delete": taskOperation(tasksDto.TasksDeleteParamsSchema, tasksDto.TasksDeleteResultSchema),
  "tasks.preflight": taskOperation(
    tasksDto.TasksSaveParamsSchema,
    tasksDto.TaskPreflightResultSchema,
    true,
  ),
  "tasks.evaluation.save": taskOperation(
    tasksDto.TasksEvaluationSaveParamsSchema,
    tasksDto.HostTaskSchema,
  ),
  "notes.list": notesOperation(notesDto.NotesListParamsSchema, notesDto.NotesListResultSchema),
  "notes.get": notesOperation(notesDto.NotesGetParamsSchema, notesDto.NotesGetResultSchema),
  "notes.upsert": notesOperation(notesDto.NotesUpsertParamsSchema, notesDto.HostNoteSchema, true),
  "notes.delete": notesOperation(
    notesDto.NotesDeleteParamsSchema,
    notesDto.NotesDeleteResultSchema,
    true,
  ),
  "git.diff": gitOperation(gitDto.GitReadParamsSchema, z.string()),
  "git.branches": gitOperation(gitDto.GitReadParamsSchema, gitDto.GitBranchesSchema),
  "git.worktrees": gitOperation(gitDto.GitWorktreesParamsSchema, gitDto.GitWorktreesSchema),
  "git.index": gitOperation(gitDto.GitReadParamsSchema, gitDto.GitIndexSchema),
  "git.generateText": {
    ...gitOperation(gitDto.GitGenerateTextParamsSchema, gitDto.GitGenerateTextResultSchema, true),
    responseTimeoutMs: 120_000,
  },
  "sessions.sideQuestion": {
    ...control(
      SIDE_CHAT_RPC["sessions.sideQuestion"].params,
      SIDE_CHAT_RPC["sessions.sideQuestion"].result,
    ),
    cost: "read",
    responseTimeoutMs: 150_000,
  } satisfies HostRpcMethodDefinition,
  "sessions.messageSuggestion": {
    ...control(
      SIDE_CHAT_RPC["sessions.messageSuggestion"].params,
      SIDE_CHAT_RPC["sessions.messageSuggestion"].result,
    ),
    cost: "read",
    requiredCapability: MESSAGE_SUGGESTION_CAPABILITY,
    responseTimeoutMs: 30_000,
  } satisfies HostRpcMethodDefinition,
  "sessions.subagentMessage": {
    ...control(
      SUBAGENT_MESSAGE_RPC["sessions.subagentMessage"].params,
      SUBAGENT_MESSAGE_RPC["sessions.subagentMessage"].result,
    ),
    requiredCapability: SUBAGENT_MESSAGE_CAPABILITY,
  } satisfies HostRpcMethodDefinition,
  "secrets.input.list": {
    ...read(SecretInputListParamsSchema, SecretInputListResultSchema),
    requiredCapability: "secrets.remoteAnswer.v1",
  },
  "secrets.input.answer": {
    ...control(SecretInputAnswerParamsSchema, SecretInputAnswerResultSchema),
    requiredCapability: "secrets.remoteAnswer.v1",
  },
  // Each client reports which sessions hold an unsent draft; automatic archive skips them.
  "drafts.presence.report": {
    ...control(
      z
        .object({
          clientId: z.string().min(1).max(128),
          sessionIds: z.array(z.string().min(1).max(200)).max(10_000),
          complete: z.literal(true),
        })
        .strict(),
      z.object({ accepted: z.literal(true) }).strict(),
    ),
    requiredCapability: "host.settings.autoArchive.v1",
  },
  // A phone unlocks locked groups through the desktop, which alone verifies the password.
  "projects.groups.unlock": {
    ...control(groupLockDto.GroupUnlockParamsSchema, groupLockDto.GroupPasswordResultSchema),
    responseTimeoutMs: 30_000,
    requiredCapability: groupLockDto.GROUP_LOCK_REMOTE_CAPABILITY,
  },
  "projects.groups.authorizeHidden": {
    ...control(
      groupLockDto.GroupAuthorizeHiddenParamsSchema,
      groupLockDto.GroupPasswordResultSchema,
    ),
    responseTimeoutMs: 30_000,
    requiredCapability: groupLockDto.GROUP_LOCK_REMOTE_CAPABILITY,
  },
  "projects.groups.lock": {
    ...control(groupLockDto.GroupLockParamsSchema, groupLockDto.GroupLockResultSchema),
    requiredCapability: groupLockDto.GROUP_LOCK_REMOTE_CAPABILITY,
  },
  "projects.groups.setHidden": {
    ...control(groupLockDto.GroupSetHiddenParamsSchema, groupLockDto.GroupSetHiddenResultSchema),
    responseTimeoutMs: 30_000,
    requiredCapability: groupLockDto.GROUP_LOCK_REMOTE_CAPABILITY,
  },
  "git.fileDiff": gitOperation(gitDto.GitFileDiffParamsSchema, gitDto.GitFileDiffSchema),
  "git.switch": gitOperation(gitDto.GitSwitchParamsSchema, gitDto.GitBranchesSchema, true),
  "git.createBranch": gitOperation(
    gitDto.GitCreateBranchParamsSchema,
    gitDto.GitBranchesSchema,
    true,
  ),
  "git.worktreeCreate": gitOperation(
    gitDto.GitWorktreeCreateParamsSchema,
    gitDto.GitWorktreeSchema,
    true,
  ),
  "git.action": {
    ...gitOperation(gitDto.GitActionParamsSchema, gitDto.GitActionResultSchema, true),
    responseTimeoutMs: GIT_ACTION_RESPONSE_TIMEOUT_MS,
  },
  "terminals.list": terminalOperation(TerminalsListParamsSchema, HostTerminalListSchema, true),
  "terminals.create": terminalOperation(TerminalsCreateParamsSchema, HostTerminalSchema),
  "terminals.read": terminalOperation(TerminalsReadParamsSchema, HostTerminalReadSchema, true),
  "terminals.write": terminalOperation(TerminalsWriteParamsSchema, ControlAcceptedSchema),
  "terminals.resize": terminalOperation(TerminalsResizeParamsSchema, ControlAcceptedSchema),
  "terminals.interrupt": terminalOperation(
    TerminalsControlParamsSchema,
    ControlAcceptedSchema,
    false,
    true,
  ),
  "terminals.close": terminalOperation(
    TerminalsControlParamsSchema,
    z.strictObject({ closed: z.literal(true) }),
    false,
    true,
  ),
  ...sessionReadMethods(sessionRead),
  ...mcpAppMethods(sessionCommand),
  "sessions.approvalGrants.list": {
    ...read(SessionApprovalGrantsParamsSchema, SessionApprovalGrantsResultSchema),
    requiredCapability: SESSION_APPROVAL_GRANTS_CAPABILITY,
  },
  "sessions.approvalGrants.revoke": {
    ...control(RevokeSessionApprovalGrantParamsSchema, SessionApprovalGrantsResultSchema),
    requiredCapability: SESSION_APPROVAL_GRANTS_CAPABILITY,
  },
  "sessions.operator.get": read(SessionOperatorGetParamsSchema, SessionOperatorGetResultSchema),
  "sessions.operator.end": control(SessionOperatorEndParamsSchema, SessionOperatorEndResultSchema),
  "sessions.operator.prepare": control(
    SessionOperatorPrepareParamsSchema,
    SessionOperatorPrepareResultSchema,
  ),
  "commands.status": {
    ...sessionRead(CommandsStatusParamsSchema, CommandsStatusResultSchema),
    cost: "control",
    admissionTimeoutMs: QUEUE_COMMAND_ADMISSION_TIMEOUT_MS,
  } satisfies HostRpcMethodDefinition,
  // Even legacy get can renew a drain lease and establish attachment exposure.
  // Queue actions have no command receipt; reconcile the queue before another attempt.
  "sessions.queue.get": queueOperation(SessionsQueueGetParamsSchema),
  "sessions.queue.change": queueOperation(SessionsQueueChangeParamsSchema),
  "sessions.queue.claim": queueOperation(SessionsQueueClaimParamsSchema),
  "sessions.queue.finish": {
    ...control(SessionsQueueFinishParamsSchema, SharedSessionQueueSchema),
    requiredCapability: "transport.ws.queue.v2",
    admissionTimeoutMs: QUEUE_COMMAND_ADMISSION_TIMEOUT_MS,
  },
  "sessions.queue.lease": queueOperation(SessionsQueueLeaseParamsSchema),
  "sessions.queue.release": {
    ...control(SessionsQueueReleaseParamsSchema, SharedSessionQueueSchema),
    requiredCapability: "transport.ws.queue.v2",
    admissionTimeoutMs: QUEUE_COMMAND_ADMISSION_TIMEOUT_MS,
  },
  "commands.dispatch": {
    ...control(CommandDispatchParamsSchema, CommandReceiptSchema),
    kind: "command",
    retry: "receipt-lookup",
    cost: "read",
    controlTypes: ["cancel", "stopItem", "approve", "answer"],
    requiredCapability: "transport.ws.sessions.v2",
    admissionTimeoutMs: QUEUE_COMMAND_ADMISSION_TIMEOUT_MS,
    responseTimeoutMs: COMMAND_DISPATCH_RESPONSE_TIMEOUT_MS,
  } satisfies HostRpcMethodDefinition,
});
export type HostRpcMethod = keyof typeof HOST_RPC_METHODS;

export function getHostRpcMethod(method: string): HostRpcMethodDefinition | undefined {
  return Object.prototype.hasOwnProperty.call(HOST_RPC_METHODS, method)
    ? HOST_RPC_METHODS[method as HostRpcMethod]
    : undefined;
}

/** Private Native workspace ingress. Canonical
 * declaration alone grants neither mobile/window ingress nor gateway access. */
export function nativeDesktopMethod(method: string): boolean {
  const wireMethod = hostRpcWireMethod(method);
  return wireMethod.startsWith("native.");
}

export function hostRpcCost(method: string, params: Record<string, unknown>): "read" | "control" {
  const definition = getHostRpcMethod(method);
  if (!definition) throw new Error("Unsupported Host RPC method.");
  return typeof params.type === "string" && definition.controlTypes?.includes(params.type)
    ? "control"
    : definition.cost;
}

/** Local schema availability alone does not mean this Host routes the method. */
export function hostRpcSupported(method: string, capabilities: readonly string[]): boolean {
  const definition = getHostRpcMethod(method);
  return (
    !!definition &&
    (!definition.requiredCapability || capabilities.includes(definition.requiredCapability))
  );
}

/** Registry presence is validation metadata, never permission or routing. */
export function parseHostRpcParams(method: string, params: unknown): JsonObject {
  const definition = getHostRpcMethod(method);
  if (!definition) throw new Error("Unsupported Host RPC method.");
  return JsonObjectSchema.parse(definition.paramsSchema.parse(params));
}

export type RpcRequest = {
  jsonrpc: "2.0";
  id: string;
  method: HostRpcMethod;
  params: JsonObject;
};
// Select the closed method schema before traversing input. An unrelated deeply
// nested unknown parameter must not force recursive generic JSON validation.
const requestVariants = Object.entries(HOST_RPC_METHODS).map(([method, definition]) =>
  z.strictObject({
    jsonrpc: z.literal("2.0"),
    id: IdentifierSchema,
    method: z.literal(method),
    params: definition.paramsSchema,
  }),
);
// The frozen registry is nonempty; preserve that invariant for Zod's tuple API.
export const RpcRequestSchema = z.discriminatedUnion(
  "method",
  requestVariants as [(typeof requestVariants)[number], ...(typeof requestVariants)[number][]],
) as z.ZodType<RpcRequest>;

/** Validates the envelope and then the closed schema selected by its method. */
export function parseRpcRequest(input: unknown): RpcRequest {
  const request = RpcRequestSchema.parse(input);
  return { ...request, params: parseHostRpcParams(request.method, request.params) };
}
