import { projectDisplayNameFrom } from "../../projects/model/projectNames";
import { loadTabGroupLabels } from "../../workspace/public/tabGroups";
import { fuzzyMatch, prepareFuzzyQuery } from "../../../shared/lib/fuzzy";
import { foldSearchText } from "../../../shared/lib/searchFold";

import { sameProjectPath, type RecentProject } from "../../projects/model/recents";
import {
  HARNESSES,
  sessionDisplayTitle,
  type Block,
  type HarnessId,
  type Session,
} from "../../sessions/model/session";
import type { SessionSearchHit, SessionSummary } from "../../sessions/data/sessionStore";
import type { RankedFile } from "../../files/model/fileIndex";
import type { ProjectSearchMatch } from "./search";
import { transcriptBlockText } from "../../sessions/model/transcriptFind";
import { streamingTextUpdate } from "../../sessions/model/stableBlocks";

export type SearchScope = "all" | "conversations" | "files" | "projects";

/** A contextual entry into the shared search surface. Omitted fields retain drafts. */
export type SearchRequest = {
  scope: SearchScope;
  query?: string;
  conversationScope?: "everywhere" | "group" | "project";
};

type ConversationHit = {
  id: string;
  kind: "conversation";
  sessionId: string;
  cwd: string;
  harness: HarnessId;
  title: string;
  updatedAt: number;
  score: number;
  positions: number[];
};

type MessageHit = {
  id: string;
  kind: "message";
  sessionId: string;
  cwd: string;
  harness: HarnessId;
  title: string;
  updatedAt: number;
  blockId: string;
  role: string;
  preview: string;
  positions?: number[];
  score: number;
};

type FileHit = {
  id: string;
  kind: "file";
  path: string;
  relative: string;
  name: string;
  score: number;
  positions: number[];
};

type ContentHit = {
  id: string;
  kind: "content";
  path: string;
  relative: string;
  name: string;
  line: number;
  column: number;
  preview: string;
};

type ProjectHit = {
  id: string;
  kind: "project";
  path: string;
  name: string;
  score: number;
  positions: number[];
};

export type AppSearchHit = ConversationHit | MessageHit | FileHit | ContentHit | ProjectHit;

type GroupedHits = {
  conversations: ConversationHit[];
  messages: MessageHit[];
  files: FileHit[];
  content: ContentHit[];
  projects: ProjectHit[];
};

/** Counts describe loaded eligible hits, never the backend's total population. */
type GroupedHitCounts = Record<
  keyof GroupedHits,
  {
    available: number;
    shown: number;
    omitted: number;
  }
>;

const ALL_LIMITS: Record<keyof GroupedHits, number> = {
  conversations: 8,
  messages: 8,
  files: 10,
  content: 12,
  projects: 6,
};

const SCOPE_LIMITS: Record<SearchScope, Record<keyof GroupedHits, number>> = {
  all: ALL_LIMITS,
  conversations: {
    conversations: 24,
    messages: 24,
    files: 0,
    content: 0,
    projects: 0,
  },
  files: {
    conversations: 0,
    messages: 0,
    files: 40,
    content: 48,
    projects: 0,
  },
  projects: {
    conversations: 0,
    messages: 0,
    files: 0,
    content: 0,
    projects: 24,
  },
};

export function asHarness(value: string): HarnessId {
  return (HARNESSES as string[]).includes(value) ? (value as HarnessId) : "cursor";
}

const MAX_MESSAGE_POSITIONS = 2048;

function foldAligned(text: string): { folded: string; toSource: (index: number) => number } {
  const folded = foldSearchText(text);
  if (folded.length === text.length) {
    return { folded, toSource: (index) => index };
  }
  let out = "";
  const offsets: number[] = [];
  for (let i = 0; i < text.length;) {
    const codePoint = text.codePointAt(i)!;
    const char = String.fromCodePoint(codePoint);
    const piece = foldSearchText(char);
    for (let k = 0; k < piece.length; k++) offsets.push(i);
    out += piece;
    i += char.length;
  }
  offsets.push(text.length);
  return {
    folded: out,
    toSource: (index) => offsets[Math.max(0, Math.min(index, offsets.length - 1))],
  };
}

function foldedMatchPositions(text: string, foldedNeedle: string): number[] {
  if (!foldedNeedle) return [];
  const { folded, toSource } = foldAligned(text);
  const positions: number[] = [];
  for (
    let from = folded.indexOf(foldedNeedle);
    from >= 0 && positions.length < MAX_MESSAGE_POSITIONS;
    from = folded.indexOf(foldedNeedle, from + foldedNeedle.length)
  ) {
    const start = toSource(from);
    const end = toSource(from + foldedNeedle.length);
    for (let i = start; i < end && positions.length < MAX_MESSAGE_POSITIONS; i++) positions.push(i);
  }
  return positions;
}

export function positionsFromRanges(text: string, ranges: readonly [number, number][]): number[] {
  const positions: number[] = [];
  for (const [start, end] of ranges) {
    const from = Math.max(0, start);
    const to = Math.min(text.length, end);
    for (let i = from; i < to && positions.length < MAX_MESSAGE_POSITIONS; i++) positions.push(i);
  }
  return positions;
}

export function snippetAround(text: string, query: string, radius = 42): string {
  const compact = text.replace(/\s+/g, " ").trim();
  const needle = foldSearchText(query.trim());
  if (!compact) return "";
  if (!needle) {
    return compact.length > radius * 2 ? `${compact.slice(0, radius * 2)}…` : compact;
  }
  const { folded, toSource } = foldAligned(compact);
  const index = folded.indexOf(needle);
  if (index < 0) {
    return compact.length > radius * 2 ? `${compact.slice(0, radius * 2)}…` : compact;
  }
  const matchStart = toSource(index);
  const matchEnd = toSource(index + needle.length);
  const start = Math.max(0, matchStart - radius);
  const end = Math.min(compact.length, matchEnd + radius);
  let snippet = compact.slice(start, end).trim();
  if (start > 0) snippet = `…${snippet}`;
  if (end < compact.length) snippet = `${snippet}…`;
  return snippet;
}

// Keep UTF-16 offsets stable when lowercasing Turkish dotted capitals.
function searchLabel(text: string) {
  return text.replace(/İ/g, "i");
}

function labelRank(label: string, needle: string) {
  const value = searchLabel(label).toLowerCase();
  if (value === needle) return 4;
  if (value.startsWith(needle)) return 3;
  return value.includes(needle) ? 2 : 0;
}

export function searchConversationTitles(
  rows: Array<{
    id: string;
    cwd: string;
    harness: HarnessId;
    title: string;
    updatedAt: number;
  }>,
  query: string,
): ConversationHit[] {
  const needle = query.trim();
  if (!needle) return [];
  const folded = searchLabel(needle).toLowerCase();
  const prepared = prepareFuzzyQuery(folded);
  const hits: ConversationHit[] = [];
  for (const row of rows) {
    const title = sessionDisplayTitle(row.title, row.harness);
    const displayHit = fuzzyMatch(prepared, searchLabel(title));
    const rawHit =
      displayHit || title === row.title ? null : fuzzyMatch(prepared, searchLabel(row.title));
    const match = displayHit ?? rawHit;
    if (!match) continue;
    hits.push({
      id: `conversation:${row.id}`,
      kind: "conversation",
      sessionId: row.id,
      cwd: row.cwd,
      harness: row.harness,
      title,
      updatedAt: row.updatedAt,
      score: match.score + recencyBonus(row.updatedAt) + 100 * labelRank(title, folded),
      positions: displayHit ? match.positions : [],
    });
  }
  return hits.sort(byScoreThenRecency);
}

type SearchableSession = {
  id: string;
  cwd: string;
  harness: HarnessId;
  title: string;
  updatedAt: number;
  blocks: Block[];
};
type IndexedMessage = { index: number; block: Block; preview: string; positions: number[] };
type MessageSearchDocument = {
  text: string;
  normalized: string;
  needle?: string;
  preview?: string;
  positions?: number[];
};

/** A search surface owns its index; unchanged history is not parsed per token. */
export class SessionMessageSearch {
  private documents = new WeakMap<Block, MessageSearchDocument>();
  private sessions = new Map<
    string,
    { blocks: Block[]; needle: string; matches: IndexedMessage[] }
  >();

  private match(block: Block, index: number, needle: string): IndexedMessage | undefined {
    if (!isSearchableRole(block.role)) return undefined;
    let document = this.documents.get(block);
    if (!document) {
      const text = transcriptBlockText(block);
      document = { text, normalized: foldSearchText(text) };
      this.documents.set(block, document);
    }
    if (document.needle !== needle) {
      document.needle = needle;
      if (document.normalized.includes(needle)) {
        const preview = snippetAround(document.text, needle);
        document.preview = preview;
        document.positions = foldedMatchPositions(preview, needle);
      } else {
        document.preview = undefined;
        document.positions = undefined;
      }
    }
    return document.preview === undefined
      ? undefined
      : { index, block, preview: document.preview, positions: document.positions ?? [] };
  }

  search(sessions: SearchableSession[], query: string): MessageHit[] {
    const needle = foldSearchText(query.trim());
    if (!needle) {
      this.sessions.clear();
      this.documents = new WeakMap();
      return [];
    }
    const present = new Set(sessions.map((session) => session.id));
    for (const id of this.sessions.keys()) if (!present.has(id)) this.sessions.delete(id);
    const hits: MessageHit[] = [];
    for (const session of sessions) {
      const previous = this.sessions.get(session.id);
      let matches: IndexedMessage[];
      if (previous?.needle === needle && previous.blocks === session.blocks) {
        matches = previous.matches;
      } else {
        const changedIndex =
          previous?.needle === needle
            ? streamingTextUpdate(previous.blocks, session.blocks)
            : undefined;
        if (changedIndex !== undefined && previous) {
          matches = previous.matches.filter((match) => match.index !== changedIndex);
          const changed = this.match(session.blocks[changedIndex], changedIndex, needle);
          if (changed) {
            const position = matches.findIndex((match) => match.index > changedIndex);
            if (position < 0) matches.push(changed);
            else matches.splice(position, 0, changed);
          }
        } else if (previous?.blocks === session.blocks && needle.includes(previous.needle)) {
          // A longer literal can only match blocks containing the previous query.
          matches = [];
          for (const { block, index } of previous.matches) {
            const match = this.match(block, index, needle);
            if (match) matches.push(match);
          }
        } else {
          matches = [];
          for (let index = 0; index < session.blocks.length; index++) {
            const match = this.match(session.blocks[index], index, needle);
            if (match) matches.push(match);
          }
        }
        this.sessions.set(session.id, { blocks: session.blocks, needle, matches });
      }
      const title = sessionDisplayTitle(session.title, session.harness);
      const score = 20 + recencyBonus(session.updatedAt);
      for (const { block, preview, positions } of matches)
        hits.push({
          id: `message:${session.id}:${block.id}`,
          kind: "message",
          sessionId: session.id,
          cwd: session.cwd,
          harness: session.harness,
          title,
          updatedAt: session.updatedAt,
          blockId: block.id,
          role: block.role,
          preview,
          positions,
          score,
        });
    }
    return hits.sort(byScoreThenRecency);
  }
}

export function searchSessionMessages(sessions: SearchableSession[], query: string): MessageHit[] {
  // One-shot callers do not benefit from allocating an index. Mounted search
  // surfaces retain SessionMessageSearch for queries and streamed updates.
  const needle = foldSearchText(query.trim());
  if (!needle) return [];
  const hits: MessageHit[] = [];
  for (const session of sessions) {
    const title = sessionDisplayTitle(session.title, session.harness);
    const score = 20 + recencyBonus(session.updatedAt);
    for (const block of session.blocks) {
      if (!isSearchableRole(block.role)) continue;
      const text = transcriptBlockText(block);
      if (!foldSearchText(text).includes(needle)) continue;
      const preview = snippetAround(text, needle);
      hits.push({
        id: `message:${session.id}:${block.id}`,
        kind: "message",
        sessionId: session.id,
        cwd: session.cwd,
        harness: session.harness,
        title,
        updatedAt: session.updatedAt,
        blockId: block.id,
        role: block.role,
        preview,
        positions: foldedMatchPositions(preview, needle),
        score,
      });
    }
  }
  return hits.sort(byScoreThenRecency);
}

export function searchRecentProjects(
  recents: RecentProject[],
  query: string,
  labels?: Record<string, string>,
): ProjectHit[] {
  const needle = query.trim();
  if (!needle) return [];
  const projectLabels = labels ?? loadTabGroupLabels();
  const folded = searchLabel(needle).toLowerCase();
  const prepared = prepareFuzzyQuery(folded);
  const hits: ProjectHit[] = [];
  for (const recent of recents) {
    const name = projectDisplayNameFrom(recent.path, projectLabels);
    const nameHit = fuzzyMatch(prepared, searchLabel(name));
    const pathHit = nameHit ? null : fuzzyMatch(prepared, searchLabel(recent.path));
    const match = nameHit ?? pathHit;
    if (!match) continue;
    hits.push({
      id: `project:${recent.path}`,
      kind: "project",
      path: recent.path,
      name,
      score: match.score + (nameHit ? 80 + 100 * labelRank(name, folded) : 0),
      positions: nameHit ? match.positions : [],
    });
  }
  return hits.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}

export function hitsFromFileRanks(files: RankedFile[]): FileHit[] {
  return files.map((file) => ({
    id: `file:${file.path}`,
    kind: "file",
    path: file.path,
    relative: file.relative,
    name: file.name,
    score: file.score,
    positions: file.positions,
  }));
}

export function hitsFromContentMatches(matches: ProjectSearchMatch[]): ContentHit[] {
  return matches.map((match) => ({
    id: `content:${match.path}:${match.line}:${match.column}`,
    kind: "content",
    path: match.path,
    relative: match.relative,
    name: match.relative.split("/").pop() ?? match.relative,
    line: match.line,
    column: match.column,
    preview: match.preview.trimEnd(),
  }));
}

export function hitsFromSessionSearch(rows: SessionSearchHit[]): AppSearchHit[] {
  const hits: AppSearchHit[] = [];
  for (const row of rows) {
    const harness = asHarness(row.harness);
    const title = sessionDisplayTitle(row.title, harness);
    if (row.kind === "conversation") {
      hits.push({
        id: `conversation:${row.sessionId}`,
        kind: "conversation",
        sessionId: row.sessionId,
        cwd: row.cwd,
        harness,
        title,
        updatedAt: row.updatedAt,
        score: 10 + recencyBonus(row.updatedAt),
        positions: [],
      });
      continue;
    }
    if (row.kind !== "message" || !row.blockId) continue;
    hits.push({
      id: `message:${row.sessionId}:${row.blockId}`,
      kind: "message",
      sessionId: row.sessionId,
      cwd: row.cwd,
      harness,
      title,
      updatedAt: row.updatedAt,
      blockId: row.blockId,
      role: row.role ?? "assistant",
      preview: row.preview,
      score: 16 + recencyBonus(row.updatedAt),
    });
  }
  return hits;
}

export function conversationRowsFrom(
  history: SessionSummary[],
  sessions: Session[],
): Array<{
  id: string;
  cwd: string;
  harness: HarnessId;
  title: string;
  updatedAt: number;
}> {
  const archivedIds = new Set(history.filter((row) => row.archived).map((row) => row.id));
  const rows = new Map<
    string,
    {
      id: string;
      cwd: string;
      harness: HarnessId;
      title: string;
      updatedAt: number;
    }
  >();
  for (const row of history) {
    if (archivedIds.has(row.id)) continue;
    rows.set(row.id, {
      id: row.id,
      cwd: row.cwd,
      harness: row.harness,
      title: row.title,
      updatedAt: row.updatedAt,
    });
  }
  for (const session of sessions) {
    if (archivedIds.has(session.id)) continue;
    const previous = rows.get(session.id);
    rows.set(session.id, {
      id: session.id,
      cwd: session.cwd,
      harness: session.harness,
      title: session.title,
      updatedAt: previous?.updatedAt ?? liveActivityAt(session),
    });
  }
  return [...rows.values()];
}

/**
 * Stable recency for a live session that has no history row: its latest
 * recorded turn timestamp, or 0 (no recency bonus) when it records none.
 * Never the wall clock, which would rebuild on every call and boost forever.
 */
function liveActivityAt(session: Session): number {
  let latest = Math.max(0, session.backgroundSince ?? 0);
  for (const block of session.blocks)
    latest = Math.max(latest, block.turnStoppedAt ?? 0, block.statusRunningSince ?? 0);
  return latest;
}

export function mergeHits(...lists: AppSearchHit[][]): AppSearchHit[] {
  const byId = new Map<string, AppSearchHit>();
  for (const list of lists) {
    for (const hit of list) {
      const existing = byId.get(hit.id);
      if (!existing) {
        byId.set(hit.id, hit);
        continue;
      }
      const winner = scoreOf(hit) > scoreOf(existing) ? hit : existing;
      const loser = winner === hit ? existing : hit;
      if (
        winner.kind === "message" &&
        loser.kind === "message" &&
        winner.positions === undefined &&
        loser.positions !== undefined &&
        winner.preview === loser.preview
      ) {
        byId.set(hit.id, { ...winner, positions: loser.positions });
      } else {
        byId.set(hit.id, winner);
      }
    }
  }
  return [...byId.values()];
}

export function filterHitsByProject(hits: AppSearchHit[], cwd: string | undefined): AppSearchHit[] {
  if (!cwd || cwd === "~") return hits;
  return hits.filter((hit) => {
    if (hit.kind === "file" || hit.kind === "content") return true;
    if (hit.kind === "project") return sameProjectPath(hit.path, cwd);
    return sameProjectPath(hit.cwd, cwd);
  });
}

export function groupHits(hits: AppSearchHit[], scope: SearchScope): GroupedHits {
  return groupHitsWithCounts(hits, scope).grouped;
}

export function groupHitsWithCounts(
  hits: AppSearchHit[],
  scope: SearchScope,
): {
  grouped: GroupedHits;
  counts: GroupedHitCounts;
  omitted: number;
} {
  const grouped: GroupedHits = {
    conversations: [],
    messages: [],
    files: [],
    content: [],
    projects: [],
  };
  for (const hit of hits) {
    if (hit.kind === "conversation") grouped.conversations.push(hit);
    else if (hit.kind === "message") grouped.messages.push(hit);
    else if (hit.kind === "file") grouped.files.push(hit);
    else if (hit.kind === "content") grouped.content.push(hit);
    else grouped.projects.push(hit);
  }
  grouped.conversations.sort(byScoreThenRecency);
  grouped.messages.sort(byScoreThenRecency);
  grouped.files.sort((a, b) => b.score - a.score || a.relative.localeCompare(b.relative));
  grouped.projects.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));

  const limits = SCOPE_LIMITS[scope];
  const shown: GroupedHits = {
    conversations: grouped.conversations.slice(0, limits.conversations),
    messages:
      scope === "all"
        ? distinctFirst(grouped.messages, (hit) => hit.sessionId, limits.messages)
        : grouped.messages.slice(0, limits.messages),
    files: grouped.files.slice(0, limits.files),
    content:
      scope === "all"
        ? distinctFirst(grouped.content, (hit) => hit.path, limits.content)
        : grouped.content.slice(0, limits.content),
    projects: grouped.projects.slice(0, limits.projects),
  };
  const counts = {} as GroupedHitCounts;
  let omitted = 0;
  for (const category of Object.keys(grouped) as Array<keyof GroupedHits>) {
    const available = limits[category] > 0 ? grouped[category].length : 0;
    const hidden = available - shown[category].length;
    counts[category] = { available, shown: shown[category].length, omitted: hidden };
    omitted += hidden;
  }
  return { grouped: shown, counts, omitted };
}

// A long transcript or generated file should not consume the whole preview.
function distinctFirst<T>(rows: T[], source: (row: T) => string, limit: number) {
  if (rows.length <= limit) return rows;
  const seen = new Set<string>();
  const first: T[] = [];
  const rest: T[] = [];
  for (const row of rows) {
    const key = source(row);
    if (seen.has(key)) {
      if (rest.length < limit) rest.push(row);
    } else {
      seen.add(key);
      first.push(row);
      if (first.length === limit) return first;
    }
  }
  return first.concat(rest.slice(0, limit - first.length));
}

export function flattenGrouped(grouped: GroupedHits, query = ""): AppSearchHit[] {
  const sections: AppSearchHit[][] = [
    grouped.conversations,
    grouped.messages,
    grouped.files,
    grouped.content,
    grouped.projects,
  ];
  if (!query) return sections.flat();
  const needle = searchLabel(query).toLowerCase();
  // Source scores use different scales. Keep each section together and compare
  // only its strongest visible match, preserving source order for ties.
  return sections
    .map((rows) => ({
      rows,
      rank: rows.reduce((best, hit) => {
        if (hit.kind === "message" || hit.kind === "content") return Math.max(best, 1);
        return Math.max(
          best,
          labelRank(hit.kind === "conversation" ? hit.title : hit.name, needle),
        );
      }, 0),
    }))
    .sort((a, b) => b.rank - a.rank)
    .flatMap((section) => section.rows);
}

function isSearchableRole(role: Block["role"]): boolean {
  return (
    role === "user" ||
    role === "assistant" ||
    role === "tool" ||
    role === "tasks" ||
    role === "plan" ||
    role === "image"
  );
}

export function recencyBonus(updatedAt: number): number {
  if (!Number.isFinite(updatedAt) || updatedAt <= 0) return 0;
  const age = Date.now() - updatedAt;
  if (age <= 0) return 24;
  const week = 7 * 24 * 60 * 60 * 1000;
  return Math.max(0, Math.round(24 * (1 - Math.min(age, week) / week)));
}

function scoreOf(hit: AppSearchHit): number {
  if (hit.kind === "content") return 0;
  return hit.score;
}

function byScoreThenRecency<T extends { score: number; updatedAt: number }>(a: T, b: T): number {
  if (b.score !== a.score) return b.score - a.score;
  return b.updatedAt - a.updatedAt;
}
