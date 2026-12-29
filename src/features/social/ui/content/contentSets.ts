import type { PostSet, PostSignature } from "../../model/publishingKit";
import type { ContentDraft, PlatformDraft } from "./contentDraft";
import { chooseSignature } from "./contentSignature";

/**
 * The options a set may hold, because the owner saves and picks a set on purpose; a new post
 * starts with fewer (`contentDefaults.ts`). Text the owner types for one post (titles, polls,
 * threads, tags, alt text), publish times and the TikTok consent belong to the post, so a set
 * neither stores nor replaces them.
 */
const SET_FIELDS = {
  youtube: ["privacy", "madeForKids", "containsSyntheticMedia", "format", "categoryId"],
  tiktok: [
    "mediaType",
    "mode",
    "privacy",
    "allowComment",
    "allowDuet",
    "allowStitch",
    "brandContent",
    "brandOrganic",
    "isAigc",
    "autoAddMusic",
  ],
  snapchat: ["target", "locale", "storyTtl"],
  facebook: ["target", "frameRate"],
  instagram: ["format", "collaborators", "locationId", "isAiGenerated"],
  x: ["communityId"],
  reddit: ["subreddit", "flair"],
  pinterest: ["boardId", "boardName"],
} as const satisfies OptionFields;

export type OptionFields = Partial<Record<keyof PlatformDraft, readonly string[]>>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

const isSetValue = (value: unknown) =>
  ["string", "number", "boolean"].includes(typeof value) ||
  (Array.isArray(value) && value.every((item) => typeof item === "string"));

/** Keeps the listed options of one account; anything else, or a malformed value, is dropped. */
export function setOptions(value: unknown, kept: OptionFields = SET_FIELDS): PlatformDraft {
  if (!isRecord(value)) return {};
  const result: Record<string, Record<string, unknown>> = {};
  for (const [platform, fields] of Object.entries(kept)) {
    const options = value[platform];
    if (!isRecord(options)) continue;
    const own = Object.fromEntries(
      fields.flatMap((field) => (isSetValue(options[field]) ? [[field, options[field]]] : [])),
    );
    if (Object.keys(own).length) result[platform] = own;
  }
  return result as PlatformDraft;
}

/** The part of a set that `sets.save` needs from the open draft. */
export function setFromDraft(draft: ContentDraft): Pick<PostSet, "accountIds" | "platform"> {
  return {
    accountIds: [...draft.accountIds],
    platform: Object.fromEntries(
      draft.accountIds.flatMap((id) => {
        const options = setOptions(draft.platform[id]);
        return Object.keys(options).length ? [[id, options]] : [];
      }),
    ),
  };
}

/**
 * Applies a set: its accounts replace the chosen ones and its options are merged over the draft.
 * Its signature replaces the present one. Typed text stays, including the own text of an account
 * the set leaves out.
 */
export function applySet(
  draft: ContentDraft,
  set: Pick<PostSet, "accountIds" | "platform" | "signatureId">,
  known: ReadonlySet<string>,
  signatures: PostSignature[],
): ContentDraft {
  const signature = signatures.find((item) => item.id === set.signatureId);
  const accountIds = set.accountIds.filter((id) => known.has(id));
  const platform = { ...draft.platform };
  for (const id of accountIds) {
    const options = setOptions(set.platform[id]) as Record<string, object>;
    if (!Object.keys(options).length) continue;
    const current = (platform[id] ?? {}) as Record<string, object>;
    const merged: Record<string, object> = { ...current };
    for (const [key, value] of Object.entries(options)) merged[key] = { ...current[key], ...value };
    // The Reddit form reads both fields as text.
    if (merged.reddit) merged.reddit = { subreddit: "", flair: "", ...merged.reddit };
    platform[id] = merged as PlatformDraft;
  }
  return {
    ...draft,
    accountIds,
    platform,
    text: signature ? chooseSignature(draft.text, signatures, signature) : draft.text,
  };
}
