import { z } from "zod";

export const VoiceCompanionViewInput = z.strictObject({
  mode: z.enum(["fullscreen", "window", "mini"]),
});

export const voiceCompanionViewTool = {
  name: "workspace.voice.set_view",
  description:
    "Change the current voice companion view without ending the call. Use fullscreen for a requested full screen or when a visual answer clearly benefits from it. Use window to exit full screen or expand Mini to the normal window. Use mini when the owner asks for Mini or to minimize the companion.",
  parameters: z.toJSONSchema(VoiceCompanionViewInput),
};

export const VoiceReplyModeInput = z.strictObject({ mode: z.enum(["silent", "auto", "always"]) });

export const voiceReplyModeTool = {
  name: "workspace.voice.set_reply_mode",
  description:
    "Choose when the voice answers aloud: silent shows replies as text only, auto speaks when it helps, always speaks every reply. The call and the microphone stay as they are.",
  parameters: z.toJSONSchema(VoiceReplyModeInput),
};

export const voiceEndCallTool = {
  name: "workspace.voice.end_call",
  description:
    "Disconnect this voice call only when the owner is addressing the assistant and clearly wants to end the call. Leave background work running.",
  parameters: z.toJSONSchema(z.strictObject({})),
};
