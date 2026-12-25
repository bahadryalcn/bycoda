import { socialBridge } from "./socialBridge";
import { runtimeLogsBridge } from "./runtimeLogsBridge";
import { conversationToolsBridge } from "./conversationToolsBridge";
import type { HarnessId } from "../../../features/sessions/model/session";
import { mcpCliCommand } from "./mcpTransport";
import { bycodaToolGuidance, BYWIRE } from "../../../shared/model/bycoda-tool-guidance";
import { delegationGuidance } from "./delegationGuidance";
import type { HarnessEvent } from "./types";
import { COMPACTION_STATUS_KEY } from "../../../shared/model/compactionStatus";
import { isLeadingSlashCommand, wrapPromptWithInstructions } from "./runtimeContext";
import {
  CROSS_ADVISOR_KEY,
  CROSS_SUBAGENTS_KEY,
  DELEGATION_PARENT_KEY,
  decodeDelegationParent,
} from "../../../shared/model/host-contracts/delegation";

/**
 * Prefix runtime hints for providers without a separate instruction channel.
 * Leading native `/commands` must stay first so no harness treats them as plain chat.
 */
export function withRuntimeHint(_harness: HarnessId, text: string, hint: string): string {
  if (!hint || isLeadingSlashCommand(text)) return text;
  return wrapPromptWithInstructions(hint, text);
}

/** Whether the hint reaches the model on this turn, so it may count as delivered. */
export function turnCarriesRuntimeHint(
  harness: HarnessId,
  text: string,
  sentText: string,
  hint: string,
): boolean {
  if (!hint) return false;
  // Codex carries it in developerInstructions/additionalContext; /goal control turns may never start a model turn.
  if (harness === "codex") return !/^\s*\/goal(?=\s|$)/.test(text);
  return sentText !== text;
}

/** Keep the full value available when a provider starts or replaces its runtime. */
export function prepareRuntimeHint(
  harness: HarnessId,
  text: string,
  pending: string,
  current: string,
) {
  const prefixed = harness === "codex" ? text : withRuntimeHint(harness, text, pending);
  const delivers = turnCarriesRuntimeHint(harness, text, prefixed, pending);
  const launchInstructions =
    (delivers || !pending) &&
    ["codex", "claude", "pi", "omp", "opencode", "antigravity"].includes(harness)
      ? harness === "claude"
        ? current
        : current || undefined
      : undefined;
  return { text: launchInstructions ? text : prefixed, launchInstructions, delivers };
}

/** Successful automatic compaction may drop instructions sent via the user channel. */
export function resetCompactedRuntimeHint(sessionId: string, event: HarnessEvent) {
  if (
    event.type === "context.compacted" ||
    (event.type === "status" &&
      event.key === COMPACTION_STATUS_KEY &&
      event.running === false &&
      event.text)
  )
    forgetRuntimeHint(sessionId);
}

export type RuntimeToolCapabilities = {
  desktop?: boolean;
  browser?: boolean;
  headless?: boolean;
  images?: boolean;
  subagents?: boolean;
  advisor?: boolean;
  externalMcpNames?: readonly string[];
};

const emptyHints = new Map<string, number>();

function rememberNoBridge(key: string) {
  const now = Date.now();
  for (const [id, expires] of emptyHints) if (expires <= now) emptyHints.delete(id);
  if (emptyHints.size >= 256) emptyHints.delete(emptyHints.keys().next().value!);
  emptyHints.set(key, now + 30_000);
}

/** These two transports wire the bycoda bridges directly. ACP peers may decline them. */
function cliFallback(
  harness: HarnessId | undefined,
  groups: string[],
  bridges: Parameters<typeof mcpCliCommand>[0][],
) {
  if (harness === "claude" || harness === "codex") return "";
  // Pi and Oh My Pi run their bash tool through Git Bash on Windows, where `& '…'` is a syntax error.
  const posixShell = harness === "pi" || harness === "omp";
  const commands = [...new Set(bridges.map((bridge) => mcpCliCommand(bridge, posixShell)))];
  return `If MCP is absent, use ${commands.join(" or ")} <group> --help. Groups: ${groups.join(", ")}.`;
}

/** Claude Code defers MCP tools behind ToolSearch; name the exact gateway tools so it loads them directly. */
function claudeDeferredHint(
  harness: HarnessId | undefined,
  role: "owner" | "child" | "advisor",
  groups: { conversation: boolean; social: boolean; runtimeLogs: boolean },
): string {
  if (harness !== "claude") return "";
  const server = groups.conversation
    ? "bycoda-conversation"
    : groups.social
      ? "bycoda-social"
      : groups.runtimeLogs
        ? "bycoda-runtime-logs"
        : "";
  if (!server) return "";
  const bywire = groups.conversation ? BYWIRE : "";
  if (role !== "owner")
    return `ToolSearch: mcp__${server}__conversation_tools_search, _call${bywire && `, ${bywire}`}.`;
  return `ToolSearch: mcp__${server}__conversation_tools_search, mcp__${server}__conversation_tools_call${bywire && `, mcp__${server}__${bywire}`}.`;
}

/** One capability-discovery contract for desktop and headless turns. */
export async function harnessRuntimeHints(
  sessionId: string,
  modelSettings?: Record<string, string>,
  thread?: RuntimeHintThread,
  conversationAvailable = true,
  capabilities?: (role: "owner" | "child") => Promise<RuntimeToolCapabilities>,
): Promise<string> {
  const cacheKey = JSON.stringify([
    sessionId,
    conversationAvailable,
    !!modelSettings?.[DELEGATION_PARENT_KEY],
  ]);
  const selected = modelSettings?.[CROSS_SUBAGENTS_KEY];
  if (
    (!selected || selected === "[]") &&
    !modelSettings?.[CROSS_ADVISOR_KEY] &&
    (emptyHints.get(cacheKey) ?? 0) > Date.now()
  )
    return "";
  emptyHints.delete(cacheKey);
  if (modelSettings?.[DELEGATION_PARENT_KEY]) {
    // A child gets only its own channel; the other bridges are never looked up for it.
    const bridge = conversationAvailable && (await conversationToolsBridge(sessionId));
    if (!bridge) {
      rememberNoBridge(cacheKey);
      return "";
    }
    const selection = modelSettings[CROSS_SUBAGENTS_KEY];
    const advisor =
      decodeDelegationParent(modelSettings[DELEGATION_PARENT_KEY])?.kind === "advisor";
    const available =
      !advisor && selection && selection !== "[]" ? await capabilities?.("child") : undefined;
    return [
      bycodaToolGuidance({ conversation: true }, advisor ? "advisor" : "child"),
      claudeDeferredHint(thread?.harness, advisor ? "advisor" : "child", {
        conversation: true,
        social: false,
        runtimeLogs: false,
      }),
      selection && selection !== "[]" && !advisor && available?.subagents !== false
        ? "Discover selected subagents with conversation:agents.options. Your children cannot delegate."
        : "",
      cliFallback(thread?.harness, ["conversation"], [bridge]),
    ]
      .filter(Boolean)
      .join("\n");
  }
  const [social, logs, conversation] = await Promise.all([
    socialBridge(sessionId),
    runtimeLogsBridge(sessionId),
    conversationAvailable ? conversationToolsBridge(sessionId) : Promise.resolve(null),
  ]);
  const bridges = [conversation, social, logs].filter((bridge) => !!bridge);
  if (!bridges.length) {
    rememberNoBridge(cacheKey);
    return "";
  }
  const available =
    conversation && (selected || modelSettings?.[CROSS_ADVISOR_KEY])
      ? await capabilities?.("owner")
      : undefined;
  return [
    bycodaToolGuidance({ conversation: !!conversation, social: !!social, runtimeLogs: !!logs }),
    claudeDeferredHint(thread?.harness, "owner", {
      conversation: !!conversation,
      social: !!social,
      runtimeLogs: !!logs,
    }),
    conversation ? delegationGuidance(modelSettings, thread, available) : "",
    cliFallback(
      thread?.harness,
      [conversation && "conversation", social && "social", logs && "runtime-logs"].filter(
        (group): group is string => typeof group === "string",
      ),
      bridges,
    ),
  ]
    .filter(Boolean)
    .join("\n");
}

/** Provider thread identity as far as the turn input knows it. */
export type RuntimeHintThread = { harness: HarnessId; providerAccountId?: string };

/**
 * Hints are context, not per-message text: send them once per provider thread
 * and again when the content, provider or account changes (a handoff back to
 * an earlier provider starts a new thread), or bycoda compacts/rewinds it.
 */
const delivered = new Map<string, string>();
const fingerprint = (thread: RuntimeHintThread, hint: string) =>
  `${thread.harness}\0${thread.providerAccountId ?? ""}\0${hint}`;

export function pendingRuntimeHint(
  sessionId: string,
  thread: RuntimeHintThread,
  hint: string,
): string {
  if (!hint) {
    delivered.delete(sessionId);
    return "";
  }
  return delivered.get(sessionId) !== fingerprint(thread, hint) ? hint : "";
}

export function markRuntimeHintDelivered(
  sessionId: string,
  thread: RuntimeHintThread,
  hint: string,
) {
  if (hint) delivered.set(sessionId, fingerprint(thread, hint));
}

export function forgetRuntimeHint(sessionId: string) {
  delivered.delete(sessionId);
  delivered.delete(`${sessionId}\0owner`);
  for (const available of [true, false])
    for (const delegated of [true, false])
      emptyHints.delete(JSON.stringify([sessionId, available, delegated]));
}
