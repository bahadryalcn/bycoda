import { asRecord } from "../../../shared/lib/records";
import {
  BYWIRE_LABEL,
  bywireHasPlanOperators,
  bywireReference,
  isBywireToolName,
} from "../../../shared/model/bycoda-tool-guidance";
import { truncateGraphemes } from "../../../shared/lib/text/truncate";
import {
  retainToolInspection,
  type ToolInspection,
} from "../../../features/sessions/model/toolInspection";
import type {
  ToolFileChange,
  ToolPreview,
  ToolPreviewKind,
  ToolPreviewLine,
} from "../../../features/sessions/model/session";
import {
  BYCODA_ACTION_LABELS,
  bycodaConversationLabel,
  bycodaHubTarget,
  isBycodaHubCall,
} from "../../../shared/model/bycodaConversationLabels";
import { displayPath } from "../../../shared/lib/paths";
import { isWebSearchName, searchSourcesFromText } from "../../../shared/model/searchSources";
import type { HarnessFileChange } from "./types";
import {
  formatShellIntent,
  inferShellIntent,
  rewriteReadableTitle,
  unwrapShellCommand,
} from "./shellIntent";
import { summarizeBykitMcpTool } from "./bykitToolSummary";

export const MAX_PREVIEW_LINES = 6;
export const MAX_LINE_CHARS = 120;

/** Provider naming policy stays explicit while preview input assembly is shared. */
export function createPreviewFromTool(toolKind: (name: string) => string) {
  return (
    name: string,
    input: Record<string, unknown>,
    output?: string,
  ): ToolPreview | undefined => {
    const kind = toolKind(name);
    return extractToolPreview(
      { title: name, name, kind, input, rawInput: input, content: output },
      { title: name, name, kind, rawInput: input },
    );
  };
}

// Keep correlation fields only. Tool arguments and transform bodies must not
// become searchable transcript data when a provider omits its own inspection.
function planInspection(raw: unknown, input: Record<string, unknown>) {
  const args = asRecord(raw);
  const id = args?.id;
  if (typeof id !== "string") return;
  const source = (item: unknown) => {
    const entry = asRecord(item);
    if (typeof entry?.server !== "string" || typeof entry.tool !== "string") return;
    return {
      server: truncateGraphemes(entry.server, 100),
      tool: truncateGraphemes(entry.tool, 200),
      ...(typeof entry.requestId === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(entry.requestId)
        ? { requestId: entry.requestId }
        : {}),
      ...(entry.stream === true ? { stream: true } : {}),
    };
  };
  const plan = (value: unknown) => {
    const sources = asRecord(value)?.sources;
    return {
      sources: Array.isArray(sources) ? sources.slice(0, 8).map(source).filter(Boolean) : [],
    };
  };
  let summary: unknown;
  if (id === "conversation:mcp.execute") summary = { id, input: plan(input) };
  else if (id === "conversation:mcp.workflow" && Array.isArray(input.steps)) {
    const steps = input.steps.slice(0, 10).map((item) => {
      const step = asRecord(item);
      return step?.write ? { write: source(step.write) } : { plan: plan(step?.plan) };
    });
    summary = { id, input: { steps } };
  } else if (
    id === "conversation:mcp.templates" &&
    input.operation === "run" &&
    typeof input.name === "string"
  ) {
    summary = { id, input: { operation: "run", name: truncateGraphemes(input.name, 64) } };
  } else if (
    id.startsWith("external:") &&
    typeof args?.transform === "string" &&
    args.transform.trim()
  ) {
    summary = {
      id,
      input: {},
      transform: true,
      ...(typeof args.requestId === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(args.requestId)
        ? { requestId: args.requestId }
        : {}),
    };
  } else return;
  return retainToolInspection("command", JSON.stringify(summary));
}

export function extractToolPreview(
  update: Record<string, unknown>,
  tool: Record<string, unknown>,
): ToolPreview | undefined {
  const title =
    coerceString(update.title) ??
    coerceString(tool.title) ??
    coerceString(update.name) ??
    coerceString(tool.name);
  const rawKind = (coerceString(update.kind) ?? coerceString(tool.kind) ?? "").toLowerCase();
  if (isToolSearchName(title) || isToolSearchName(rawKind)) return undefined;
  const rawInput =
    update.rawInput ??
    update.raw_input ??
    update.input ??
    update.arguments ??
    tool.rawInput ??
    tool.raw_input ??
    tool.input ??
    tool.arguments;
  const identities = [title, coerceString(update.name), coerceString(tool.name), rawKind];
  const bywire = identities.find((name) => isBywireToolName(name));
  if (bywire) {
    const args = asRecord(rawInput);
    if (!args) return { kind: "read", title: bywire };
    const reads = asRecord(args.reads);
    if (reads || (typeof args.call === "string" && bywireHasPlanOperators(args))) {
      const rawReads = reads ? Object.values(reads).slice(0, 8) : [args.call as string];
      const sources = rawReads.map((read) => ({
        ...(typeof read === "string" ? bywireReference(read) : asRecord(read)),
        requestId: args.requestId,
      }));
      const inspection = planInspection({ id: "conversation:mcp.execute" }, { sources });
      return { kind: "read", title: bywire, ...(inspection ? { inspection } : {}) };
    }
    if (typeof args.call === "string") {
      const ref = bywireReference(args.call);
      if (ref) {
        return {
          kind: "other",
          title: `${ref.server}:${ref.tool}`,
          actionTitle: `${ref.server}: ${ref.tool}`,
        };
      }
    }
    if (args.describe !== undefined)
      return {
        kind: "read",
        title: `${BYWIRE_LABEL} describe`,
        actionTitle: `${BYWIRE_LABEL} describe`,
      };
    const query = coerceString(args.search)?.trim();
    return {
      kind: "search",
      title: `${BYWIRE_LABEL} search`,
      actionTitle: `${BYWIRE_LABEL} search`,
      ...(query ? { query } : {}),
    };
  }
  const bykitSummary = summarizeBykitMcpTool(identities, rawInput);
  if (bykitSummary) {
    return {
      kind: bykitSummary.previewKind,
      title: bykitSummary.title,
      actionTitle: bykitSummary.title,
      ...(bykitSummary.path
        ? { path: bykitSummary.path, fileName: basename(bykitSummary.path) }
        : {}),
      ...(bykitSummary.query ? { query: bykitSummary.query } : {}),
    };
  }
  const hub = identities
    .map((name) => ({ name, target: bycodaHubTarget(name, rawInput) }))
    .find((candidate) => candidate.target);
  if (hub?.target) {
    const { action, tool, input } = hub.target;
    const inspection = planInspection(rawInput, input);
    const model = coerceString(input.model);
    const path = action.startsWith("files.") ? coerceString(input.path) : undefined;
    return {
      kind: /^(files|notes)\.(write|create|update|delete|move|rename|copy)$/.test(action)
        ? "write"
        : /(?:^|\.)(read|list|get|status|inspect|details)$/.test(action)
          ? "read"
          : /(?:^|\.)search(?:Content)?$/.test(action)
            ? "search"
            : "other",
      title: tool,
      ...(inspection ? { inspection } : {}),
      actionTitle: specialToolTitle(hub.name!, rawInput as Record<string, unknown>),
      ...(path ? { path } : {}),
      ...(/^agents\.(delegate|consult)$/.test(action) && model && looksLikeToolPath(model)
        ? { path: model }
        : {}),
    };
  }
  const bycodaTool = bycodaConversationTool(title) ?? bycodaConversationTool(rawKind);
  const inputs = inputRecords(
    update.rawInput ?? update.raw_input ?? update.input,
    tool.rawInput ?? tool.raw_input ?? tool.input,
    update.arguments ?? update.args ?? update.params,
    tool.arguments ?? tool.args ?? tool.params,
    update,
    tool,
  );
  if (bycodaTool) {
    // The prompt and result are prose: only the model ref (`grok:grok-4.6`) is kept, for a failed call's card.
    const model = inputs.map((raw) => coerceString(raw.model)).find(Boolean);
    return model && looksLikeToolPath(model) ? { kind: "read", title, path: model } : undefined;
  }
  const content = update.content ?? tool.content;
  const diff = extractDiff(content);
  const path = extractPath(update, tool, inputs, diff?.path);
  const startLine =
    locationLine(update.locations ?? update.location) ??
    locationLine(tool.locations ?? tool.location) ??
    firstNumber(inputs, "line") ??
    firstNumber(inputs, "offset");
  const kind = previewKind(rawKind, title, !!diff, !!path);
  const query = extractSearchQuery(inputs);

  if (
    kind === "search" ||
    (query && kind !== "write" && rawKind !== "read" && !/^read\b/i.test(title ?? ""))
  ) {
    // A web search that answers in text (Claude Code's WebSearch) carries its pages in that text.
    const sources =
      typeof content === "string" && isWebSearchName(title) ? searchSourcesFromText(content) : [];
    return {
      kind: "search",
      title,
      query,
      ...(sources.length ? { sources } : {}),
    };
  }

  if (kind === "shell") return shellPreview(rawKind, title, update, tool);

  const fileName = path ? basename(path) : undefined;

  if (kind === "write" && diff) {
    if (diff.lines?.length) {
      return {
        kind: "write",
        title,
        path,
        fileName,
        startLine,
        additions: diff.additions,
        deletions: diff.deletions,
        lines: diff.lines,
        ...(diff.patch ? { inspection: retainToolInspection("diff", diff.patch) } : {}),
      };
    }
    if (diff.oldText != null || diff.newText) {
      const built = compactDiff(diff.oldText, diff.newText ?? "");
      return {
        kind: "write",
        title,
        path,
        fileName,
        startLine,
        ...built,
      };
    }
  }

  if (kind === "write") {
    for (const input of inputs) {
      for (const [oldKey, newKey] of [
        ["old_string", "new_string"],
        ["oldText", "newText"],
        ["old_text", "new_text"],
        ["oldString", "newString"],
      ]) {
        const before = input[oldKey];
        const after = input[newKey];
        if (typeof before !== "string" || typeof after !== "string") continue;
        const built = compactDiff(before, after);
        return {
          kind,
          title,
          path,
          fileName,
          ...built,
          // Replacement strings are excerpts, not the file from line one.
          lines: built.lines.map(({ kind, text }) => ({ kind, text })),
        };
      }
      if (
        typeof input.content === "string" &&
        (rawKind === "write" || /^write\b/i.test(title ?? "")) &&
        input !== update &&
        input !== tool
      ) {
        // Write may overwrite an existing file. Without its previous contents
        // these are the written lines, not a claim that every line was added.
        return {
          kind,
          title,
          path,
          fileName,
          contentOnly: true,
          inspection: retainToolInspection("content", input.content),
          lines: textLines(input.content)
            .slice(0, MAX_PREVIEW_LINES)
            .map((text, index) => ({
              number: index + 1,
              kind: "context",
              text: capLine(text),
            })),
        };
      }
    }
  }

  if (!path && kind !== "read" && kind !== "write") return undefined;

  return {
    kind,
    title,
    path,
    fileName,
    startLine,
  };
}

function shellPreview(
  rawKind: string,
  title: string | undefined,
  update: Record<string, unknown>,
  tool: Record<string, unknown>,
): ToolPreview | undefined {
  const command = extractShellCommand(update, tool);
  const execute = isExecuteTool(rawKind, title);
  const inferred = command ? inferShellIntent(command) : undefined;
  if (inferred) {
    const inspection = retainToolInspection("command", command!);
    const previewTitle = inspection.text;
    const inferredPath = inferred.path ? normalizePath(inferred.path) : undefined;
    if (inferred.verb === "Find" && inferred.query) {
      return {
        kind: "shell",
        title: previewTitle,
        path: inferredPath,
        fileName: inferredPath ? basename(inferredPath) : undefined,
        query: inferred.query,
        inspection,
      };
    }
    if (inferredPath) {
      return {
        kind: "shell",
        title: previewTitle,
        path: inferredPath,
        fileName: basename(inferredPath),
        startLine: inferred.startLine,
        inspection,
      };
    }
  }
  if (!execute || !command) return undefined;
  const inspection = retainToolInspection("command", command);
  return {
    kind: "shell",
    title: inspection.text,
    inspection,
  };
}

export function isEditTool(kind?: string, title?: string, preview?: ToolPreview): boolean {
  if (preview?.kind === "write") return true;
  const key = kind?.trim().toLowerCase() ?? "";
  if (["edit", "write", "delete", "move"].includes(key)) return true;
  if (key && key !== "other") return false;
  return /^(edit|write|delete|update)\b/i.test(title?.trim() ?? "");
}

export function isReadTool(kind?: string, title?: string, preview?: ToolPreview): boolean {
  if (preview?.kind === "read") return true;
  const key = kind?.trim().toLowerCase() ?? "";
  if (key === "read") return true;
  if (key && key !== "other") return false;
  return /^read\b/i.test(title?.trim() ?? "");
}

export function isSearchTool(kind?: string, title?: string, preview?: ToolPreview): boolean {
  if (preview?.kind === "search") return true;
  const key = kind?.trim().toLowerCase() ?? "";
  if (key === "search") return true;
  if (key && key !== "other") return false;
  return /^(find|search|grep|glob)\b/i.test(title?.trim() ?? "");
}

export function isFileTool(kind?: string, title?: string, preview?: ToolPreview): boolean {
  return isReadTool(kind, title, preview) || isEditTool(kind, title, preview);
}

export function isExecuteTool(kind?: string, title?: string): boolean {
  const key = kind?.trim().toLowerCase() ?? "";
  if (key === "execute" || key === "shell" || key === "bash" || key === "powershell") return true;
  if (key && key !== "other") return false;
  return /^(bash|shell|powershell|pwsh|run(?:ning)?(?:\s+command)?)\b/i.test(title?.trim() ?? "");
}

/** The argv / script a shell tool is about to run, if the harness sent it. */
export function extractShellCommand(...values: unknown[]): string | undefined {
  for (const raw of inputRecords(...values)) {
    for (const key of ["command", "cmd", "script"]) {
      const found = commandField(raw[key]);
      if (found) return found;
    }
  }
  return undefined;
}

/** The skill a Skill tool is invoking, if the harness sent it. */
export function extractSkillName(...values: unknown[]): string | undefined {
  for (const raw of inputRecords(...values)) {
    for (const key of ["skill", "skill_name", "skillName", "skill_id", "skillId"]) {
      const found = skillNameField(raw[key]);
      if (found) return found;
    }
    const named = skillNameField(raw.name);
    if (named && looksLikeSkillName(named)) return named;
  }
  return undefined;
}

export function isSkillTool(kind?: string, title?: string): boolean {
  const key = kind?.trim().toLowerCase() ?? "";
  if (key === "skill" || key === "skills") return true;
  if (key && key !== "other") return false;
  return /^skill\b/i.test(title?.trim() ?? "");
}

/** Delegation tool names shared by the provider adapters. */
export function isAgentToolName(name: string): boolean {
  const normalized = name.trim().toLowerCase();
  return normalized === "agent" || normalized === "task" || normalized === "subagent";
}

export function isAgentTool(kind?: string, title?: string): boolean {
  const key = kind?.trim().toLowerCase() ?? "";
  if (key === "agent" || key === "task" || key === "subagent") return true;
  if (key && key !== "other") return false;
  return /^(agent|task|subagent)\b/i.test(title?.trim() ?? "");
}

/** Human label for a spawned subagent: the agent's description, else its type. */
export function agentToolTitle(input: Record<string, unknown>, fallback = "Subagent"): string {
  const description = coerceString(input.description)?.trim();
  if (description) return description;
  const task = coerceString(input.task)?.trim();
  if (task) return task;
  const type =
    coerceString(input.subagent_type) ??
    coerceString(input.subagentType) ??
    coerceString(input.agent_type) ??
    coerceString(input.agentType) ??
    coerceString(input.agent);
  if (type) {
    const label = formatAgentType(type);
    return /subagent/i.test(label) ? label : `${label} subagent`;
  }
  if (fallback && !isAgentToolName(fallback) && !isWeakToolTitle(fallback)) {
    return fallback;
  }
  return "Subagent";
}

export function formatAgentType(value: string): string {
  const text = value.trim().replace(/[_-]+/g, " ");
  if (!text) return "Subagent";
  return text.replace(/\b[a-z]/g, (char) => char.toUpperCase());
}

export function extractSearchQuery(value: unknown): string | undefined {
  const keys = [
    "pattern",
    "query",
    "glob",
    "glob_pattern",
    "globPattern",
    "search_term",
    "searchTerm",
    "regex",
  ];
  for (const raw of inputRecords(value)) {
    for (const key of keys) {
      const found = coerceString(raw[key]);
      if (found) return found;
    }
  }
  return undefined;
}

/** `mcp__bycoda-conversation__x` / `bycoda-conversation:x` -> the tool part `x`. */
function bycodaConversationTool(value?: string): string | undefined {
  return value?.trim().match(/^(?:mcp__)?bycoda-conversation(?:__|:)(\w+)$/i)?.[1];
}

/** Claude's deferred-tool loader. Its `query` names tools, never files. */
export function isToolSearchName(value?: string): boolean {
  return value?.trim().toLowerCase() === "toolsearch";
}

function humanToolName(value: string): string {
  const tool = value.trim().replace(/^mcp__[^_]+(?:-[^_]+)*__/, "");
  return tool.replace(/^conversation_/, "").replace(/_/g, " ");
}

/**
 * Titles for tools whose input must not be read as file or search words: the
 * ToolSearch loader and the bycoda conversation tools (a delegate's prompt can
 * start with "Read only ..."). Undefined for every other tool.
 */
function specialToolTitle(name: string, input: Record<string, unknown>): string | undefined {
  if (isToolSearchName(name)) {
    const query = coerceString(input.query)?.trim() ?? "";
    const select = query.match(/^select:(.*)$/i)?.[1];
    if (select !== undefined) {
      const names = select.split(",").map(humanToolName).filter(Boolean);
      return names.length ? `Load tools: ${names.join(", ")}` : "Load tools";
    }
    return query ? `Search tools: ${query}` : "Search tools";
  }
  const hub = bycodaHubTarget(name, input);
  if (hub) {
    const label = specialToolTitle(hub.tool, hub.input);
    return /^agents\.(delegate|consult)$/.test(hub.action)
      ? (label ?? BYCODA_ACTION_LABELS[hub.action])
      : (BYCODA_ACTION_LABELS[hub.action] ?? humanToolName(hub.action.replace(/\./g, "_")));
  }
  if (isBycodaHubCall(name)) return "Run tool";
  const action = bycodaConversationTool(name);
  if (!action) return undefined;
  if (/agents_(delegate|consult)$/.test(action)) {
    for (const key of ["title", "task", "description", "question", "prompt"]) {
      const line = firstLine(coerceString(input[key]));
      if (line) return line;
    }
  }
  return bycodaConversationLabel(`bycoda-conversation:${action}`) ?? humanToolName(action);
}

/** Shared title builder used by Claude, Pi, and OpenCode tool mappers. */
export function titleFromToolInput(
  name: string,
  kind: string,
  input: Record<string, unknown>,
): string {
  const special = specialToolTitle(name, input);
  if (special) return special;
  if (isAgentToolName(name) || isAgentTool(kind)) {
    return agentToolTitle(input, name);
  }
  const preview = extractToolPreview(
    { title: name, name, kind, rawInput: input, input },
    { title: name, name, kind, rawInput: input },
  );
  return (
    composeToolTitle({
      kind,
      title: name,
      command: extractShellCommand(input),
      skill: extractSkillName(input),
      path: preview?.path,
      query: preview?.query,
      previewKind: preview?.kind,
    }) || name
  );
}

export function composeToolTitle(opts: {
  kind?: string;
  title?: string;
  path?: string;
  query?: string;
  command?: string;
  skill?: string;
  previewKind?: ToolPreviewKind;
  cwd?: string;
}): string {
  const kind = opts.kind?.trim().toLowerCase() ?? "";
  const title = opts.title?.trim() ?? "";
  const path = opts.path?.trim();
  const query = opts.query?.trim();
  const previewKind = opts.previewKind;
  const command = opts.command?.trim();
  const skill = formatSkillName(opts.skill);

  if (isAgentTool(kind, title)) {
    const rest = title.replace(/^(agent|task|subagent)\b\s*/i, "").trim();
    if (rest && !isWeakToolTitle(rest)) return rest;
    return "Subagent";
  }

  if (
    isSkillTool(kind, title) ||
    (skill &&
      !isExecuteTool(kind, title) &&
      !isReadTool(kind, title) &&
      !isSearchTool(kind, title) &&
      !isEditTool(kind, title, undefined))
  ) {
    if (skill) return `Skill ${skill}`;
    const rest = title.replace(/^skill\b\s*/i, "").trim();
    if (rest && !isWeakToolTitle(rest)) {
      return `Skill ${formatSkillName(rest) || rest}`;
    }
    return "Skill";
  }

  // Shell rows are one line. The command has to live in the title
  // itself: Codex already does this, Claude/Pi used to label the row "Bash"
  // and hide the argv in detail the activity stack never shows.
  if (previewKind === "shell" || isExecuteTool(kind, title)) {
    const rewritten = rewriteReadableTitle(title, path, query);
    if (rewritten) return rewritten;
    const script = unwrapShellCommand(command || stripExecutePrefix(title));
    const inferred = inferShellIntent(script);
    if (inferred) {
      const inferredPath =
        path || (inferred.path ? displayPath(inferred.path, opts.cwd) : undefined);
      const readable = formatShellIntent(inferred, inferredPath, query);
      if (readable) return readable;
    }
    if (command) return firstLine(script);
    const rest = firstLine(script);
    if (rest && !isWeakToolTitle(rest)) return rest;
    if (title && !isWeakToolTitle(title)) return title;
    return "Shell";
  }

  const bykitSummary = summarizeBykitMcpTool([title], undefined, opts.cwd);
  if (bykitSummary) {
    if (path && bykitSummary.previewKind === "read") return `Read ${path}`;
    if (query && bykitSummary.previewKind === "search") return `Find ${query}`;
    return bykitSummary.title;
  }

  // A title that already names a different action is finished; re-prefixing it
  // with "Read" produces nonsense like "Read List ." when only a stale
  // read-shaped preview is pulling us into the branch below.
  if (!path && /^(list|write|edit|run|delete|move|fetch|diff|query)\s+\S/i.test(title)) {
    return title;
  }

  if (previewKind === "read" || isReadTool(kind, title)) {
    if (path) return `Read ${path}`;
    // \b keeps "Reading" from being sliced into "Read ing".
    const rest = title.replace(/^read(?:ing)?(?:\s+file)?\b\s*/i, "").trim();
    if (rest && !isWeakToolTitle(rest)) {
      const target = /^(?:\/?[A-Za-z]:[\\/]|\/|remote:\/\/)/.test(rest)
        ? displayPath(rest, opts.cwd)
        : rest;
      return `Read ${target}`;
    }
    return "Read";
  }

  if (previewKind === "search" || isSearchTool(kind, title)) {
    const q = query || title.replace(/^(?:find|search|grep|glob)(?:ing)?\b\s*/i, "").trim();
    if (q && !isWeakToolTitle(q)) return `Find ${q}`;
    return "Find";
  }

  return title;
}

export function stubFilePreview(kind?: string, title?: string): ToolPreview {
  const inferred = previewKind(kind ?? "", title, false, false);
  return {
    kind: inferred === "write" ? "write" : "read",
    title,
  };
}

export function isWeakToolTitle(value: string): boolean {
  return /^(tool|shell|bash|powershell|pwsh|execute|command|skill|read|edit|search|find|grep|glob|fetch|other|write|delete|move|think|run|list|working|reading|editing|searching|writing|running|listing|fetching|thinking|deleting|moving|mcp:\s*tool|read file|edit file|write file|run command|ran command|run tool|unnamed)$/i.test(
    value.trim(),
  );
}

export function contextLines(text: string, startLine?: number): ToolPreviewLine[] {
  const raw = text.replace(/\r\n/g, "\n").replace(/\s+$/, "").split("\n");
  const start = Math.max(1, startLine ?? 1);
  const from = Math.min(Math.max(0, start - 1), Math.max(0, raw.length - 1));
  return raw.slice(from, from + MAX_PREVIEW_LINES).map((line, index) => ({
    number: from + index + 1,
    kind: "context" as const,
    text: capLine(line),
  }));
}

export function mergeToolPreview(next?: ToolPreview, prev?: ToolPreview): ToolPreview | undefined {
  if (!next) return prev;
  if (!prev) return next;
  return {
    kind: next.kind || prev.kind,
    title: pickStrong(next.title, prev.title),
    actionTitle: next.actionTitle ?? prev.actionTitle,
    path: next.path || prev.path,
    fileName: next.fileName || prev.fileName,
    startLine: next.startLine ?? prev.startLine,
    additions: next.additions ?? prev.additions,
    deletions: next.deletions ?? prev.deletions,
    contentOnly: next.lines ? next.contentOnly : prev.contentOnly,
    query: next.query || prev.query,
    ...(next.sources || prev.sources ? { sources: next.sources ?? prev.sources } : {}),
    lines:
      next.kind === "read" || next.kind === "search"
        ? undefined
        : next.lines !== undefined
          ? next.lines
          : prev.kind === "read" || prev.kind === "search"
            ? undefined
            : prev.lines,
    output: next.output || prev.output,
    inspection: next.inspection ?? prev.inspection,
  };
}

function pickStrong(next?: string, prev?: string): string | undefined {
  if (next && !isWeakToolTitle(next)) return next;
  if (prev && !isWeakToolTitle(prev)) return prev;
  return next || prev;
}

function previewKind(
  raw: string,
  title: string | undefined,
  hasDiff: boolean,
  hasPath: boolean,
): ToolPreviewKind {
  switch (raw) {
    case "read":
      return "read";
    case "search":
      return "search";
    case "edit":
    case "write":
    case "delete":
    case "move":
      return "write";
    case "execute":
    case "shell":
      return "shell";
    default:
      if (hasDiff) return "write";
      if (/^(edit|write|delete|update)\b/i.test(title ?? "")) return "write";
      if (/^(find|search|grep|glob)\b/i.test(title ?? "")) return "search";
      if (/^read\b/i.test(title ?? "") || hasPath) return "read";
      return "shell";
  }
}

function extractPath(
  update: Record<string, unknown>,
  tool: Record<string, unknown>,
  inputs: Record<string, unknown>[],
  diffPath?: string,
): string | undefined {
  return (
    locationPath(update.locations ?? update.location) ??
    locationPath(tool.locations ?? tool.location) ??
    firstInputPath(inputs) ??
    diffPath ??
    contentPath(update.content ?? tool.content) ??
    findPathInUnknown(update, 0) ??
    findPathInUnknown(tool, 0) ??
    pathFromTitle(coerceString(update.title) ?? coerceString(tool.title))
  );
}

function firstInputPath(inputs: Record<string, unknown>[]): string | undefined {
  for (const raw of inputs) {
    const found = inputPath(raw);
    if (found) return found;
  }
  return undefined;
}

function firstNumber(inputs: Record<string, unknown>[], key: string): number | undefined {
  for (const raw of inputs) {
    const found = numberField(raw, key);
    if (found) return found;
  }
  return undefined;
}

function inputPath(rawInput: Record<string, unknown>): string | undefined {
  const keys = [
    "path",
    "filePath",
    "file_path",
    "targetFile",
    "target_file",
    "relative_workspace_path",
    "relativeWorkspacePath",
    "uri",
    "file",
    "absolutePath",
  ];
  for (const key of keys) {
    const value = coerceString(rawInput[key]);
    if (value && looksLikeToolPath(value)) return normalizePath(value);
  }
  return undefined;
}

function pathFromTitle(title?: string): string | undefined {
  if (!title) return undefined;
  const match = title.match(/^(?:Read|Edit|Write|Delete|Update)\s+(?:file\s+)?(.+)$/i);
  const rest = match?.[1]?.trim();
  if (!rest) return undefined;
  return looksLikeToolPath(rest) ? rest : undefined;
}

function locationPath(locations: unknown): string | undefined {
  const items = Array.isArray(locations) ? locations : locations ? [locations] : [];
  for (const item of items) {
    if (typeof item === "string" && looksLikeToolPath(item)) {
      return normalizePath(item);
    }
    const rec = asRecord(item);
    const path =
      rec &&
      (coerceString(rec.path) ??
        coerceString(rec.filePath) ??
        coerceString(rec.uri) ??
        coerceString(rec.file));
    if (path && looksLikeToolPath(path)) return normalizePath(path);
  }
  return undefined;
}

function locationLine(locations: unknown): number | undefined {
  const items = Array.isArray(locations) ? locations : locations ? [locations] : [];
  for (const item of items) {
    const rec = asRecord(item);
    const line = rec && numberField(rec, "line");
    if (line && line > 0) return line;
  }
  return undefined;
}

function contentPath(content: unknown): string | undefined {
  for (const block of contentBlocks(content)) {
    const path = coerceString(block.path);
    if (path && looksLikeToolPath(path)) return normalizePath(path);
    const change = firstChange(block);
    const changePath = change && coerceString(change.path);
    if (changePath && looksLikeToolPath(changePath)) return normalizePath(changePath);
  }
  return undefined;
}

function extractDiff(content: unknown):
  | {
      path?: string;
      oldText?: string;
      newText?: string;
      lines?: ToolPreviewLine[];
      additions?: number;
      deletions?: number;
      patch?: string;
    }
  | undefined {
  for (const block of contentBlocks(content)) {
    const type = (coerceString(block.type) ?? "").toLowerCase();
    if (type !== "diff") continue;
    const change = firstChange(block);
    const path = coerceString(block.path) ?? (change ? coerceString(change.path) : undefined);
    const patch = asRecord(block.patch);
    const patchText = coerceString(patch?.text) ?? coerceString(block.patch);
    if (patchText && /^(diff --git|@@ )/.test(patchText.trim())) {
      const parsed = parseGitPatch(patchText);
      return {
        path: parsed.path ?? path ?? undefined,
        lines: parsed.lines,
        additions: parsed.additions,
        deletions: parsed.deletions,
        patch: patchText,
      };
    }
    return {
      path: path ?? undefined,
      oldText: textField(block.oldText) ?? textField(block.old_text),
      newText: textField(block.newText) ?? textField(block.new_text),
    };
  }
  return undefined;
}

function firstChange(block: Record<string, unknown>): Record<string, unknown> | null {
  if (!Array.isArray(block.changes) || block.changes.length === 0) return null;
  return asRecord(block.changes[0]);
}

function contentBlocks(content: unknown): Record<string, unknown>[] {
  if (Array.isArray(content)) {
    return content.flatMap((item) => {
      const rec = asRecord(item);
      if (!rec) return [];
      const nested = asRecord(rec.content);
      return nested ? [nested, rec] : [rec];
    });
  }
  const rec = asRecord(content);
  if (!rec) return [];
  const nested = asRecord(rec.content);
  return nested ? [nested, rec] : [rec];
}

/** Persist the paths and counts without retaining the provider's full file contents. */
export function summarizeFileChanges(
  changes: HarnessFileChange[],
  paths: readonly string[] = [],
): ToolFileChange[] {
  const summaries = changes.map(({ path, kind, contents }): ToolFileChange => {
    if (kind === "update") {
      if (!/^@@\s+-\d+(?:,\d+)?\s+\+\d+/m.test(contents)) return { path, status: "modified" };
      const { additions, deletions } = parseGitPatch(contents);
      return { path, status: "modified", counts: { additions, deletions } };
    }
    const lines = textLines(contents).length;
    return {
      path,
      status: kind === "add" ? "added" : "deleted",
      counts: { additions: kind === "add" ? lines : 0, deletions: kind === "delete" ? lines : 0 },
    };
  });
  const known = new Set(changes.map(({ path }) => path));
  for (const path of new Set(paths)) {
    if (!known.has(path)) summaries.push({ path });
  }
  return summaries;
}

function parseGitPatch(text: string): {
  path?: string;
  lines: ToolPreviewLine[];
  additions: number;
  deletions: number;
} {
  const firstHunk = text.search(/^@@\s+-/m);
  const preamble = firstHunk < 0 ? text : text.slice(0, firstHunk);
  const plus = preamble.match(/^\+\+\+\s+(?:b\/)?(.+)$/m);
  const git = preamble.match(/^diff --git\s+\S+\s+(\S+)/m);
  let path = (plus?.[1] ?? git?.[1])?.replace(/^b\//, "").trim();
  if (path === "/dev/null") path = undefined;

  const hunks: ToolPreviewLine[] = [];
  let additions = 0;
  let deletions = 0;
  let newNum = 0;
  let inHunk = false;
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    const header = line.match(/^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)/);
    if (header) {
      newNum = Number(header[2]);
      inHunk = true;
      continue;
    }
    if (line.startsWith("diff ")) inHunk = false;
    if (!inHunk) continue;
    if (line.startsWith("+")) {
      additions += 1;
      hunks.push({ number: newNum, kind: "add", text: line.slice(1) });
      newNum += 1;
    } else if (line.startsWith("-")) {
      deletions += 1;
      hunks.push({ number: newNum, kind: "del", text: line.slice(1) });
    } else if (line.startsWith("\\")) {
      continue;
    } else {
      const body = line.startsWith(" ") ? line.slice(1) : line;
      hunks.push({ number: newNum, kind: "context", text: body });
      newNum += 1;
    }
  }

  const first = hunks.findIndex((line) => line.kind !== "context");
  const start = Math.max(0, first === -1 ? 0 : first - 1);
  return {
    path: path && looksLikePath(path) ? normalizePath(path) : path,
    lines: hunks.slice(start, start + MAX_PREVIEW_LINES).map((line) => ({
      ...line,
      text: capLine(line.text),
    })),
    additions,
    deletions,
  };
}

function compactDiff(
  oldText: string | undefined,
  newText: string,
): { lines: ToolPreviewLine[]; additions: number; deletions: number; inspection: ToolInspection } {
  const oldLines = textLines(oldText ?? "");
  const newLines = textLines(newText);
  const hunks =
    oldText == null || oldText === ""
      ? newLines.map((text, index) => ({
          number: index + 1,
          kind: "add" as const,
          text,
        }))
      : greedyDiff(oldLines, newLines);

  const additions = hunks.filter((line) => line.kind === "add").length;
  const deletions = hunks.filter((line) => line.kind === "del").length;
  const first = hunks.findIndex((line) => line.kind !== "context");
  const start = Math.max(0, first === -1 ? 0 : first - 1);
  return {
    lines: hunks.slice(start, start + MAX_PREVIEW_LINES).map((line) => ({
      ...line,
      text: capLine(line.text),
    })),
    additions,
    deletions,
    inspection: retainToolInspection(
      "diff",
      hunks
        .map((line) => `${line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}${line.text}`)
        .join("\n"),
    ),
  };
}

function textField(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function textLines(text: string): string[] {
  if (!text) return [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function greedyDiff(oldLines: string[], newLines: string[]): ToolPreviewLine[] {
  const out: ToolPreviewLine[] = [];
  let i = 0;
  let j = 0;
  while (i < oldLines.length || j < newLines.length) {
    if (i < oldLines.length && j < newLines.length && oldLines[i] === newLines[j]) {
      out.push({ number: j + 1, kind: "context", text: oldLines[i] });
      i += 1;
      j += 1;
      continue;
    }
    const sync = findSync(oldLines, newLines, i, j, 8);
    if (sync) {
      while (i < sync.i) {
        out.push({ number: i + 1, kind: "del", text: oldLines[i] });
        i += 1;
      }
      while (j < sync.j) {
        out.push({ number: j + 1, kind: "add", text: newLines[j] });
        j += 1;
      }
      continue;
    }
    if (i < oldLines.length) {
      out.push({ number: i + 1, kind: "del", text: oldLines[i] });
      i += 1;
    } else {
      out.push({ number: j + 1, kind: "add", text: newLines[j] });
      j += 1;
    }
  }
  return out;
}

function findSync(
  oldLines: string[],
  newLines: string[],
  i: number,
  j: number,
  window: number,
): { i: number; j: number } | null {
  for (let di = 0; di <= window; di += 1) {
    for (let dj = 0; dj <= window; dj += 1) {
      if (di === 0 && dj === 0) continue;
      const oi = i + di;
      const nj = j + dj;
      if (oi < oldLines.length && nj < newLines.length && oldLines[oi] === newLines[nj]) {
        return { i: oi, j: nj };
      }
    }
  }
  return null;
}

function findPathInUnknown(value: unknown, depth: number): string | undefined {
  if (depth > 4 || value == null) return undefined;
  if (typeof value === "string") {
    const text = value.trim();
    if (!text) return undefined;
    if (text.startsWith("{") || text.startsWith("[")) {
      try {
        return findPathInUnknown(JSON.parse(text), depth + 1);
      } catch {
        return undefined;
      }
    }
    return looksLikeToolPath(text) ? normalizePath(text) : undefined;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findPathInUnknown(item, depth + 1);
      if (found) return found;
    }
    return undefined;
  }
  const rec = asRecord(value);
  if (!rec) return undefined;
  const skip = new Set([
    "toolCallId",
    "tool_call_id",
    "sessionUpdate",
    "status",
    "kind",
    "title",
    "content",
    "text",
    "rawOutput",
    "raw_output",
    "output",
    "result",
    "cwd",
    "workingDirectory",
    "working_directory",
  ]);
  for (const [key, nested] of Object.entries(rec)) {
    if (skip.has(key)) continue;
    const found = findPathInUnknown(nested, depth + 1);
    if (found) return found;
  }
  return undefined;
}

function looksLikeToolPath(value: string): boolean {
  const text = value.trim();
  if (!text || text.length > 400 || /[\n\r]/.test(text)) return false;
  if (isWeakToolTitle(text)) return false;
  if (/^(\/\/|\/\*|\*)/.test(text)) return false;
  if (/^https?:/i.test(text)) return false;
  return looksLikePath(text);
}

function looksLikePath(value: string): boolean {
  const text = value.trim();
  return (
    looksLikeAbsPath(text) ||
    (text.includes("/") && !/^(\/\/|\/\*)/.test(text)) ||
    /\.[a-z0-9]{1,8}$/i.test(text)
  );
}

function looksLikeAbsPath(value: string): boolean {
  const text = value.trim();
  if (text.startsWith("file://")) return true;
  if (/^(\/\/|\/\*)/.test(text)) return false;
  if (text.startsWith("/")) return /\/[^/\s]/.test(text) && text.length < 512;
  return /^[A-Za-z]:[\\/]/.test(text);
}

function capLine(text: string): string {
  if (text.length <= MAX_LINE_CHARS) return text;
  return truncateGraphemes(text, MAX_LINE_CHARS);
}

function normalizePath(path: string): string {
  if (path.startsWith("file://")) {
    try {
      return decodeURIComponent(path.slice("file://".length));
    } catch {
      return path.slice("file://".length);
    }
  }
  return path;
}

function basename(path: string): string {
  const trimmed = path.replace(/[/\\]+$/, "") || path;
  const parts = trimmed.split(/[/\\]/).filter(Boolean);
  return parts[parts.length - 1] ?? trimmed;
}

function parseRecord(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    const text = value.trim();
    if (!text.startsWith("{") && !text.startsWith("[")) return {};
    try {
      return parseRecord(JSON.parse(text));
    } catch {
      return {};
    }
  }
  return asRecord(value) ?? {};
}

/** Flatten the nested argument bags ACP agents stuff under args/input/rawInput. */
function inputRecords(...values: unknown[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const seen = new Set<object>();
  const add = (value: unknown) => {
    if (Array.isArray(value)) {
      for (const item of value) add(item);
      return;
    }
    const rec = parseRecord(value);
    if (Object.keys(rec).length === 0 || seen.has(rec)) return;
    seen.add(rec);
    out.push(rec);
    add(rec.arguments);
    add(rec.args);
    add(rec.params);
    add(rec.input);
    add(rec.rawInput);
    add(rec.raw_input);
  };
  for (const value of values) add(value);
  return out;
}

function commandField(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === "string")) {
    const joined = value.join(" ").trim();
    if (joined) return joined;
  }
  return undefined;
}

function firstLine(value: string | undefined): string {
  const text = value?.trim() ?? "";
  if (!text) return "";
  return text.split(/\r?\n/)[0]?.trim() ?? "";
}

export function stripExecutePrefix(title: string): string {
  return title.replace(/^(?:bash|powershell|pwsh|shell|execute)\s*[:-]\s+/i, "").trim();
}

function skillNameField(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const text = value.trim().replace(/^\/+/, "");
  if (!text || isWeakToolTitle(text) || text.length > 80 || /[\n\r]/.test(text)) {
    return undefined;
  }
  return text;
}

function looksLikeSkillName(value: string): boolean {
  const text = value.trim().replace(/^\/+/, "");
  if (!text) return false;
  if (text.includes("/") || text.includes("\\")) return false;
  if (/\.[a-z0-9]{1,8}$/i.test(text)) return false;
  return /^[a-zA-Z][\w.-]*$/.test(text);
}

function formatSkillName(value: string | undefined): string {
  const text = value?.trim().replace(/^\/+/, "") ?? "";
  return text ? `/${text}` : "";
}

function coerceString(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  const rec = asRecord(value);
  if (!rec) return undefined;
  return (
    coerceString(rec.path) ??
    coerceString(rec.text) ??
    coerceString(rec.uri) ??
    coerceString(rec.value)
  );
}

function numberField(rec: Record<string, unknown>, key: string): number | undefined {
  const value = rec[key];
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    return Number(value.trim());
  }
  return undefined;
}
