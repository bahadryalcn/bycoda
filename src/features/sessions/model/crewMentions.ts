import type { RankedFile } from "../../files";
import {
  CREW_HANDLE_PATTERN,
  type CrewDefinition,
  type SavedCrewAgent,
} from "../../crews/public/handles";
import { ignoredMentionMarkdown } from "../../../shared/lib/text/ignoredMentionMarkdown";
import { isMarkdownBlockquotePosition } from "./quoteDraft";

/** Host capability for `crews.member.ask`; the constant lives here until crews exports one. */
export const HOST_CREW_MEMBER_ASK_CAPABILITY = "crews.member.ask.v1";

/** Reserved `ProjectFile.path` prefixes, like Notes' `note/`, so the file picker can carry these rows. */
export const CREW_MEMBER_MENTION_PREFIX = "crew-member/";
export const CREW_MENTION_PREFIX = "crew/";
export const CREWS_MENTION_SCOPE = "crews:";

const MAX_MEMBER_ROWS = 6;
const MAX_CREW_ROWS = 4;
/** One message delegates to at most this many targets, the one of `/crew` included. */
export const MAX_DELEGATIONS = 5;

/** Library members and saved crews of one project, as the Host listed them. */
export type CrewMentionSource = {
  machineId: string;
  projectId: string;
  agents: readonly SavedCrewAgent[];
  definitions: readonly CrewDefinition[];
  /** The Host can run a member in its own conversation (`crews.member.ask`). */
  memberAsk: boolean;
};

export type CrewMentionTarget = {
  id: string;
  /** What the menu inserts. No other target uses it. */
  token: string;
  name: string;
  /** Every token that can mean this target. One that others share is ambiguous. */
  tokens: readonly string[];
} & ({ kind: "member"; agent: SavedCrewAgent } | { kind: "crew"; definition: CrewDefinition });

/** A picker row: a `ProjectFile`-shaped entry plus the crew data the picker draws. */
export type CrewMentionRow = RankedFile & { crew: CrewMentionTarget };

export function isCrewMentionPath(path: string): boolean {
  return path.startsWith(CREW_MEMBER_MENTION_PREFIX) || path.startsWith(CREW_MENTION_PREFIX);
}

export function crewMentionOf(file: { path: string }): CrewMentionTarget | undefined {
  return (file as Partial<CrewMentionRow>).crew;
}

/** A lowercase `@token` for a name, or undefined when it has no latin letters or digits. */
export function mentionSlug(name: string): string | undefined {
  const slug = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24)
    .replace(/-+$/g, "");
  return CREW_HANDLE_PATTERN.test(slug) ? slug : undefined;
}

/** Four characters that stay the same for one saved id. */
function idSuffix(id: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 0x01000193);
  return ((hash >>> 0) % 36 ** 4).toString(36).padStart(4, "0");
}

/**
 * Every member and crew with the token that names only it. A handle is the member's own token;
 * any other target uses its name's slug. Targets that would share a token get one with a suffix
 * from their id, which always works. A shared slug itself is ambiguous.
 */
export function crewMentionTargets(
  source: Pick<CrewMentionSource, "agents" | "definitions" | "memberAsk">,
): CrewMentionTarget[] {
  const members = source.memberAsk ? source.agents : [];
  const handles = new Set(members.flatMap((agent) => agent.handle ?? []));
  const tokensFor = (id: string, name: string, kind: string, handle?: string): string[] => {
    const slug = handle ?? mentionSlug(name);
    const own = `${(slug ?? kind).slice(0, 19).replace(/-+$/, "")}-${idSuffix(id)}`;
    // A handle is exact, so a name's slug never competes with it.
    return slug && (handle || !handles.has(slug)) ? [slug, own] : [own];
  };
  const named = [
    ...members.map((agent) => ({
      kind: "member" as const,
      id: agent.id,
      name: agent.name,
      agent,
      tokens: tokensFor(agent.id, agent.name, "member", agent.handle),
    })),
    ...source.definitions
      .filter((definition) => definition.agents.length)
      .map((definition) => ({
        kind: "crew" as const,
        id: definition.id,
        name: definition.name,
        definition,
        tokens: tokensFor(definition.id, definition.name, "crew"),
      })),
  ];
  const uses = new Map<string, number>();
  for (const { tokens } of named)
    for (const token of tokens) uses.set(token, (uses.get(token) ?? 0) + 1);
  return named.map((target) => ({
    ...target,
    token:
      target.tokens.find((token) => uses.get(token) === 1) ??
      target.tokens[target.tokens.length - 1]!,
  }));
}

/** Lower is better; undefined means no match. A handle prefix beats a name match. */
function matchTier(target: CrewMentionTarget, needle: string): number | undefined {
  if (target.token.startsWith(needle)) return 0;
  const name = target.name.toLowerCase();
  if (name.split(/[^\p{L}\p{N}]+/u).some((word) => word.startsWith(needle))) return 1;
  if (name.includes(needle) || target.token.includes(needle)) return 2;
  return undefined;
}

function rowFor(target: CrewMentionTarget, needle: string): CrewMentionRow {
  const at = needle ? target.name.toLowerCase().indexOf(needle) : -1;
  return {
    name: target.name,
    path: `${target.kind === "member" ? CREW_MEMBER_MENTION_PREFIX : CREW_MENTION_PREFIX}${target.id}`,
    relative: target.token,
    score: 0,
    positions: at < 0 ? [] : Array.from({ length: needle.length }, (_, i) => at + i),
    crew: target,
  };
}

/** Members first, then crews, each ranked by handle prefix, then name. */
export function rankCrewMentions(source: CrewMentionSource, query: string): CrewMentionRow[] {
  const needle = query.trim().toLowerCase();
  const pick = (kind: CrewMentionTarget["kind"], limit: number) =>
    crewMentionTargets(source)
      .filter((target) => target.kind === kind)
      .flatMap((target) => {
        const tier = needle ? matchTier(target, needle) : 0;
        return tier === undefined ? [] : [{ target, tier }];
      })
      .sort((a, b) => a.tier - b.tier || a.target.name.localeCompare(b.target.name))
      .slice(0, limit)
      .map(({ target }) => rowFor(target, needle));
  return [...pick("member", MAX_MEMBER_ROWS), ...pick("crew", MAX_CREW_ROWS)];
}

/** `@token` at a word start, ended by whitespace or end of text (after trailing punctuation). */
const MENTION =
  /(^|\s)@(crews:|(?!crews:|notes:))([A-Za-z0-9][A-Za-z0-9-]*)(?=[.,;:!?)\]}"']*(?:\s|$))/gi;

export type CrewMentionRefusal = {
  token: string;
  /** `file`: the bare name also means a file or folder. */
  reason: "ambiguous" | "unknown" | "limit" | "file";
  /** For an ambiguous or `file` token: the tokens that name one target each. */
  choices: string[];
};

/**
 * The members and crews a message names, in order and once each, and the mentions that name
 * none or several. Emails, code and quoted text never count. Only `@crews:name` is surely a
 * crew mention, so any other unknown `@name` stays plain text.
 */
export function resolveCrewMentions(
  text: string,
  targets: readonly CrewMentionTarget[],
  {
    ignored = ignoredMentionMarkdown(text),
    first,
    isFile = () => false,
  }: {
    /** Marks each character that names nothing, such as code. */
    ignored?: Uint8Array;
    /** The target of `/crew`. It comes first in `found` and counts toward the limit. */
    first?: CrewMentionTarget;
    /** Whether a bare lowercase name also means a file or folder. `@crews:name` never does. */
    isFile?: (token: string) => boolean;
  } = {},
): { found: CrewMentionTarget[]; refused: CrewMentionRefusal[] } {
  const found = new Map<string, CrewMentionTarget>();
  if (first) found.set(`${first.kind}:${first.id}`, first);
  const refused = new Map<string, CrewMentionRefusal>();
  for (const match of text.matchAll(MENTION)) {
    const start = match.index + (match[1] ?? "").length;
    if (ignored[start] || isMarkdownBlockquotePosition(text, start)) continue;
    const token = match[3]!.toLowerCase();
    const named = targets.filter((target) => target.tokens.includes(token));
    const choices = named.map((entry) => entry.token);
    const [target] = named;
    if (!target) {
      if (match[2]) refused.set(token, { token, reason: "unknown", choices: [] });
    } else if (!match[2] && isFile(token)) {
      refused.set(token, { token, reason: "file", choices });
    } else if (named.length > 1) {
      refused.set(token, { token, reason: "ambiguous", choices });
    } else {
      const key = `${target.kind}:${target.id}`;
      if (found.has(key) || found.size < MAX_DELEGATIONS) found.set(key, target);
      else refused.set(token, { token, reason: "limit", choices: [] });
    }
  }
  const starts = [...found.values()];
  return {
    found: starts,
    // A target that another mention or `/crew` names clearly starts, so its bare name is settled.
    refused: [...refused.values()].filter(
      ({ reason, choices }) =>
        reason !== "file" || !starts.some((target) => choices.includes(target.token)),
    ),
  };
}

/** The line appended for the conversation's agent after a delegation. */
export function delegationNote(
  target: Pick<CrewMentionTarget, "kind" | "token">,
  reference: string | undefined,
): string {
  const member = target.kind === "member";
  const ref = reference ? ` (${member ? "task" : "run"} ${reference})` : "";
  return `Delegated to @${target.token}${ref}; ${member ? "results will appear here." : "the owner can follow, open and stop it on the Work board."}`;
}
