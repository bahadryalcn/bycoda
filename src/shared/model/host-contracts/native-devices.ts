import { z } from "zod";
import { SafeCounterSchema } from "./schemas";

export const DevicePlatformSchema = z.enum(["ios", "android"]);
/** The pinned expo-device-hub the Host installs; setup copy quotes this same value. */
export const DEVICE_HUB_VERSION = "0.26.1";
/** The pinned agent-device CLI agents drive devices with; Settings quotes this same value. */
export const AGENT_DEVICE_VERSION = "0.21.41";
/** Who holds a device or browser lease right now; absent when nobody does. */
export const LeaseHolderSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("assistant-thread"), threadId: z.string().min(1) }),
  z.strictObject({ kind: z.literal("session"), sessionId: z.string() }),
  z.strictObject({ kind: z.literal("controller") }),
]);
export type LeaseHolder = z.infer<typeof LeaseHolderSchema>;
export const DeviceSummarySchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  platform: DevicePlatformSchema,
  version: z.string(),
  booted: z.boolean(),
  physical: z.boolean(),
  supportsFold: z.boolean().optional(),
  /** Set by owner `devices.list` when a live control lease exists (`devices.holder.v1`). */
  heldBy: LeaseHolderSchema.optional(),
});
export const DeviceHostStatusSchema = z.strictObject({
  running: z.boolean(),
  installed: z.boolean(),
  agentInstalled: z.boolean(),
  platform: z.string(),
  controlProtocol: z.literal(1).optional(),
  platforms: z.array(
    z.strictObject({
      platform: DevicePlatformSchema,
      available: z.boolean(),
      reason: z.string().optional(),
    }),
  ),
  lastError: z.string().optional(),
});
// Actual owner binary bounds (4MiB) and base64 validity are execution checks.
// Do not truncate frames or invent a 1MiB DTO cap to fit the socket envelope.
export const DeviceFrameSchema = z.strictObject({
  mime: z.enum(["image/png", "image/jpeg"]),
  base64: z.string(),
  capturedAt: z.string(),
  /** Device pixel size of a frame scaled for a viewer (`maxEdge`); absent at full resolution. */
  sourceWidth: SafeCounterSchema.optional(),
  sourceHeight: SafeCounterSchema.optional(),
});
/**
 * Phone viewer support: `devices.capture` accepts `maxEdge` and may scale the frame, and
 * `devices.action` accepts the `key` (back, app switcher) and `rotate` actions.
 */
export const DEVICE_VIEWER_CAPABILITY = "devices.viewer.v2";
/**
 * Hosts advertising this accept the `openUrl`, `alert`, `permission`, `longPress`, `scroll` and
 * `fill` device actions. An older Host rejects them as unknown action types.
 */
export const DEVICE_ACTIONS_V2_CAPABILITY = "devices.actions.v2";
/** Schemes `openUrl` never opens: they reach other apps' components, local files or inline code. */
export const DEVICE_OPEN_URL_DENIED_SCHEMES = [
  "intent",
  "file",
  "content",
  "javascript",
  "data",
] as const;
/** Closed set of runtime permissions `permission` can grant or revoke. */
export const DEVICE_PERMISSIONS = [
  "camera",
  "microphone",
  "photos",
  "contacts",
  "notifications",
  "calendar",
  "location",
  "media-library",
] as const;
export const DevicePermissionSchema = z.enum(DEVICE_PERMISSIONS);
/** Minimum pause after a fallback capture, also the Host cache lifetime. */
export const DEVICE_STILL_MIN_GAP_MS = 100;

/**
 * Raw byte cap of one `devices.stream` response. A response of exactly this many
 * bytes was cut by the cap and may end inside a frame.
 */
export const DEVICE_STREAM_MAX_CHUNK_BYTES = 1024 * 1024;
/** H.264 Annex-B bytes; `width`/`height` are the device display, not the video size. */
export const DeviceStreamChunkSchema = z.strictObject({
  cursor: SafeCounterSchema,
  reset: z.boolean(),
  base64: z.string(),
  width: SafeCounterSchema,
  height: SafeCounterSchema,
  boundary: z.boolean().optional(),
});
export const DeviceTouchSchema = z.strictObject({
  phase: z.enum(["down", "move", "up", "cancel"]),
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
});
export type DeviceTouch = z.infer<typeof DeviceTouchSchema>;
/**
 * Hosts advertising this serve `GET /ws-device-media`: one binary packet per complete picture and
 * ordered touches without a reply. The layout is described in `docs/integrations/devices.md`.
 */
export const DEVICE_MEDIA_CAPABILITY = "devices.media.binary.v1";
export const DEVICE_MEDIA_PROTOCOL = "bycoda.device-media.v1";
/** Text messages a device media viewer sends. */
export const DeviceMediaMessageSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("lease"), leaseId: z.string().min(1).max(200) }),
  z.strictObject({
    type: z.literal("touch"),
    seq: SafeCounterSchema,
    ...DeviceTouchSchema.shape,
  }),
  z.strictObject({ type: z.literal("keyframe") }),
]);
export type DeviceMediaMessage = z.infer<typeof DeviceMediaMessageSchema>;
export type DeviceMediaTouch = Extract<DeviceMediaMessage, { type: "touch" }>;
const coordinate = SafeCounterSchema.max(20000);
/**
 * `devices.actions.v2`: the coordinates are pixels of a captured frame of this size. The Host
 * maps them to the device's own input space (iOS points). Without it they are device input units.
 */
const frameSize = z.strictObject({
  width: SafeCounterSchema.min(1).max(20000),
  height: SafeCounterSchema.min(1).max(20000),
});
export const DeviceActionSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("openApp"), app: z.string() }),
  z.strictObject({
    type: z.literal("press"),
    x: coordinate,
    y: coordinate,
    frame: frameSize.optional(),
  }),
  z.strictObject({ type: z.literal("type"), text: z.string() }),
  z.strictObject({
    type: z.literal("swipe"),
    x: coordinate,
    y: coordinate,
    endX: coordinate,
    endY: coordinate,
    frame: frameSize.optional(),
  }),
  z.strictObject({ type: z.literal("home") }),
  z.strictObject({
    type: z.literal("key"),
    key: z.enum(["back", "appSwitcher", "backspace", "enter"]),
  }),
  z.strictObject({ type: z.literal("rotate"), orientation: z.enum(["portrait", "landscape"]) }),
  z.strictObject({ type: z.literal("appearance"), mode: z.enum(["light", "dark"]) }),
  z.strictObject({
    type: z.literal("textSize"),
    size: z.enum(["small", "default", "large", "extraLarge"]),
  }),
  z.strictObject({
    type: z.literal("fold"),
    posture: z.enum(["closed", "half-open", "open"]),
  }),
  z.strictObject({ type: z.literal("snapshot") }),
  z.strictObject({ type: z.literal("pressElement"), label: z.string() }),
  z.strictObject({ type: z.literal("pressNode"), inspectionId: z.string(), nodeId: z.string() }),
  z.strictObject({
    type: z.literal("waitForText"),
    text: z.string(),
    timeoutMs: SafeCounterSchema.min(1).max(120000).optional(),
  }),
  // `devices.actions.v2`. Value rules (scheme denylist, text, app id) are enforced by the Host.
  z.strictObject({ type: z.literal("openUrl"), url: z.string().min(1).max(2048) }),
  z.strictObject({ type: z.literal("alert"), decision: z.enum(["accept", "dismiss"]) }),
  z.strictObject({
    type: z.literal("permission"),
    app: z.string(),
    permission: DevicePermissionSchema,
    grant: z.boolean(),
  }),
  z.strictObject({
    type: z.literal("longPress"),
    x: coordinate,
    y: coordinate,
    durationMs: SafeCounterSchema.min(100).max(5000).optional(),
  }),
  z.strictObject({
    type: z.literal("scroll"),
    direction: z.enum(["up", "down", "left", "right"]),
    amount: z.number().min(0.1).max(1).optional(),
  }),
  z.strictObject({
    type: z.literal("fill"),
    inspectionId: z.string(),
    nodeId: z.string(),
    text: z.string(),
  }),
]);
export const DevicePreviewInputSchema = z.strictObject({
  requestId: z.string(),
  deviceId: z.string(),
  url: z.string(),
  installExpoGo: z.boolean().optional(),
  expectedText: z.string().optional(),
});
export const DevicePreviewStageSchema = z.strictObject({
  name: z.string(),
  state: z.enum(["running", "done", "blocked"]),
  code: z.string().optional(),
  message: z.string().optional(),
});
export const DevicePreviewSnapshotSchema = z.strictObject({
  id: z.string(),
  requestId: z.string(),
  deviceId: z.string(),
  state: z.enum(["queued", "running", "ready", "blocked"]),
  stages: z.array(DevicePreviewStageSchema),
  verification: z.enum(["launch-only", "expected-text"]),
  updatedAt: z.string(),
  deviceName: z.string().optional(),
  frame: DeviceFrameSchema.optional(),
});
export type DevicePlatform = z.infer<typeof DevicePlatformSchema>;
export type DeviceSummary = z.infer<typeof DeviceSummarySchema>;
export type DeviceHostStatus = z.infer<typeof DeviceHostStatusSchema>;
export type DeviceFrame = z.infer<typeof DeviceFrameSchema>;
export type DeviceStreamChunk = z.infer<typeof DeviceStreamChunkSchema>;
export type DeviceAction = z.infer<typeof DeviceActionSchema>;
export type DevicePreviewInput = z.infer<typeof DevicePreviewInputSchema>;
export type DevicePreviewStage = z.infer<typeof DevicePreviewStageSchema>;
export type DevicePreviewSnapshot = z.infer<typeof DevicePreviewSnapshotSchema>;

const base = { projectId: z.string().optional() };
/**
 * Capability `devices.sources.ssh.v1`: calls that need no device may name an SSH device source.
 * Absent means this Host. Device ids of a source are `ssh:<16 hex>:<remote id>`.
 */
export const DEVICE_SOURCES_SSH_CAPABILITY = "devices.sources.ssh.v1";
/** `ssh:` + 16 hex. The wire subset allows only bounded lengths; the Host checks the pattern. */
export const DeviceSourceIdSchema = z.string().min(20).max(20);
const sourced = { ...base, sourceId: DeviceSourceIdSchema.optional() };
// These hints select continuity/deadline intent only. Actual authority is the
// original paired-principal/environment captured by the trusted owner port.
const previewMetadata = {
  previewOwner: z.string().optional(),
  previewExpiresAt: SafeCounterSchema.optional(),
};
const list = z.strictObject({ devices: z.array(DeviceSummarySchema), errors: z.array(z.string()) });
export const NativeDevicePreflightSchema = list.extend({
  status: DeviceHostStatusSchema,
  device: DeviceSummarySchema.optional(),
  checks: z.strictObject({
    sdk: z.boolean(),
    device: z.boolean(),
    tools: z.boolean(),
    agentControl: z.boolean(),
  }),
});
/** Hosts advertising this record a booted device's screen to MP4 (`devices.recording.*`). */
export const DEVICES_RECORDING_WIRE_CAPABILITY = "devices.recording.v1";
const DeviceRecordingStateSchema = z.enum(["recording", "finishing", "done", "failed"]);
const DeviceRecordingReceiptSchema = z.strictObject({
  recordingId: z.string(),
  deviceId: z.string(),
  startedAt: z.string(),
  maxSeconds: SafeCounterSchema,
  state: DeviceRecordingStateSchema,
});
const DeviceRecordingResultSchema = z.strictObject({
  path: z.string(),
  durationMs: SafeCounterSchema,
  bytes: SafeCounterSchema,
  mimeType: z.literal("video/mp4"),
});
const DeviceRecordingStatusSchema = z.strictObject({
  recordingId: z.string(),
  deviceId: z.string(),
  state: DeviceRecordingStateSchema,
  startedAt: z.string(),
  elapsedMs: SafeCounterSchema,
  stopReason: z.string().optional(),
  error: z.string().optional(),
  result: DeviceRecordingResultSchema.optional(),
});
export const NATIVE_DEVICES_RPC_SCHEMAS = {
  "devices.status": { params: z.strictObject(sourced), result: DeviceHostStatusSchema },
  "devices.preflight": {
    params: z.strictObject({ ...sourced, deviceId: z.string().optional() }),
    result: NativeDevicePreflightSchema,
  },
  "devices.preview": {
    params: DevicePreviewInputSchema.extend({ ...base, ...previewMetadata }),
    result: DevicePreviewSnapshotSchema,
  },
  "devices.preview.status": {
    params: z.strictObject({
      ...base,
      ...previewMetadata,
      id: z.string(),
      includeFrame: z.boolean().optional(),
    }),
    result: DevicePreviewSnapshotSchema,
  },
  "devices.list": { params: z.strictObject(sourced), result: list },
  "devices.start": { params: z.strictObject(sourced), result: DeviceHostStatusSchema },
  "devices.boot": {
    params: z.strictObject({ ...base, deviceId: z.string() }),
    result: DeviceSummarySchema,
  },
  "devices.capture": {
    params: z.strictObject({
      ...base,
      deviceId: z.string(),
      maxEdge: z.number().int().min(320).max(4096).optional(),
    }),
    result: DeviceFrameSchema,
  },
  "devices.stream": {
    params: z.strictObject({ ...base, deviceId: z.string(), cursor: SafeCounterSchema.optional() }),
    result: DeviceStreamChunkSchema,
  },
  "devices.touch": {
    params: z.strictObject({
      ...base,
      deviceId: z.string(),
      leaseId: z.string(),
      touch: DeviceTouchSchema,
    }),
    result: z.strictObject({ accepted: z.literal(true) }),
  },
  "devices.control.status": {
    params: z.strictObject({ ...base, deviceId: z.string() }),
    result: z.strictObject({
      deviceId: z.string(),
      busy: z.boolean(),
      heldBy: LeaseHolderSchema.optional(),
    }),
  },
  "devices.control.claim": {
    params: z.strictObject({
      ...base,
      deviceId: z.string(),
      requestId: z.string(),
      takeOverFrom: LeaseHolderSchema.optional(),
    }),
    result: z.strictObject({
      deviceId: z.string(),
      leaseId: z.string(),
      expiresAt: SafeCounterSchema,
      leaseTtlMs: SafeCounterSchema.optional(),
    }),
  },
  "devices.control.release": {
    params: z.strictObject({ ...base, deviceId: z.string(), leaseId: z.string() }),
    result: z.strictObject({ released: z.literal(true) }),
  },
  "devices.control.renew": {
    params: z.strictObject({ ...base, deviceId: z.string(), leaseId: z.string() }),
    result: z.strictObject({
      deviceId: z.string(),
      leaseId: z.string(),
      expiresAt: SafeCounterSchema,
      leaseTtlMs: SafeCounterSchema.optional(),
    }),
  },
  "devices.inspect": {
    params: z.strictObject({ ...base, deviceId: z.string(), leaseId: z.string() }),
    result: z.strictObject({
      deviceId: z.string(),
      inspectionId: z.string(),
      raw: z.string(),
      inspectedAt: z.string(),
      frame: DeviceFrameSchema,
      coordinateSpace: z.enum(["pixels", "points"]),
      viewport: z.strictObject({ width: SafeCounterSchema, height: SafeCounterSchema }).optional(),
      nodes: z.array(
        z.strictObject({
          id: z.string(),
          label: z.string(),
          role: z.string(),
          identity: z.string(),
          bounds: z.strictObject({
            x: z.number(),
            y: z.number(),
            width: z.number(),
            height: z.number(),
          }),
          enabled: z.boolean(),
          clickable: z.boolean(),
        }),
      ),
    }),
  },
  "devices.action": {
    params: z.strictObject({
      ...base,
      deviceId: z.string(),
      leaseId: z.string(),
      requestId: z.string(),
      action: DeviceActionSchema,
    }),
    result: z.string(),
  },
  "devices.recording.start": {
    params: z.strictObject({
      ...base,
      deviceId: z.string(),
      requestId: z.string(),
      maxSeconds: z.number().int().min(1).max(180).optional(),
    }),
    result: DeviceRecordingReceiptSchema,
  },
  "devices.recording.stop": {
    params: z.strictObject({ ...base, recordingId: z.string() }),
    result: DeviceRecordingResultSchema,
  },
  "devices.recording.status": {
    params: z.strictObject({ ...base, recordingId: z.string().optional() }),
    result: z.union([z.strictObject({ recording: z.null() }), DeviceRecordingStatusSchema]),
  },
} as const;
export type NativeDeviceMethod = keyof typeof NATIVE_DEVICES_RPC_SCHEMAS;
export const NATIVE_DEVICE_METHODS = Object.freeze(
  Object.keys(NATIVE_DEVICES_RPC_SCHEMAS) as NativeDeviceMethod[],
);
export function nativeDeviceReadOnly(method: NativeDeviceMethod): boolean {
  return (
    method === "devices.status" ||
    method === "devices.list" ||
    method === "devices.preflight" ||
    method === "devices.control.status" ||
    method === "devices.inspect" ||
    method === "devices.preview.status" ||
    method === "devices.recording.status"
  );
}

/** Original paired-owner lifecycle methods; never part of Native helper Device9 scope. */
export const DEVICE_LIFECYCLE_RPC_SCHEMAS = {
  "devices.setup": {
    params: z.strictObject({ ...sourced, agentAccess: z.boolean() }),
    result: DeviceHostStatusSchema,
  },
  "devices.stop": { params: z.strictObject(sourced), result: DeviceHostStatusSchema },
} as const;
const mobileScope = { projectId: z.string() };
const mobileIdentity = {
  id: z.string(),
  requestId: z.string().optional(),
  includeFrame: z.boolean().optional(),
};
export const DevicePreviewImpactSchema = z.strictObject({
  activeCount: SafeCounterSchema.max(128),
  owned: z
    .array(
      z.strictObject({
        id: z.string(),
        deviceId: z.string(),
        state: z.enum(["queued", "running"]),
      }),
    )
    .max(128),
  otherActiveCount: SafeCounterSchema.max(128),
});
export const MOBILE_DEVICE_PREVIEW_RPC_SCHEMAS = {
  "devices.preview.mobile.start": {
    params: DevicePreviewInputSchema.extend(mobileScope),
    result: DevicePreviewSnapshotSchema,
  },
  "devices.preview.mobile.status": {
    params: z.union([
      z.strictObject({ ...mobileScope, ...mobileIdentity }),
      z.strictObject({
        ...mobileScope,
        ...mobileIdentity,
        id: z.string().optional(),
        requestId: z.string(),
      }),
    ]),
    result: DevicePreviewSnapshotSchema,
  },
  "devices.preview.impact": {
    params: z.strictObject(mobileScope),
    result: DevicePreviewImpactSchema,
  },
} as const;
export type DeviceLifecycleMethod = keyof typeof DEVICE_LIFECYCLE_RPC_SCHEMAS;
export type MobileDevicePreviewMethod = keyof typeof MOBILE_DEVICE_PREVIEW_RPC_SCHEMAS;
export type DevicePreviewImpact = z.infer<typeof DevicePreviewImpactSchema>;
export const DEVICE_LIFECYCLE_METHODS = Object.freeze(
  Object.keys(DEVICE_LIFECYCLE_RPC_SCHEMAS) as DeviceLifecycleMethod[],
);
export const MOBILE_DEVICE_PREVIEW_METHODS = Object.freeze(
  Object.keys(MOBILE_DEVICE_PREVIEW_RPC_SCHEMAS) as MobileDevicePreviewMethod[],
);
export const DEVICE_OWNER_RPC_SCHEMAS = {
  ...NATIVE_DEVICES_RPC_SCHEMAS,
  ...DEVICE_LIFECYCLE_RPC_SCHEMAS,
  ...MOBILE_DEVICE_PREVIEW_RPC_SCHEMAS,
} as const;
export type DeviceOwnerMethod = keyof typeof DEVICE_OWNER_RPC_SCHEMAS;

export function deviceOwnerReadOnly(method: DeviceOwnerMethod): boolean {
  return (
    method === "devices.status" ||
    method === "devices.list" ||
    method === "devices.preflight" ||
    method === "devices.control.status" ||
    method === "devices.inspect" ||
    method === "devices.preview.status" ||
    method === "devices.recording.status" ||
    method === "devices.preview.mobile.status" ||
    method === "devices.preview.impact"
  );
}
