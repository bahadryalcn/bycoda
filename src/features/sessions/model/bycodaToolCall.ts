import type { t as translate } from "../../../shared/i18n/core";
import { PRODUCT_IDENTITY } from "../../../shared/lib/productIdentity";
import {
  BYCODA_ACTION_LABELS as ACTION_LABELS,
  isBycodaHubCall,
} from "../../../shared/model/bycodaConversationLabels";
import type { Block } from "./session";

type AgentWait = { runIds: string[]; timeoutSeconds?: number };
const waits = new WeakMap<Block, AgentWait | null>();

/** Claude and Pi retain the request in detail until the result replaces it. */
export function pendingAgentWait(block: Block): AgentWait | undefined {
  const tool = block.tool;
  if (
    block.role !== "tool" ||
    block.approval ||
    !tool ||
    !/^(pending|running|in_progress)$/i.test(tool.status ?? "")
  )
    return;
  if (!waits.has(block)) waits.set(block, parseAgentWait(tool.detail ?? "") ?? null);
  return waits.get(block) ?? undefined;
}

function parseAgentWait(detail: string): AgentWait | undefined {
  const match =
    /^((?:mcp__)?bycoda[-_]conversation(?:__|:)conversation_(?:tools_call|agents_wait)):\s*(\{[\s\S]*\})\s*$/.exec(
      detail,
    );
  if (!match) return;
  try {
    const args = JSON.parse(match[2]);
    const hub = isBycodaHubCall(match[1]);
    if (hub && args.id !== "conversation:agents.wait") return;
    const input = hub ? args.input : args;
    const ids: unknown = input?.runIds;
    if (
      !Array.isArray(ids) ||
      !ids.length ||
      !ids.every((id) => typeof id === "string" && id.trim())
    )
      return;
    const seconds = input.timeoutSeconds;
    return {
      runIds: [...new Set<string>(ids)],
      timeoutSeconds:
        typeof seconds === "number" && Number.isSafeInteger(seconds) && seconds > 0
          ? seconds
          : undefined,
    };
  } catch {
    // A clipped request cannot establish which children are covered.
    return;
  }
}

export type BycodaToolCall = {
  action: string;
  label: string;
  command: string;
};

/** Delegation results can place, hide or replace transcript cards as their output arrives. */
export function delegationToolKind(
  block: Block,
): "delegate" | "wait" | "reply" | "consult" | undefined {
  if (block.role !== "tool") return undefined;
  // The title may be the delegated task; the kind and preview keep the tool's own name.
  for (const value of [
    block.tool?.title,
    block.tool?.kind,
    block.tool?.preview?.title,
    block.text,
  ]) {
    const kind = value
      ?.trim()
      .match(/(?:^|[:_.])agents[_.](delegate|wait|reply|consult)$/i)?.[1]
      .toLowerCase();
    if (kind === "delegate" || kind === "wait" || kind === "reply" || kind === "consult")
      return kind;
  }
  return undefined;
}

/** Conservatively parse one shell invocation; compound commands use the shell row. */
function shellWords(command: string): string[] | undefined {
  const words: string[] = [];
  let word = "";
  let started = false;
  let quote: "'" | '"' | null = null;
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index];
    if (quote === "'") {
      if (char === "'") quote = null;
      else word += char;
      continue;
    }
    if (char === "'" && !quote) {
      quote = "'";
      started = true;
      continue;
    }
    if (char === '"') {
      quote = quote === '"' ? null : '"';
      started = true;
      continue;
    }
    if (char === "\\") {
      const next = command[index + 1];
      if (!next) return undefined;
      // Preserve ordinary path separators, including quoted Windows paths.
      if (
        (quote === '"' && !/[\\"$`]/.test(next)) ||
        (!quote && !/[\s'"\\;&|<>()[\]{}$`#]/.test(next))
      ) {
        word += char;
      } else {
        word += next;
        index += 1;
      }
      started = true;
      continue;
    }
    if (char === "$" || char === "`") return undefined;
    if (!quote && /[\r\n;&|<>()[\]{}#]/.test(char)) return undefined;
    if (!quote && /\s/.test(char)) {
      if (started) words.push(word);
      word = "";
      started = false;
      continue;
    }
    word += char;
    started = true;
  }
  if (quote) return undefined;
  if (started) words.push(word);
  return words;
}

/** Recognize the actual app CLI command, not a mention of it in prose/output. */
export function bycodaToolCall(block: Block): BycodaToolCall | undefined {
  if (block.role !== "tool" && block.role !== "approval") return undefined;
  // A shell preview retains the original command when the display title was
  // simplified. Never accept a shorter title in place of that command.
  const candidate =
    (block.tool?.preview?.kind === "shell" ? block.tool.preview.title : undefined) ??
    block.tool?.title ??
    block.text;
  const command = candidate?.trim().replace(/^Run(?:ning)?\s+command:\s*/i, "");
  if (!command) return undefined;
  const words = shellWords(command);
  if (!words || !/(?:^|[/\\])bycoda(?:\.exe)?$/i.test(words[0] ?? "")) return undefined;
  if (words[1] !== "app") return undefined;
  const action = words[2] ?? "--help";
  if (action === "--help" || action === "help" || action === "-h") {
    return words.length > 3 ? undefined : { action: "--help", label: "View CLI commands", command };
  }
  if (!Object.prototype.hasOwnProperty.call(ACTION_LABELS, action)) return undefined;
  for (let index = 3; index < words.length; index += 2) {
    if (!["--json", "--input", "--request-id"].includes(words[index]) || !words[index + 1])
      return undefined;
  }
  return { action, label: ACTION_LABELS[action], command };
}

/** A group of only Bycoda calls can be named for the app, not the shell. */
export function bycodaWorkSummary(
  steps: Block[],
  live: boolean,
  t: typeof translate,
): string | undefined {
  if (steps.some((block) => block.interjection || block.role === "system")) {
    return undefined;
  }
  const calls = steps.filter((block) => block.role === "tool" || block.role === "approval");
  if (calls.length === 0 || calls.some((block) => !bycodaToolCall(block))) {
    return undefined;
  }
  return live
    ? t("Using {p0}", { p0: PRODUCT_IDENTITY.displayName })
    : t("Used {p0}", { p0: PRODUCT_IDENTITY.displayName });
}
