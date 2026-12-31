const name = {
  type: "string",
  minLength: 1,
  maxLength: 128,
  description: "Exact tool name from voice.window.tools.",
};
const input = {
  type: "object",
  additionalProperties: true,
  description: "The tool's input, exactly as its schema from voice.window.tools says.",
};
const use = {
  type: "object",
  properties: { name, input },
  required: ["name", "input"],
  additionalProperties: false,
};

/** What the operator can do in the voice window the owner talks to. See `VoiceWindows`. */
export const voiceWindowTools = {
  "voice.window.tools": {
    type: "object",
    properties: {
      names: {
        type: "array",
        items: name,
        maxItems: 12,
        description: "Read the full input schemas of these. Omit to list what is available.",
      },
    },
    additionalProperties: false,
  },
  "voice.window.read": use,
  "voice.window.call": use,
} as const;
export const voiceWindowReads = ["voice.window.tools", "voice.window.read"] as const;
export const isVoiceWindowAction = (action: string) => Object.hasOwn(voiceWindowTools, action);

const descriptions: Record<keyof typeof voiceWindowTools, string> = {
  "voice.window.tools":
    "During a live voice call on the computer: list what the owner's open bycoda window can show, read or change (sessions, panels, views, usage reports, results, unsent composer drafts and their attachments, choice cards, screen guidance, assistant jobs, reminders and memory).",
  "voice.window.read": "Read something through the owner's open voice window, such as a draft.",
  "voice.window.call":
    "Show or change something in the owner's open voice window. The window keeps its own confirmations.",
};
export const describeVoiceWindowTool = (action: string) =>
  descriptions[action as keyof typeof voiceWindowTools];
