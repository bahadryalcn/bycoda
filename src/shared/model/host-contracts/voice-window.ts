import { z } from "zod";

/**
 * The open voice window of the computer the owner talks at. The operator works on the Host; what
 * only this window can do (show a session, read an unsent draft, put up a choice card) it asks for
 * here. The window long-polls, so nothing reaches a window that is not in a live call.
 */
export const VOICE_WINDOW_WAIT_MS = 20_000;
/** A window that did not ask for longer than this is gone. */
export const VOICE_WINDOW_STALE_MS = 35_000;
export const VOICE_WINDOW_MAX_OUTPUT = 48_000;
/** Base64 characters of one picture. It must fit into one 1 MiB message with the answer beside it. */
export const VOICE_WINDOW_MAX_IMAGE = 700_000;

const id = z.string().min(1).max(200);
const seq = z.number().int().nonnegative();
const toolSchema = z.strictObject({
  name: z.string().min(1).max(128),
  description: z.string().min(1).max(4_000),
  /** JSON schema of the input, as JSON. */
  inputSchema: z.string().min(2).max(16_000),
  /** It only reads what the window shows, so it never counts as a change. */
  readOnly: z.boolean(),
});
export type VoiceWindowTool = z.infer<typeof toolSchema>;
const imageSchema = z.strictObject({
  mimeType: z.enum(["image/png", "image/jpeg"]),
  /** Base64. */
  data: z.string().min(1).max(VOICE_WINDOW_MAX_IMAGE),
});
export type VoiceWindowImage = z.infer<typeof imageSchema>;

export const VoiceWindowRequestSchema = z.discriminatedUnion("op", [
  z.strictObject({
    op: z.literal("voice.window.next"),
    threadId: id,
    windowId: id,
    /** The last `seq` this window handled; everything after it is sent again. */
    after: seq,
    /** What this window offers now. Omitted while it has not changed. */
    tools: z.array(toolSchema).max(100).optional(),
  }),
  z.strictObject({
    op: z.literal("voice.window.reply"),
    threadId: id,
    windowId: id,
    callId: id,
    /** The window asked the owner; their answer sets the pace now. */
    waitsForOwner: z.literal(true).optional(),
    /** The finished result as JSON. */
    output: z.string().max(VOICE_WINDOW_MAX_OUTPUT).optional(),
    /** The picture this result is about. Only the next step of the model looks at it. */
    image: imageSchema.optional(),
    /** Folders of the projects this result tells about. */
    projectPaths: z.array(z.string().min(1).max(4096)).max(1000).optional(),
  }),
  z.strictObject({ op: z.literal("voice.window.close"), threadId: id, windowId: id }),
]);
export type VoiceWindowRequest = z.infer<typeof VoiceWindowRequestSchema>;

export const VoiceWindowItemSchema = z.discriminatedUnion("type", [
  /** The catalog action that starts now; never model text. */
  z.strictObject({ type: z.literal("step"), seq, taskId: id, action: z.string().max(200) }),
  /** The request now waits for the owner's approval on this computer. */
  z.strictObject({ type: z.literal("waiting_owner"), seq, taskId: id }),
  z.strictObject({
    type: z.literal("call"),
    seq,
    callId: id,
    name: z.string().max(128),
    /** The input as JSON. */
    input: z.string().max(VOICE_WINDOW_MAX_OUTPUT),
    /** The model that asks can look at a picture. */
    images: z.literal(true).optional(),
  }),
  /** Nobody waits for this call any more. */
  z.strictObject({ type: z.literal("cancel"), seq, callId: id }),
]);
export type VoiceWindowItem = z.infer<typeof VoiceWindowItemSchema>;
export const VoiceWindowResponseSchema = z.strictObject({
  items: z.array(VoiceWindowItemSchema).max(200),
});
