/** Capability the Host advertises when it can record device screens to MP4. */
export const DEVICES_RECORDING_CAPABILITY = "devices.recording.v1";

const deviceId = {
  type: "string",
  minLength: 1,
  maxLength: 200,
  description: "Booted device ID from devices.list on this Host.",
};
const requestId = {
  type: "string",
  minLength: 1,
  maxLength: 200,
  description: "Unique idempotency key for starting this recording; reuse on retries.",
};
const recordingId = {
  type: "string",
  minLength: 1,
  maxLength: 100,
  description: "Recording ID returned by devices.recording.start.",
};

export const DEVICE_RECORDING_TOOLS = {
  "devices.recording.start": {
    type: "object",
    properties: {
      deviceId,
      requestId,
      maxSeconds: {
        type: "integer",
        minimum: 1,
        maximum: 180,
        description: "Maximum recording duration in seconds (1..180, default 60).",
      },
    },
    required: ["deviceId", "requestId"],
    additionalProperties: false,
  },
  "devices.recording.stop": {
    type: "object",
    properties: { recordingId },
    required: ["recordingId"],
    additionalProperties: false,
  },
  "devices.recording.status": {
    type: "object",
    properties: {
      recordingId: {
        ...recordingId,
        description:
          "Optional recording ID from devices.recording.start; omit for this conversation's latest recording.",
      },
    },
    additionalProperties: false,
  },
} as const;

export type DeviceRecordingTool = keyof typeof DEVICE_RECORDING_TOOLS;
export const isDeviceRecordingTool = (action: string): action is DeviceRecordingTool =>
  Object.hasOwn(DEVICE_RECORDING_TOOLS, action);

export function describeDeviceRecordingTool(action: string) {
  if (action === "devices.recording.start")
    return "Start recording the screen of a booted device on this Host as an MP4 (H.264) video: an iOS simulator on a Mac or an Android emulator or phone. Needs only the deviceId from devices.list and a fresh requestId (the same requestId returns the same recording, so a retry never starts a second one). No control lease is needed and the device is not touched. maxSeconds is 1 to 180, default 60; recording also ends at stop, when the device goes away, or when the Host shuts down. One recording per device at a time. Records this Host only; machineId is not supported. Use it to capture motion, animations and flows that devices.capture cannot show.";
  if (action === "devices.recording.stop")
    return "Stop a device recording and finish its MP4 file. Returns the local path, durationMs and bytes. A recording that already ended returns its result again. Does not need a lease.";
  if (action === "devices.recording.status")
    return "Read a device recording's state (recording, finishing, done or failed), elapsed time, the stop reason, or its final result {path, durationMs, bytes}. Omit recordingId to read this conversation's latest device recording. Read-only; does not start or stop anything.";
}
