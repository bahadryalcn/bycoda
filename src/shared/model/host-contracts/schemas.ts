import { z } from "zod";
import { SessionRowsSchema } from "./session-rows";
import { HOST_SCHEMA_VERSION, WS_WIRE_VERSION, WS_LIMITS } from "./policy";

export type JsonPrimitive = null | boolean | string | number;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

/** Open JSON is limited to explicitly declared payload/result boundaries. */
export const JsonValueSchema: z.ZodType<JsonValue> = z.json();
export const JsonObjectSchema = z.record(z.string(), JsonValueSchema);
export const SafeCounterSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const SignedSafeIntegerSchema = z
  .number()
  .int()
  .min(Number.MIN_SAFE_INTEGER)
  .max(Number.MAX_SAFE_INTEGER);

/** ASCII protocol identifiers give JS and native validators identical bounds. */
// `(?![\s\S])` means strict end-of-input; JS `$` also accepts a final newline.
export const WIRE_IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,199}(?![\s\S])/;
export const WIRE_METHOD_PATTERN = /^[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z][A-Za-z0-9]*){1,7}(?![\s\S])/;
export const WIRE_CAPABILITY_PATTERN = /^[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z0-9]+){1,7}(?![\s\S])/;
export const WIRE_UUID_V4_PATTERN =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}(?![\s\S])/;
export const WIRE_MCP_OPERATION_ID_PATTERN = /^[a-zA-Z0-9_-]{1,100}(?![\s\S])/;
export const WIRE_CLIENT_MESSAGE_ID_PATTERN =
  /^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[1-8][a-fA-F0-9]{3}-[89abAB][a-fA-F0-9]{3}-[a-fA-F0-9]{12}(?![\s\S])/;
export const IdentifierSchema = z.string().regex(WIRE_IDENTIFIER_PATTERN);
export const MethodNameSchema = z.string().regex(WIRE_METHOD_PATTERN);
export const CapabilityNameSchema = z.string().regex(WIRE_CAPABILITY_PATTERN);

export const EnvironmentIdentitySchema = z.strictObject({ environmentId: IdentifierSchema });
export type EnvironmentIdentity = z.infer<typeof EnvironmentIdentitySchema>;
export const SessionIdentitySchema = EnvironmentIdentitySchema.extend({
  sessionId: IdentifierSchema,
});
export type SessionIdentity = z.infer<typeof SessionIdentitySchema>;
export const AuthorityReferenceSchema = SessionIdentitySchema.extend({
  authorityGeneration: SafeCounterSchema,
});
export type AuthorityReference = z.infer<typeof AuthorityReferenceSchema>;
export const ConnectionGenerationSchema = SafeCounterSchema;
export type ConnectionGeneration = z.infer<typeof ConnectionGenerationSchema>;
export const StreamCursorSchema = z.strictObject({
  epoch: IdentifierSchema,
  sequence: SafeCounterSchema,
});
export type StreamCursor = z.infer<typeof StreamCursorSchema>;

export const ConnectionHelloParamsSchema = z.strictObject({
  environmentId: IdentifierSchema,
  supportedWireVersions: z.array(z.literal(WS_WIRE_VERSION)).min(1).max(8),
  supportedSchemaVersions: z.array(z.literal(HOST_SCHEMA_VERSION)).min(1).max(8),
  clientId: IdentifierSchema,
  clientKind: z.enum(["desktop", "mobile", "web"]),
  workAttachments: z.literal(true).optional(),
  /** This phone reads automations that run on post events. */
  postEvents: z.literal(true).optional(),
  /** This phone reads `truncated` and `previewTruncated` flags on crew messages. */
  crewMessageTruncation: z.literal(true).optional(),
  /** This phone reads `no_eligible_model` on automation run reasons. */
  automationNoEligibleModelReason: z.literal(true).optional(),
  /** This phone reads the newer epic and sprint keys (`WORKFLOW_DETAIL_KEYS`). */
  workflowDetails: z.literal(true).optional(),
});
export type ConnectionHelloParams = z.infer<typeof ConnectionHelloParamsSchema>;
export const ConnectionHelloResultSchema = z.strictObject({
  environmentId: IdentifierSchema,
  wireVersion: z.literal(WS_WIRE_VERSION),
  schemaVersion: z.literal(HOST_SCHEMA_VERSION),
  connectionId: IdentifierSchema,
  capabilities: z.array(CapabilityNameSchema).max(256),
  // The Host advertised exactly 256 methods before phone voice; clients older than this bound
  // reject a larger hello and must be updated together with the Host.
  methods: z.array(MethodNameSchema).max(512),
});
export type ConnectionHelloResult = z.infer<typeof ConnectionHelloResultSchema>;
export const ConnectionProbeParamsSchema = z.strictObject({});
export const ConnectionProbeResultSchema = z.strictObject({
  environmentId: IdentifierSchema,
  connectionId: IdentifierSchema,
});

export const SubscriptionTargetSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("environment") }),
  z.strictObject({
    kind: z.literal("deviceVideo"),
    deviceId: z.string().min(1).max(200),
    viewerId: IdentifierSchema,
  }),
  z.strictObject({
    kind: z.literal("project"),
    projectId: IdentifierSchema,
    /** Hosts advertising `transport.ws.projects.delta.v1`: changed rows against the last list. */
    delta: z.literal(true).optional(),
    /** Hosts advertising `sessions.settledRows.v1`: one half of the list, not all of it. */
    rows: SessionRowsSchema.optional(),
  }),
  /** Model catalog as `models.list` returns it (capability `models.catalog.stream.v1`). */
  z.strictObject({ kind: z.literal("models"), projectId: IdentifierSchema.optional() }),
  z.strictObject({ kind: z.literal("delegationMessages"), sessionId: IdentifierSchema }),
  /** Pull request refresh changes and wake notices (capability `pullRequests.stream.v1`). */
  z.strictObject({ kind: z.literal("pullRequests"), projectId: IdentifierSchema }),
  z.strictObject({
    kind: z.literal("session"),
    sessionId: IdentifierSchema,
    /** Hosts advertising `transport.ws.sessions.tail.v1`: newest page first, compact deltas. */
    tail: z.literal(true).optional(),
    /**
     * Hosts advertising `transport.ws.sessions.tail.rewindKept.v1`, with `tail`: a delta leaves
     * out a rewind archive the stream already sent and carries `rewindHistoryKept` instead.
     */
    rewindKept: z.literal(true).optional(),
  }),
]);
export const SubscriptionOpenParamsSchema = z.strictObject({
  subscriptionId: IdentifierSchema,
  target: SubscriptionTargetSchema,
  cursor: StreamCursorSchema.optional(),
});
export const SubscriptionOpenResultSchema = z.strictObject({
  subscriptionId: IdentifierSchema,
  streamId: IdentifierSchema,
});
export const SubscriptionAckParamsSchema = z.strictObject({
  subscriptionId: IdentifierSchema,
  cursor: StreamCursorSchema,
});
export const SubscriptionCloseParamsSchema = z.strictObject({ subscriptionId: IdentifierSchema });
export const RequestCancelParamsSchema = z.strictObject({ requestId: IdentifierSchema });
export const ControlAcceptedSchema = z.strictObject({ accepted: z.boolean() });

/** Machine code for a request id older than the Host replay horizon: it was not run. */
export const REQUEST_EXPIRED_ERROR_CODE = "REQUEST_EXPIRED" as const;
export const REQUEST_EXPIRED_MESSAGE =
  "This request is older than 30 days and was not run. Check whether it already happened and send it again.";

/** The Host's `WORKSPACE_NOT_REGISTERED` refusal: a native process asked to start in a folder
 * that is not (or no longer) a present managed workspace. The desktop recognises it by this text. */
export const WORKSPACE_NOT_REGISTERED_MESSAGE =
  "This folder is no longer a registered workspace on this machine. Reopen its project or worktree, then start again.";

/**
 * Machine codes for a Host refusal made before any effect started. Each one is
 * sent with delivery "not-sent": nothing ran, so the same command may be sent
 * again once its category and `retryable` flag allow it. Messages stay stable.
 */
export const HOST_REFUSAL_ERROR_CODES = [
  "LEASE_HELD",
  "HOST_WRITER_RETIREMENT_PENDING",
  "HOST_WRITER_RETIREMENT_FAILED",
  "QUEUE_DRAIN_HELD",
  "QUEUE_LEASE_CHANGED",
  "QUEUE_CHANGED",
  "QUEUE_FULL",
  "QUEUE_ROW_CHANGED",
  "QUEUE_ROW_PARKED",
  "QUEUE_AUTHORITY",
  "COMMAND_BUSY",
  "COMMAND_INVALID",
  "CONTEXT_CHANGED",
  "NATIVE_ADMISSION_UNENROLLED",
  "PROJECT_FOLDER_MISSING",
  "WORKSPACE_NOT_REGISTERED",
  "GROUP_LOCK_DESKTOP_UNAVAILABLE",
  "BROWSER_SCOPE_CHANGED",
  "BROWSER_ADDRESS_INVALID",
  "BROWSER_NO_PAGE",
  "BROWSER_FRAME_PENDING",
  "BROWSER_FRAME_TOO_LARGE",
  "BROWSER_BUSY",
  "BROWSER_CONTROL_REQUIRED",
  "BROWSER_CONTROL_HELD",
  "BROWSER_PAGE_CHANGED",
  "BROWSER_SETUP_REQUIRED",
  "BROWSER_INSTALLING",
  "BROWSER_PROFILE_UNAVAILABLE",
  "BROWSER_PROFILE_LOCKED",
  "BROWSER_PROFILE_IMPORT_UNSUPPORTED",
  "BROWSER_PROFILE_LIMIT",
  "BROWSER_SIGN_IN_DESKTOP_REQUIRED",
  "DEVICE_SERVICE_STOPPED",
  "DEVICE_OFF",
  "DEVICE_UNAVAILABLE",
  "DEVICE_CAPTURE_BUSY",
] as const;
export type HostRefusalErrorCode = (typeof HOST_REFUSAL_ERROR_CODES)[number];

export const SafeTypedErrorSchema = z.strictObject({
  category: z.enum([
    "validation",
    "authentication",
    "identity",
    "schema",
    "overload",
    "deadline",
    "cancelled",
    "unavailable",
    "conflict",
    "internal",
  ]),
  retryable: z.boolean().optional(),
  operationId: IdentifierSchema.optional(),
  commandId: IdentifierSchema.optional(),
  delivery: z.enum(["not-sent", "unknown", "accepted"]).optional(),
  code: z.enum([REQUEST_EXPIRED_ERROR_CODE, ...HOST_REFUSAL_ERROR_CODES]).optional(),
});
export const RpcErrorSchema = z.strictObject({
  code: SignedSafeIntegerSchema,
  message: z.string(),
  data: SafeTypedErrorSchema.optional(),
});
export type RpcError = z.infer<typeof RpcErrorSchema>;
export const RpcSuccessResponseSchema = z.strictObject({
  jsonrpc: z.literal("2.0"),
  id: IdentifierSchema,
  result: JsonValueSchema,
});
export const RpcErrorResponseSchema = z.strictObject({
  jsonrpc: z.literal("2.0"),
  id: IdentifierSchema.nullable(),
  error: RpcErrorSchema,
});
export const RpcResponseSchema = z.union([RpcSuccessResponseSchema, RpcErrorResponseSchema]);
export type RpcResponse = z.infer<typeof RpcResponseSchema>;

/** A protected HTTP byte transfer; no credential or caller-controlled URL. */
export const WIRE_SHA256_PATTERN = /^[a-f0-9]{64}(?![\s\S])/;
export const BulkDescriptorSchema = z.strictObject({
  kind: z.literal("bulk"),
  transferId: IdentifierSchema,
  environmentId: IdentifierSchema,
  totalBytes: SafeCounterSchema,
  chunkBytes: SafeCounterSchema.min(1).max(WS_LIMITS.streamChunkBytes),
  sha256: z.string().regex(WIRE_SHA256_PATTERN),
  expiresAt: SafeCounterSchema,
});
export type BulkDescriptor = z.infer<typeof BulkDescriptorSchema>;
/** Unary result indirection; resolve and hash-check bytes before domain parsing. */
export const BulkResultSchema = z.strictObject({ $bulk: BulkDescriptorSchema });
export type BulkResult = z.infer<typeof BulkResultSchema>;

export const SubscriptionEventSchema = z.strictObject({
  jsonrpc: z.literal("2.0"),
  method: z.literal("subscription.event"),
  params: z.strictObject({
    subscriptionId: IdentifierSchema,
    streamId: IdentifierSchema,
    cursor: StreamCursorSchema,
    baseRevision: SafeCounterSchema.optional(),
    revision: SafeCounterSchema.optional(),
    kind: z.enum(["snapshot", "delta", "resync-required", "closed"]),
    // Domain payloads remain JSON. When data.kind is "bulk", the producer and
    // consumer validate BulkDescriptorSchema before using the protected transfer.
    data: JsonValueSchema.optional(),
  }),
});
export type SubscriptionEvent = z.infer<typeof SubscriptionEventSchema>;
