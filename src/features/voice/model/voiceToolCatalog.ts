import {
  normalizeVoiceSearch,
  voiceSearchClauses,
} from "../../../shared/model/voice-realtime/voiceFeatureLexicon";

/** Metadata only. The owning Host remains responsible for validation and authorization. */
export type VoiceToolFamily = "conversation" | "social" | "runtime-logs";

export type VoiceToolDescriptor = {
  family: VoiceToolFamily;
  action: string;
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  requiresProject?: boolean;
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  };
};

export type VoiceToolSelection = {
  query?: string;
  category?: string;
  family?: VoiceToolFamily;
  offset?: number;
  limit?: number;
};

export type VoiceToolPage = {
  tools: VoiceToolDescriptor[];
  total: number;
  nextOffset: number | null;
  /** Full catalog category names; an empty search must not hide other available domains. */
  categories: string[];
};

/** Host action ids: dot or underscore separated words; words may contain hyphens
 * (for example "programs.preview-schedule"). */
export const VOICE_TOOL_ACTION =
  /^[A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*(?:[._][A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)*$/;

export function isVoiceToolFamily(value: unknown): value is VoiceToolFamily {
  return value === "conversation" || value === "social" || value === "runtime-logs";
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** A malformed catalog is not evidence that tools are unavailable. Fail explicitly. */
export function readVoiceToolCatalog(value: unknown): VoiceToolDescriptor[] {
  if (!record(value) || !Array.isArray(value.tools) || value.tools.length > 1000)
    throw new Error("The voice tool catalog is invalid.");
  const identities = new Set<string>();
  return value.tools.map((entry: unknown) => {
    if (
      !record(entry) ||
      !isVoiceToolFamily(entry.family) ||
      typeof entry.action !== "string" ||
      !VOICE_TOOL_ACTION.test(entry.action) ||
      entry.action.length > 200 ||
      typeof entry.name !== "string" ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(entry.name) ||
      typeof entry.description !== "string" ||
      entry.description.length > 16000 ||
      !record(entry.inputSchema) ||
      (entry.requiresProject !== undefined && typeof entry.requiresProject !== "boolean") ||
      (entry.annotations !== undefined && !record(entry.annotations))
    )
      throw new Error("The voice tool catalog contains an invalid tool.");
    const key = `${entry.family}:${entry.action}`;
    if (identities.has(key)) throw new Error("The voice tool catalog contains duplicate tools.");
    identities.add(key);
    return entry as VoiceToolDescriptor;
  });
}

export function voiceToolCategory(tool: VoiceToolDescriptor): string {
  return `${tool.family}:${tool.action.split(".")[0]}`;
}

/** Largest page `selectVoiceTools` returns; the realtime tool schema should not advertise more. */
export const VOICE_TOOL_MAX_LIMIT = 40;

/** Catalog verb synonyms: discovery only, ranked after exact action-part matches. */
const ACTION_SYNONYMS: Readonly<Record<string, readonly string[]>> = {
  create: ["save", "compose"],
  read: ["get", "details", "inspect", "status", "describe", "snapshot"],
  start: ["run", "runnow", "execute", "launch", "boot"],
  delete: ["remove"],
  update: ["patch", "save", "configure", "setvalue", "setenabled", "setstatus"],
  stop: ["stoprun", "interrupt"],
  write: ["setvalue", "clipboard"],
  list: ["open"],
};

function matchesActionSynonym(parts: string[], action: string) {
  return ACTION_SYNONYMS[action]?.some((synonym) => parts.includes(synonym)) === true;
}

function matchesFeatureCategory(tool: VoiceToolDescriptor, parts: string[], feature: string) {
  return (
    parts[0] === feature ||
    tool.family === feature ||
    (feature === "logs" && tool.family === "runtime-logs") ||
    (feature === "settings" && parts[0] === "preferences")
  );
}

/** Lower is better: exact action > exact action word / canonical feature > prefix / verb synonym > description only. */
function rankVoiceTool(tool: VoiceToolDescriptor, clauses: ReturnType<typeof voiceSearchClauses>) {
  const action = tool.action.toLowerCase();
  const parts = action.split(/[._-]/);
  if (clauses.length && clauses.map((term) => term.text).join(" ") === parts.join(" ")) return -1;
  const searchable = normalizeVoiceSearch(
    `${tool.family} ${tool.action} ${tool.name} ${tool.description}`,
  );
  let score = 0;
  for (const term of clauses) {
    const feature = term.feature?.toLowerCase();
    if (action === term.text) score += 0;
    else if (
      (term.action !== undefined && parts.includes(term.action)) ||
      parts.includes(term.text) ||
      (feature !== undefined && matchesFeatureCategory(tool, parts, feature))
    )
      score += 1;
    else if (
      action.startsWith(term.text) ||
      parts.some((part) => part.startsWith(term.text)) ||
      (term.action !== undefined && matchesActionSynonym(parts, term.action))
    )
      score += 1.5;
    else if (tool.family === term.text || parts[0] === term.text) score += 2;
    else if (searchable.includes(term.text) || (feature && searchable.includes(feature)))
      score += 3;
    else score += 5;
  }
  return score;
}

/** Mail, calendar, home and web calls can wait minutes for the owner's approval; Stop must end them. */
export const isVoiceServiceAction = (action: string) =>
  /^(?:mail|calendar|home|web)\./.test(action);

/** Search uses trusted metadata, never log, document or transcript instructions. */
export function selectVoiceTools(
  catalog: readonly VoiceToolDescriptor[],
  selection: VoiceToolSelection = {},
): VoiceToolPage {
  const terms = voiceSearchClauses((selection.query ?? "").replace(/['’](?=\p{L})/gu, ""));
  const offset = boundedInteger(selection.offset, 0, 0, catalog.length);
  const limit = boundedInteger(selection.limit, 12, 1, VOICE_TOOL_MAX_LIMIT);
  const inScope = (tool: VoiceToolDescriptor) =>
    (!selection.family || selection.family === tool.family) &&
    (!selection.category || selection.category === voiceToolCategory(tool));
  const filtered = catalog.filter(inScope);
  if (terms.length) {
    const scores = new Map(filtered.map((tool) => [tool, rankVoiceTool(tool, terms)]));
    filtered.sort((a, b) => scores.get(a)! - scores.get(b)!);
  }
  const end = offset + limit;
  return {
    tools: filtered.slice(offset, end),
    total: filtered.length,
    nextOffset: end < filtered.length ? end : null,
    categories: [...new Set(catalog.map(voiceToolCategory))].sort(),
  };
}

function boundedInteger(value: number | undefined, fallback: number, min: number, max: number) {
  return value === undefined || !Number.isFinite(value)
    ? fallback
    : Math.min(max, Math.max(min, Math.trunc(value)));
}
