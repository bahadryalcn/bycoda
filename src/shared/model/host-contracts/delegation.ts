import { z } from "zod";
import { SessionProviderSchema } from "./session-commands";
import { IMAGE_MODELS_KEY, decodeImageModels, encodeImageModels } from "./image-models";

/**
 * Cross-provider advisor and subagents. The owner picks models from any connected
 * provider; bycoda runs them as child sessions through the `agents.*` tools.
 * The values ride in `Session.modelSettings` under reserved keys and are stripped
 * before any provider sees the settings.
 */
export const CROSS_SUBAGENTS_KEY = "crossSubagents";
export const AUTOMATIC_SUBAGENTS = "auto";
export const CROSS_SUBAGENT_MAX_EFFORT_KEY = "crossSubagentMaxEffort";
export const CROSS_ADVISOR_KEY = "crossAdvisor";
/** Set by the Host on a child session; display linkage only, never authority. */
export const DELEGATION_PARENT_KEY = "delegationParent";
/** Host-owned provider history policy for new delegated sessions. */
export const DELEGATION_PROVIDER_HISTORY_KEY = "delegationProviderHistory";
/**
 * Set by the Host on a child started with `files: false`: a chat-only run in an empty scratch
 * folder, read-only, without provider memory or skill listing. Only ever narrows the child.
 */
export const DELEGATION_CHAT_ONLY_KEY = "delegationChatOnly";
/**
 * Set by the Host on a session that runs one Crew member for an owner `@member` ask
 * (`crews.member.ask`). JSON of `CrewMemberChildSchema`; display only, never authority.
 */
export const CREW_MEMBER_KEY = "crewMember";
/**
 * Set by the Host when it starts a Crew member's session: JSON of the member's tool profile
 * (`CrewToolProfile`). The Host narrows that session's Conversation Tools by it.
 */
export const CREW_TOOLS_KEY = "crewTools";
/**
 * Set by the Host when background work (a task, epic, automation, steward or crew) creates a
 * session. JSON of `BackgroundOwnerSchema`; display only: lists hide the session unless pinned.
 */
export const BACKGROUND_OWNER_KEY = "backgroundOwner";
/**
 * Set by the Host when a conversation starts another one: the starter's session id. Display
 * only. The new conversation is the owner's own, runs on its own and stays in every list.
 */
export const STARTED_BY_KEY = "startedBy";
export const CROSS_DELEGATION_KEYS = [
  CROSS_SUBAGENTS_KEY,
  CROSS_ADVISOR_KEY,
  CROSS_SUBAGENT_MAX_EFFORT_KEY,
] as const;
const RESERVED_KEYS = new Set<string>([
  ...CROSS_DELEGATION_KEYS,
  DELEGATION_PARENT_KEY,
  DELEGATION_PROVIDER_HISTORY_KEY,
  DELEGATION_CHAT_ONLY_KEY,
  CREW_MEMBER_KEY,
  CREW_TOOLS_KEY,
  BACKGROUND_OWNER_KEY,
  STARTED_BY_KEY,
  IMAGE_MODELS_KEY,
]);

export const DELEGATION_LIMITS = {
  /** Room for every model of several accounts per provider; refs stay far below valueBytes. */
  subagentModels: 24,
  runningSubagents: 16,
  /** A subagent's own subagents (grandchildren, the deepest level) running at once. */
  runningNestedSubagents: 4,
  runningAdvisors: 1,
  promptChars: 16_000,
  titleChars: 120,
  resultGraphemes: 12_000,
  waitSeconds: 240,
  /** Encoded setting values above this size are ignored, not parsed. */
  valueBytes: 8_192,
} as const;

/** Reasoning levels from least to most effort, across providers' spellings. */
export const EFFORT_LEVELS = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"];

const EFFORT_LABELS: Record<string, string> = { xhigh: "Extra High", "extra-high": "Extra High" };

/** English name of any level a provider reports, including ones the app has not seen before. */
export function effortLabel(value: string): string {
  const known = EFFORT_LABELS[value.toLowerCase()];
  if (known) return known;
  return value
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

/** Modes that change how the model works instead of only how long it thinks. */
export function isEffortMode(value: string): boolean {
  return /^(?:ultra.*|persistent)$/i.test(value);
}

/** Ceilings are thinking levels; provider-specific disabled/minimal modes are not ceilings. */
export const SUBAGENT_EFFORT_LEVELS = EFFORT_LEVELS.filter(
  (level) => level !== "none" && level !== "minimal",
);

/** Old disabled/minimal ceilings migrate to the lowest supported thinking ceiling. */
export function subagentEffortCeiling(value: string | undefined): string {
  if (value === "none" || value === "minimal") return "low";
  return value && SUBAGENT_EFFORT_LEVELS.includes(value) ? value : "";
}

export const DelegateModelRefSchema = z.strictObject({
  harness: SessionProviderSchema,
  model: z.string().min(1).max(200),
  providerAccountId: z.string().min(1).max(64).optional(),
  /**
   * The owner picked `providerAccountId` itself for a Claude advisor. Without it, the saved
   * account has no effect in a Claude conversation (see `nativeAdvisor`). Defaults and automatic
   * picks never set it.
   */
  accountChosen: z.literal(true).optional(),
});
export type DelegateModelRef = z.infer<typeof DelegateModelRefSchema>;

export const DelegationKindSchema = z.enum(["subagent", "advisor"]);
export type DelegationKind = z.infer<typeof DelegationKindSchema>;

export const DELEGATION_MESSAGES_STREAM = "delegation.messages.stream.v1";
export const DelegationMessageSchema = z.strictObject({
  id: z.string(),
  blockId: z.string().optional(),
  text: z.string().max(20_000),
  sender: z.string(),
  mode: z.enum(["auto", "queue", "steer"]),
  effectiveMode: z.enum(["queue", "steer"]).optional(),
  delivery: z.enum([
    "queued",
    "sending",
    "submitted",
    "accepted",
    "failed",
    "cancelled",
    "unknown",
  ]),
  detail: z.string().optional(),
  createdAt: z.number(),
});
export const DelegationMessagesSchema = z.array(DelegationMessageSchema).max(1000);
export type DelegationMessage = z.infer<typeof DelegationMessageSchema>;

// shortcut: the parent link lives in modelSettings because the native session store
// has no free field; move it to a session column when that schema next changes.
export const DelegationParentSchema = z.strictObject({
  parentSessionId: z.string().min(1).max(128),
  runId: z.string().min(1).max(128),
  kind: DelegationKindSchema,
  model: z.string().min(1).max(200),
  startedAt: z.number().int().nonnegative(),
  /** The child's own current turn id; set once a run exists. */
  childRunId: z.string().min(1).max(128).optional(),
  /** 1 for the first run, +1 for each parent follow-up or reply. */
  round: z.number().int().positive().optional(),
  status: z.enum(["succeeded", "failed", "cancelled"]).optional(),
  error: z.string().max(2000).optional(),
  finishedAt: z.number().int().nonnegative().optional(),
});
export type DelegationParent = z.infer<typeof DelegationParentSchema>;

/** Identity of the library member a session runs; `avatar` is the member's saved avatar choice. */
export const CrewMemberChildSchema = z.strictObject({
  id: z.string().min(1).max(200),
  name: z.string().min(1).max(200),
  handle: z.string().min(1).max(64).optional(),
  avatar: z.record(z.string(), z.unknown()).optional(),
  sourceId: z.string().min(1).max(200).optional(),
  /** Idempotency signature of the ask that created the session. */
  request: z.string().min(1).max(128).optional(),
  /** Host task of the ask; the calling conversation's delegation note names the same id. */
  taskId: z.string().min(1).max(200).optional(),
});
export type CrewMemberChild = z.infer<typeof CrewMemberChildSchema>;
/** The background work that created a session; Activity and the work card still reach it. */
export const BackgroundOwnerSchema = z.strictObject({
  kind: z.enum(["task", "goal", "automation", "steward", "crew"]),
  id: z.string().min(1).max(300),
  role: z.enum(["worker", "reviewer", "planner", "finalReview", "coordinator", "member"]),
});
export type BackgroundOwner = z.infer<typeof BackgroundOwnerSchema>;
export type DelegationCollectionMetadata = {
  delegationParent?: DelegationParent | null;
  /** Set when background work created the session; lists hide it unless pinned. */
  backgroundOwner?: BackgroundOwner;
};

/** Full settings take precedence over a potentially stale collection projection. */
export function sessionDelegationParent(value: unknown): DelegationParent | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  if (record.modelSettings && typeof record.modelSettings === "object") {
    return decodeDelegationParent(
      (record.modelSettings as Record<string, unknown>)[DELEGATION_PARENT_KEY],
    );
  }
  // Most sessions have none; a failed parse builds an error, which lists pay per row.
  if (record.delegationParent == null) return undefined;
  const parsed = DelegationParentSchema.safeParse(record.delegationParent);
  return parsed.success ? parsed.data : undefined;
}

export function isUserConversation(value: unknown): boolean {
  return sessionDelegationParent(value) === undefined;
}

/** Full settings take precedence over a potentially stale collection projection. */
export function sessionBackgroundOwner(value: unknown): BackgroundOwner | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  if (record.modelSettings && typeof record.modelSettings === "object")
    return decodeBackgroundOwner(
      (record.modelSettings as Record<string, unknown>)[BACKGROUND_OWNER_KEY],
    );
  if (record.backgroundOwner == null) return undefined;
  const parsed = BackgroundOwnerSchema.safeParse(record.backgroundOwner);
  return parsed.success ? parsed.data : undefined;
}

/** Settings as the producer asked for them: the Host adds its owner stamp when it creates the session. */
export function withoutBackgroundOwner<T extends Readonly<Record<string, string>> | undefined>(
  settings: T,
): T {
  if (!settings || !(BACKGROUND_OWNER_KEY in settings)) return settings;
  const { [BACKGROUND_OWNER_KEY]: _owner, ...rest } = settings as Record<string, string>;
  return rest as T;
}

/**
 * Whether a conversation belongs in the owner's session lists, search and restored tabs.
 * Delegated children and background-work sessions stay out unless the owner pinned the session
 * or chose to show background sessions. Sessions without an owner stamp (older ones) stay in.
 */
export function isListedConversation(value: unknown, showBackground = false): boolean {
  if (!isUserConversation(value)) return false;
  if (showBackground || sessionBackgroundOwner(value) === undefined) return true;
  return (value as { pinned?: unknown }).pinned === true;
}

function parseJson(value: unknown): unknown {
  if (typeof value !== "string" || !value || value.length > DELEGATION_LIMITS.valueBytes)
    return undefined;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

/** Readable, stable id a model passes back to `agents.delegate`, e.g. `codex:gpt-6.1-sol`. */
export function delegateRefKey(ref: DelegateModelRef): string {
  const base = ref.model.startsWith(`${ref.harness}:`) ? ref.model : `${ref.harness}:${ref.model}`;
  return ref.providerAccountId ? `${base}@${ref.providerAccountId}` : base;
}

/** Decode the selection mode before reading explicit refs. Automatic is resolved
 * against a current catalog by resolveSubagents, never expanded for persistence. */
export function decodeSubagentSelection(
  value: unknown,
): typeof AUTOMATIC_SUBAGENTS | DelegateModelRef[] {
  return value === AUTOMATIC_SUBAGENTS ? AUTOMATIC_SUBAGENTS : decodeSubagents(value);
}

/** Explicit-list decoder. Mode consumers must use decodeSubagentSelection or resolveSubagents. */
export function decodeSubagents(value: unknown): DelegateModelRef[] {
  const parsed = parseJson(value);
  if (!Array.isArray(parsed)) return [];
  const seen = new Set<string>();
  const refs: DelegateModelRef[] = [];
  for (const entry of parsed) {
    const result = DelegateModelRefSchema.safeParse(entry);
    if (!result.success) continue;
    const key = delegateRefKey(result.data);
    if (seen.has(key)) continue;
    seen.add(key);
    refs.push(result.data);
    if (refs.length >= DELEGATION_LIMITS.subagentModels) break;
  }
  return refs;
}

export function encodeSubagents(
  refs: readonly DelegateModelRef[] | typeof AUTOMATIC_SUBAGENTS,
): string | undefined {
  if (refs === AUTOMATIC_SUBAGENTS) return refs;
  const valid = decodeSubagents(JSON.stringify(refs));
  return valid.length ? JSON.stringify(valid) : undefined;
}

export function decodeAdvisor(value: unknown): DelegateModelRef | undefined {
  const result = DelegateModelRefSchema.safeParse(parseJson(value));
  return result.success ? result.data : undefined;
}

/** Whether a Claude advisor runs on whichever account its Claude conversation uses. */
export function advisorFollowsChat(harness: string | undefined, ref: DelegateModelRef): boolean {
  return (
    harness === "claude" &&
    ref.harness === "claude" &&
    !(ref.accountChosen && ref.providerAccountId)
  );
}

/**
 * The advisor a conversation's own provider runs inside its turn. A Claude conversation uses
 * Claude Code's advisor tool for a Claude model on its own account (owner decision 2026-11-17).
 * That tool cannot use another account, so a Claude model whose other account the owner chose
 * (`accountChosen`) runs through the Host (owner decision 2026-12-01), like every other
 * provider's advisor. A saved account nobody chose is ignored here: older menus stored one
 * without using it. `providerAccountId` is unset for the default account.
 */
export function nativeAdvisor(
  harness: string | undefined,
  settings: Readonly<Record<string, string>> | undefined,
  providerAccountId: string | null | undefined,
): DelegateModelRef | undefined {
  if (harness !== "claude") return undefined;
  const advisor = decodeAdvisor(settings?.[CROSS_ADVISOR_KEY]);
  if (!advisor) return undefined;
  return advisorFollowsChat(harness, advisor) ||
    (advisor.harness === "claude" && advisor.providerAccountId === (providerAccountId ?? "default"))
    ? advisor
    : undefined;
}

/**
 * Settings of a conversation that switches from `from` to the provider `to`. Outside Claude a
 * saved advisor account takes effect, so an advisor that followed its Claude conversation keeps
 * the account it really ran on, never a stored one nobody chose.
 */
export function withAdvisorOnSwitch<T extends Readonly<Record<string, string>>>(
  settings: T,
  from: { harness: string; providerAccountId?: string | null },
  to: string,
): T {
  const advisor = decodeAdvisor(settings[CROSS_ADVISOR_KEY]);
  if (!advisor || to === "claude" || !advisorFollowsChat(from.harness, advisor)) return settings;
  return {
    ...settings,
    [CROSS_ADVISOR_KEY]: encodeAdvisor({
      ...advisor,
      providerAccountId: from.providerAccountId ?? "default",
    })!,
  };
}

export function encodeAdvisor(ref: DelegateModelRef | undefined): string | undefined {
  const result = DelegateModelRefSchema.safeParse(ref);
  return result.success ? JSON.stringify(result.data) : undefined;
}

export function decodeDelegationParent(value: unknown): DelegationParent | undefined {
  // Lists decode this per session; skip the failing parse when nothing is stored.
  const json = parseJson(value);
  if (json === undefined) return undefined;
  const result = DelegationParentSchema.safeParse(json);
  return result.success ? result.data : undefined;
}

export function decodeBackgroundOwner(value: unknown): BackgroundOwner | undefined {
  const json = parseJson(value);
  if (json === undefined) return undefined;
  const result = BackgroundOwnerSchema.safeParse(json);
  return result.success ? result.data : undefined;
}

export function decodeCrewMemberChild(value: unknown): CrewMemberChild | undefined {
  const result = CrewMemberChildSchema.safeParse(parseJson(value));
  return result.success ? result.data : undefined;
}

/** Copies the valid reserved keys of `from` into `into`, dropping invalid values. */
export function carryCrossDelegation(
  from: Readonly<Record<string, string>> | undefined,
  into: Record<string, string>,
): Record<string, string> {
  if (!from) return into;
  const subagents =
    from[CROSS_SUBAGENTS_KEY] === AUTOMATIC_SUBAGENTS
      ? AUTOMATIC_SUBAGENTS
      : encodeSubagents(decodeSubagents(from[CROSS_SUBAGENTS_KEY]));
  const ceiling = subagentEffortCeiling(from[CROSS_SUBAGENT_MAX_EFFORT_KEY]);
  if (ceiling) into[CROSS_SUBAGENT_MAX_EFFORT_KEY] = ceiling;
  const advisor = encodeAdvisor(decodeAdvisor(from[CROSS_ADVISOR_KEY]));
  const parent = decodeDelegationParent(from[DELEGATION_PARENT_KEY]);
  if (subagents) into[CROSS_SUBAGENTS_KEY] = subagents;
  else if (from[CROSS_SUBAGENTS_KEY] === "[]") into[CROSS_SUBAGENTS_KEY] = "[]";
  if (advisor) into[CROSS_ADVISOR_KEY] = advisor;
  else if (from[CROSS_ADVISOR_KEY] === "null") into[CROSS_ADVISOR_KEY] = "null";
  if (parent) into[DELEGATION_PARENT_KEY] = JSON.stringify(parent);
  const owner = decodeBackgroundOwner(from[BACKGROUND_OWNER_KEY]);
  if (owner) into[BACKGROUND_OWNER_KEY] = JSON.stringify(owner);
  const starter = from[STARTED_BY_KEY];
  if (starter && starter.length <= 200) into[STARTED_BY_KEY] = starter;
  if (from[DELEGATION_CHAT_ONLY_KEY] === "on") into[DELEGATION_CHAT_ONLY_KEY] = "on";
  const images = encodeImageModels(decodeImageModels(from[IMAGE_MODELS_KEY]));
  if (images) into[IMAGE_MODELS_KEY] = images;
  // A model change must not lift the member's tool restriction.
  const tools = from[CREW_TOOLS_KEY];
  if (tools && tools.length <= DELEGATION_LIMITS.valueBytes) into[CREW_TOOLS_KEY] = tools;
  return into;
}

/** Removes bycoda-owned keys; providers never receive them. */
export function providerModelSettings<T extends Readonly<Record<string, string>> | undefined>(
  settings: T,
): T {
  if (!settings || !Object.keys(settings).some((key) => RESERVED_KEYS.has(key))) return settings;
  return Object.fromEntries(
    Object.entries(settings).filter(([key]) => !RESERVED_KEYS.has(key)),
  ) as T;
}

export function isReservedDelegationKey(key: string): boolean {
  return RESERVED_KEYS.has(key);
}

/**
 * Strips references to removed provider accounts from `crossSubagents` and `crossAdvisor`.
 * Returns the original object reference when nothing changed.
 */
export function pruneDelegationAccounts<T extends Readonly<Record<string, string>>>(
  settings: T | undefined,
  isRemoved: (harness: DelegateModelRef["harness"], providerAccountId: string) => boolean,
): T | undefined {
  if (!settings) return settings;
  let changed = false;
  const next: Record<string, string> = { ...settings };
  const rawAdvisor = settings[CROSS_ADVISOR_KEY];
  if (rawAdvisor !== undefined) {
    const advisor = decodeAdvisor(rawAdvisor);
    if (advisor?.providerAccountId && isRemoved(advisor.harness, advisor.providerAccountId)) {
      delete next[CROSS_ADVISOR_KEY];
      changed = true;
    }
  }
  const rawSubagents = settings[CROSS_SUBAGENTS_KEY];
  if (rawSubagents !== undefined && rawSubagents !== AUTOMATIC_SUBAGENTS) {
    const selection = decodeSubagentSelection(rawSubagents);
    if (selection !== AUTOMATIC_SUBAGENTS && selection.length > 0) {
      const kept = selection.filter(
        (ref) => !(ref.providerAccountId && isRemoved(ref.harness, ref.providerAccountId)),
      );
      if (kept.length !== selection.length) {
        if (kept.length > 0) next[CROSS_SUBAGENTS_KEY] = encodeSubagents(kept)!;
        else delete next[CROSS_SUBAGENTS_KEY];
        changed = true;
      }
    }
  }
  return changed ? (next as T) : settings;
}
