/**
 * The assistant's avatar is one profile string (max 200 characters): `preset:<id>` for a bundled
 * portrait, `image:<uuid>` for an AI-generated portrait stored by the Host, any other text for an
 * emoji or initials, or empty for the default portrait.
 */
export const ASSISTANT_AVATAR_PRESETS = [
  { id: "orb" },
  { id: "robot" },
  { id: "owl" },
  { id: "fox" },
  { id: "spark" },
  { id: "wave" },
  { id: "character" },
  { id: "cat" },
] as const;

export type AssistantAvatarPresetId = (typeof ASSISTANT_AVATAR_PRESETS)[number]["id"];

export const DEFAULT_ASSISTANT_AVATAR: AssistantAvatarPresetId = "orb";
const PREFIX = "preset:";
const GENERATED_PREFIX = "image:";
const GENERATED_ID = /^[0-9a-f-]{36}$/;

export const assistantAvatarGeneratedValue = (id: string) => `${GENERATED_PREFIX}${id}`;

export const assistantAvatarPresetValue = (id: AssistantAvatarPresetId) => `${PREFIX}${id}`;

/** True when the owner explicitly chose an avatar (generated portrait, custom emoji/initials, or non-default preset). */
export function hasCustomAssistantAvatar(value: string | undefined | null): boolean {
  const text = value?.trim() ?? "";
  return Boolean(text) && text !== assistantAvatarPresetValue(DEFAULT_ASSISTANT_AVATAR);
}

export const assistantAvatarImageUrl = (id: AssistantAvatarPresetId) =>
  `/assistant/avatars/${id}.webp`;

export type AssistantAvatarView =
  | { kind: "image"; id: AssistantAvatarPresetId; src: string }
  | { kind: "generated"; id: string }
  | { kind: "text"; text: string };

/**
 * What to draw for a stored avatar value. Empty and unknown presets (an avatar chosen in a newer
 * build) fall back to the default portrait, so the header never shows a raw `preset:` string. A
 * generated avatar carries its Host id; a malformed id falls back like an unknown preset.
 */
export function assistantAvatarView(value: string | undefined | null): AssistantAvatarView {
  const text = value?.trim() ?? "";
  if (text.startsWith(GENERATED_PREFIX)) {
    const id = text.slice(GENERATED_PREFIX.length);
    if (GENERATED_ID.test(id)) return { kind: "generated", id };
    return {
      kind: "image",
      id: DEFAULT_ASSISTANT_AVATAR,
      src: assistantAvatarImageUrl(DEFAULT_ASSISTANT_AVATAR),
    };
  }
  if (text && !text.startsWith(PREFIX)) return { kind: "text", text };
  const requested = text.slice(PREFIX.length);
  const preset =
    ASSISTANT_AVATAR_PRESETS.find((item) => item.id === requested)?.id ?? DEFAULT_ASSISTANT_AVATAR;
  return { kind: "image", id: preset, src: assistantAvatarImageUrl(preset) };
}
