import { HARNESS_TITLE } from "../../../shared/model/harnessIdentity";
import type { AgentModel } from "../../../shared/model/agentModel";
import type { HarnessId } from "../../../shared/model/harnessIdentity";
import {
  DECISION_ASSIST_MAX_CHOICES,
  prepareDecisionAssistState,
  type DecisionAssistDraft,
} from "./decisionAssistTypes";

function toAsciiChoiceId(prefix: string, raw: string, index: number, used: Set<string>): string {
  const slug = raw
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
  const base = slug ? `${prefix}_${slug}` : `${prefix}_${index}`;
  let candidate = base.slice(0, 64);
  let suffix = 2;
  while (used.has(candidate)) {
    const tag = `_${suffix}`;
    candidate = `${base.slice(0, 64 - tag.length)}${tag}`;
    suffix += 1;
  }
  used.add(candidate);
  return candidate;
}

function finalizeDraft<T = undefined>(
  kind: DecisionAssistDraft["kind"],
  lines: string[],
  choices: Record<string, string>,
  choiceMeta?: DecisionAssistDraft["choiceMeta"],
  snapshot?: T,
): DecisionAssistDraft<T> {
  const prepared = prepareDecisionAssistState(lines.filter(Boolean).join("\n"));
  return {
    kind,
    state: prepared.state,
    choices,
    ...(choiceMeta ? { choiceMeta } : {}),
    ...(snapshot !== undefined ? { snapshot } : {}),
    ...(prepared.redactedCount > 0 ? { redactedCount: prepared.redactedCount } : {}),
    ...(prepared.truncated ? { truncated: true } : {}),
  };
}

export type AssistContextUsage = {
  used: number;
  window?: number;
};

export type AssistSessionUsage = {
  costUsd: number;
};

export type AssistBlock = {
  role: string;
  text: string;
  draft?: boolean;
  internal?: boolean;
  tool?: {
    title?: string;
    kind?: string;
    status?: string;
    detail?: string;
    preview?: {
      path?: string;
      query?: string;
    };
    fileChanges?: readonly { path: string }[];
  };
};

export type AssistMcpCandidate = {
  provider: string;
  name: string;
  label?: string;
  scope: string;
};

export type AssistNotificationHistoryItem = {
  key: string;
  sessionId: string;
  cwd: string;
  target?: string;
  title: string;
  label: string;
  kind: string;
  read?: boolean;
};

export type AssistTaskCriterion = {
  criterion: string;
  verdict: string;
  evidence?: readonly string[];
};

export type AssistTaskInput = {
  id: string;
  title: string;
  status: string;
  deliveryNote?: string;
  verification?: {
    command?: { exitCode: number | null; timedOut: boolean };
    review?: { verdict: string; note: string };
  };
  resolved?: unknown;
  reviewNotes?: readonly { resolved?: boolean; resolvedAt?: number }[];
};

export type AssistGitFile = {
  relative: string;
  status: string;
  staged: boolean;
  additions?: number;
  deletions?: number;
};

/**
 * Builds a cost-aware model selection draft (`kind: "model"`) from real composer models and session context.
 */
export function buildModelAssistDraft<T extends AgentModel & { accountId?: string } = AgentModel>({
  currentHarness,
  currentModelId,
  models,
  draftText,
  contextUsage,
  sessionUsage,
}: {
  currentHarness: HarnessId;
  currentModelId: string;
  models: readonly T[];
  draftText?: string;
  contextUsage?: AssistContextUsage;
  sessionUsage?: AssistSessionUsage;
}): { draft: DecisionAssistDraft<Record<string, T>>; targets: Record<string, T> } {
  const used = new Set<string>();
  const choices: Record<string, string> = {};
  const choiceMeta: Record<string, { label: string; detail?: string }> = {};
  const targets: Record<string, T> = {};

  const ordered = [
    ...models.filter((item) => item.harness === currentHarness && item.id === currentModelId),
    ...models.filter((item) => !(item.harness === currentHarness && item.id === currentModelId)),
  ].slice(0, DECISION_ASSIST_MAX_CHOICES);

  for (let index = 0; index < ordered.length; index += 1) {
    const item = ordered[index];
    const keySeed = item.accountId
      ? `${item.harness}_${item.id}_${item.accountId}`
      : `${item.harness}_${item.id}`;
    const id = toAsciiChoiceId("model", keySeed, index, used);
    const providerLabel = HARNESS_TITLE[item.harness] ?? item.harness;
    const label = `${providerLabel} / ${item.name}`;
    const details = [
      item.id,
      item.provider?.name,
      item.free ? "free" : undefined,
      item.contextWindow ? `${Math.round(item.contextWindow / 1000)}k ctx` : undefined,
    ].filter(Boolean);
    choices[id] = `${label} (${details.join(" · ")})`;
    choiceMeta[id] = { label, detail: details.join(", ") };
    targets[id] = item;
  }

  const lines = [
    `Current model: ${HARNESS_TITLE[currentHarness] ?? currentHarness} / ${currentModelId}`,
    contextUsage
      ? `Context usage: ${contextUsage.used}${contextUsage.window ? ` / ${contextUsage.window}` : ""} tokens`
      : undefined,
    sessionUsage ? `Session cost so far (USD): ${sessionUsage.costUsd.toFixed(4)}` : undefined,
    draftText?.trim()
      ? `Draft prompt (${draftText.trim().length} chars): ${draftText.trim().slice(0, 1200)}`
      : "Draft prompt: (empty)",
  ].filter((line): line is string => Boolean(line));

  return {
    draft: finalizeDraft("model", lines, choices, choiceMeta, targets),
    targets,
  };
}

/**
 * Builds a new-vs-existing session decision draft (`kind: "session"`).
 */
export function buildSessionAssistDraft({
  sessionTitle,
  harness,
  model,
  blocks,
  draftText,
  contextUsage,
  canCompact,
  labels,
}: {
  sessionTitle?: string;
  harness: HarnessId;
  model: string;
  blocks: readonly AssistBlock[];
  draftText?: string;
  contextUsage?: AssistContextUsage;
  canCompact?: boolean;
  labels: {
    continueExisting: string;
    startNew: string;
    compactFirst?: string;
  };
}): DecisionAssistDraft {
  const userTurns = blocks.filter((b) => b.role === "user" && !b.draft && !b.internal).length;
  const assistantTurns = blocks.filter((b) => b.role === "assistant").length;
  const recentSnippets = blocks
    .filter((b) => (b.role === "user" || b.role === "assistant") && !b.internal && b.text.trim())
    .slice(-4)
    .map((b) => `${b.role}: ${b.text.trim().slice(0, 320)}`);

  const fillPercent =
    contextUsage && contextUsage.window && contextUsage.window > 0
      ? Math.round((contextUsage.used / contextUsage.window) * 100)
      : undefined;

  const lines = [
    sessionTitle ? `Session title: ${sessionTitle}` : undefined,
    `Model: ${HARNESS_TITLE[harness] ?? harness} / ${model}`,
    `Turns: ${userTurns} user, ${assistantTurns} assistant`,
    fillPercent !== undefined
      ? `Context fill: ${fillPercent}% (${contextUsage?.used} / ${contextUsage?.window} tokens)`
      : undefined,
    ...recentSnippets,
    draftText?.trim() ? `Next draft: ${draftText.trim().slice(0, 1000)}` : "Next draft: (empty)",
  ].filter((line): line is string => Boolean(line));

  const choices: Record<string, string> = {
    continue_existing: "Continue in the current session",
    start_new: "Start a new session for a clean context",
  };
  const choiceMeta: DecisionAssistDraft["choiceMeta"] = {
    continue_existing: { label: labels.continueExisting },
    start_new: { label: labels.startNew },
  };
  if (canCompact && labels.compactFirst) {
    choices.compact_first = "Compact the current session before continuing";
    choiceMeta.compact_first = { label: labels.compactFirst };
  }
  return finalizeDraft("session", lines, choices, choiceMeta);
}

/**
 * Builds an error classification draft (`kind: "error"`) from a failed turn error notice.
 */
export function buildErrorAssistDraft({
  errorText,
  harness,
  model,
  canRetry,
  labels,
}: {
  errorText: string;
  harness?: HarnessId;
  model?: string;
  canRetry: boolean;
  labels: {
    transientRetry: string;
    authOrQuota: string;
    contextOverflow: string;
    toolOrWorkspace: string;
    promptOrModel: string;
  };
}): DecisionAssistDraft {
  const lines = [
    harness ? `Provider: ${HARNESS_TITLE[harness] ?? harness}` : undefined,
    model ? `Model: ${model}` : undefined,
    `Retry available: ${canRetry ? "yes" : "no"}`,
    `Error text:\n${errorText.slice(0, 8000)}`,
  ].filter((line): line is string => Boolean(line));

  const choices: Record<string, string> = {
    transient_retry: "Transient network, timeout, or rate-limit failure — retry the turn",
    auth_or_quota:
      "Authentication, billing, or usage-quota failure — check account or switch model",
    context_overflow: "Context window or payload limit exceeded — compact or start a new session",
    tool_or_workspace:
      "Workspace path, permission, or tool execution failure — inspect environment",
    prompt_or_model:
      "Invalid request or unsupported model capability — switch model or edit prompt",
  };
  const choiceMeta: DecisionAssistDraft["choiceMeta"] = {
    transient_retry: { label: labels.transientRetry },
    auth_or_quota: { label: labels.authOrQuota },
    context_overflow: { label: labels.contextOverflow },
    tool_or_workspace: { label: labels.toolOrWorkspace },
    prompt_or_model: { label: labels.promptOrModel },
  };
  return finalizeDraft("error", lines, choices, choiceMeta);
}

export type RepeatedActionSummary = {
  hasLoop: boolean;
  repeatedCount: number;
  toolName?: string;
  recentTools: string[];
  failedCount: number;
};

/**
 * Inspects the tail of transcript blocks to summarize consecutive or repeated tool actions.
 */
export function detectRepeatedAgentActions(blocks: readonly AssistBlock[]): RepeatedActionSummary {
  const toolBlocks: AssistBlock[] = [];
  // From the end: a long transcript keeps only its last 16 tool calls here.
  for (let i = blocks.length - 1; i >= 0 && toolBlocks.length < 16; i -= 1)
    if (blocks[i].role === "tool") toolBlocks.push(blocks[i]);
  toolBlocks.reverse();
  if (toolBlocks.length === 0) {
    return { hasLoop: false, repeatedCount: 0, recentTools: [], failedCount: 0 };
  }
  const signatures = toolBlocks.map((b) => {
    const name = b.tool?.title || b.tool?.kind || b.text || "tool";
    const target = (b.tool?.preview?.path || b.tool?.preview?.query || "").trim();
    return {
      name,
      target,
      signature: `${name}::${target}`,
      failed: b.tool?.status === "error" || b.tool?.status === "failed",
    };
  });

  // Only treat consecutive calls without a distinct target (e.g. repeated untargeted shell calls)
  // as a streak; calling read_file on different paths is normal incremental progress.
  let maxUntargetedStreak = 0;
  let untargetedStreak = 0;
  let untargetedName: string | undefined;
  for (let i = 0; i < signatures.length; i += 1) {
    const cur = signatures[i];
    if (!cur.target) {
      if (i > 0 && !signatures[i - 1].target && signatures[i - 1].name === cur.name) {
        untargetedStreak += 1;
      } else {
        untargetedStreak = 1;
      }
      if (untargetedStreak >= maxUntargetedStreak) {
        maxUntargetedStreak = untargetedStreak;
        untargetedName = cur.name;
      }
    } else {
      untargetedStreak = 0;
    }
  }

  const targetedCounts = new Map<string, { count: number; name: string }>();
  for (const item of signatures) {
    if (!item.target) continue;
    const existing = targetedCounts.get(item.signature);
    if (existing) existing.count += 1;
    else targetedCounts.set(item.signature, { count: 1, name: item.name });
  }
  let topTargetedCount = 0;
  let topTargetedName: string | undefined;
  for (const entry of targetedCounts.values()) {
    if (entry.count > topTargetedCount) {
      topTargetedCount = entry.count;
      topTargetedName = entry.name;
    }
  }

  const failedCount = signatures.filter((s) => s.failed).length;
  const repeatedTargeted = topTargetedCount >= 2;
  const repeatedUntargeted = maxUntargetedStreak >= 3;
  const repeatedCount = Math.max(
    repeatedTargeted ? topTargetedCount : 0,
    repeatedUntargeted ? maxUntargetedStreak : 0,
  );
  const toolName =
    repeatedTargeted && topTargetedCount >= maxUntargetedStreak
      ? topTargetedName
      : repeatedUntargeted
        ? untargetedName
        : (topTargetedName ?? untargetedName ?? signatures[signatures.length - 1]?.name);

  return {
    hasLoop: repeatedTargeted || repeatedUntargeted || failedCount >= 2,
    repeatedCount,
    toolName,
    recentTools: signatures.slice(-8).map((s) => (s.failed ? `${s.name} [failed]` : s.name)),
    failedCount,
  };
}

/**
 * Builds a repeated-agent-action decision draft (`kind: "loop"`).
 */
export function buildLoopAssistDraft({
  blocks,
  busy,
  harness,
  model,
  labels,
}: {
  blocks: readonly AssistBlock[];
  busy: boolean;
  harness?: HarnessId;
  model?: string;
  labels: {
    stopAndRedirect: string;
    switchModel: string;
    inspectToolOutput: string;
    continueWaiting: string;
  };
}): DecisionAssistDraft {
  const summary = detectRepeatedAgentActions(blocks);
  const recentTools = blocks
    .filter((b) => b.role === "tool")
    .slice(-10)
    .map((b) => {
      const title = b.tool?.title || b.tool?.kind || b.text || "tool";
      const status = b.tool?.status ?? "unknown";
      const path = b.tool?.preview?.path ? ` (${b.tool.preview.path})` : "";
      const detail = b.tool?.detail ? `: ${b.tool.detail.slice(0, 180)}` : "";
      return `- ${title}${path} [${status}]${detail}`;
    });

  const lines = [
    `Turn busy: ${busy ? "yes" : "no"}`,
    harness ? `Provider: ${HARNESS_TITLE[harness] ?? harness}` : undefined,
    model ? `Model: ${model}` : undefined,
    `Repeated action count: ${summary.repeatedCount}${summary.toolName ? ` (${summary.toolName})` : ""}`,
    `Recent failed tools: ${summary.failedCount}`,
    recentTools.length
      ? `Recent tool trace:\n${recentTools.join("\n")}`
      : "No recent tool calls recorded.",
  ].filter((line): line is string => Boolean(line));

  const choices: Record<string, string> = {
    stop_and_redirect: "Stop the current run and redirect instructions",
    switch_model: "Stop and switch to a different model",
    inspect_tool_output: "Inspect recent tool output and subagent activity",
    continue_waiting: "Let the agent continue without interruption",
  };
  const choiceMeta: DecisionAssistDraft["choiceMeta"] = {
    stop_and_redirect: { label: labels.stopAndRedirect },
    switch_model: { label: labels.switchModel },
    inspect_tool_output: { label: labels.inspectToolOutput },
    continue_waiting: { label: labels.continueWaiting },
  };
  return finalizeDraft("loop", lines, choices, choiceMeta);
}

/**
 * Builds a task completion evidence evaluation draft (`kind: "completion"`).
 */
export function buildCompletionAssistDraft({
  task,
  criteria,
  canFinishWithFindings,
  labels,
}: {
  task: AssistTaskInput;
  criteria?: readonly AssistTaskCriterion[];
  canFinishWithFindings?: boolean;
  labels: {
    evidenceSufficient: string;
    needsRecheck: string;
    needsWorkerFollowup: string;
    finishWithFindings?: string;
  };
}): DecisionAssistDraft {
  const criterionLines = (criteria ?? []).map((row) => {
    const proof = row.evidence?.length ? row.evidence.slice(0, 2).join(" | ") : "none";
    return `- [${row.verdict}] ${row.criterion} (evidence: ${proof})`;
  });

  const lines = [
    `Task: ${task.title}`,
    `Status: ${task.status}`,
    task.verification?.command
      ? `Verification command exit: ${task.verification.command.exitCode ?? "unknown"}${task.verification.command.timedOut ? " (timed out)" : ""}`
      : "Verification command: not recorded",
    task.verification?.review
      ? `Reviewer verdict: ${task.verification.review.verdict} — ${task.verification.review.note.slice(0, 400)}`
      : "Reviewer verdict: not recorded",
    task.resolved ? `Resolved summary: ${JSON.stringify(task.resolved).slice(0, 600)}` : undefined,
    task.reviewNotes?.length
      ? `Open review notes: ${task.reviewNotes.filter((n) => !n.resolved && !n.resolvedAt).length} unresolved / ${task.reviewNotes.length} total`
      : undefined,
    task.deliveryNote ? `Delivery note: ${task.deliveryNote}` : undefined,
    criterionLines.length
      ? `Acceptance criteria:\n${criterionLines.join("\n")}`
      : "No structured acceptance criteria.",
  ].filter((line): line is string => Boolean(line));

  const choices: Record<string, string> = {
    evidence_sufficient: "Evidence is sufficient — mark task done",
    needs_recheck: "Evidence is incomplete or stale — recheck review",
    needs_worker_followup: "Criteria failed or missing proof — move back to to-do",
  };
  const choiceMeta: DecisionAssistDraft["choiceMeta"] = {
    evidence_sufficient: { label: labels.evidenceSufficient },
    needs_recheck: { label: labels.needsRecheck },
    needs_worker_followup: { label: labels.needsWorkerFollowup },
  };
  if (canFinishWithFindings && labels.finishWithFindings) {
    choices.finish_with_findings = "Accept task with recorded findings";
    choiceMeta.finish_with_findings = { label: labels.finishWithFindings };
  }
  return finalizeDraft("completion", lines, choices, choiceMeta);
}

/**
 * Builds a relevant-context suggestion draft (`kind: "context"`) from workspace files and transcript state.
 */
export function buildContextAssistDraft({
  draftText,
  attachments,
  projectFiles,
  blocks,
  contextUsage,
  canCompact,
  labels,
}: {
  draftText: string;
  attachments: readonly { name: string; path?: string }[];
  projectFiles: readonly string[];
  blocks: readonly AssistBlock[];
  contextUsage?: AssistContextUsage;
  canCompact?: boolean;
  labels: {
    keepCurrent: string;
    compactContext: string;
  };
}): {
  draft: DecisionAssistDraft<Record<string, string>>;
  filePaths: Record<string, string>;
} {
  const attachedNames = new Set(attachments.map((a) => a.path || a.name));
  const recentBlockFiles = blocks
    .filter((b) => b.role === "tool" && (b.tool?.fileChanges?.length || b.tool?.preview?.path))
    .slice(-12)
    .flatMap((b) => [
      ...(b.tool?.preview?.path ? [b.tool.preview.path] : []),
      ...(b.tool?.fileChanges?.map((c) => c.path) ?? []),
    ]);

  const candidates = [...new Set([...recentBlockFiles, ...projectFiles])]
    .filter((path) => path && !attachedNames.has(path) && !draftText.includes(`@${path}`))
    .slice(0, DECISION_ASSIST_MAX_CHOICES - 2);

  const used = new Set<string>(["keep_current", "compact_context"]);
  const choices: Record<string, string> = {};
  const choiceMeta: DecisionAssistDraft["choiceMeta"] = {};
  const filePaths: Record<string, string> = {};

  for (let index = 0; index < candidates.length; index += 1) {
    const filePath = candidates[index];
    const id = toAsciiChoiceId("file", filePath, index, used);
    choices[id] = `Attach or reference file: ${filePath}`;
    choiceMeta[id] = { label: filePath };
    filePaths[id] = filePath;
  }
  choices.keep_current = "Current attached context is sufficient";
  choiceMeta.keep_current = { label: labels.keepCurrent };
  if (canCompact || Object.keys(choices).length < 2) {
    choices.compact_context = "Compact conversation context before adding more files";
    choiceMeta.compact_context = { label: labels.compactContext };
  }

  const lines = [
    draftText.trim()
      ? `Composer draft: ${draftText.trim().slice(0, 1200)}`
      : "Composer draft: (empty)",
    attachments.length
      ? `Attached (${attachments.length}): ${attachments.map((a) => a.name).join(", ")}`
      : "Attached: none",
    contextUsage
      ? `Context usage: ${contextUsage.used}${contextUsage.window ? ` / ${contextUsage.window}` : ""} tokens`
      : undefined,
    candidates.length
      ? `Candidate files:\n${candidates.slice(0, 20).join("\n")}`
      : "No unattached candidate files indexed.",
  ].filter((line): line is string => Boolean(line));

  return {
    draft: finalizeDraft("context", lines, choices, choiceMeta, filePaths),
    filePaths,
  };
}

/**
 * Builds an MCP tool relevance draft (`kind: "mcp"`) from real configured MCP servers and composer draft.
 */
export function buildMcpAssistDraft<T extends AssistMcpCandidate>({
  draftText,
  harness,
  servers,
  noneLabel,
}: {
  draftText: string;
  harness: HarnessId;
  servers: readonly T[];
  noneLabel: string;
}): { draft: DecisionAssistDraft<Record<string, T>>; serverMap: Record<string, T> } {
  const used = new Set<string>(["none_needed"]);
  const choices: Record<string, string> = {};
  const choiceMeta: DecisionAssistDraft["choiceMeta"] = {};
  const serverMap: Record<string, T> = {};

  const limited = servers.slice(0, DECISION_ASSIST_MAX_CHOICES - 1);
  for (let index = 0; index < limited.length; index += 1) {
    const server = limited[index];
    const name = server.provider === "hub" ? (server.label ?? server.name) : server.name;
    const id = toAsciiChoiceId("mcp", `${server.provider}_${name}`, index, used);
    choices[id] = `Include MCP server ${name} (${server.provider}, ${server.scope})`;
    choiceMeta[id] = { label: name, detail: `${server.provider}, ${server.scope}` };
    serverMap[id] = server;
  }
  choices.none_needed = "No MCP server is needed for this request";
  choiceMeta.none_needed = { label: noneLabel };

  const lines = [
    `Harness: ${HARNESS_TITLE[harness] ?? harness}`,
    draftText.trim() ? `Prompt draft: ${draftText.trim().slice(0, 1400)}` : "Prompt draft: (empty)",
    limited.length
      ? `Available MCP servers: ${limited.map((s) => (s.provider === "hub" ? (s.label ?? s.name) : s.name)).join(", ")}`
      : "No available MCP servers.",
  ];

  return {
    draft: finalizeDraft("mcp", lines, choices, choiceMeta, serverMap),
    serverMap,
  };
}

export type NotificationAssistTarget<
  E extends AssistNotificationHistoryItem = AssistNotificationHistoryItem,
> =
  | { kind: "pending"; sessionId: string }
  | { kind: "history"; entry: E }
  | { kind: "mark_all_read" }
  | { kind: "open_settings" };

/**
 * Builds a notification triage draft (`kind: "notification"`) from real pending approvals and history rows.
 */
export function buildNotificationAssistDraft<E extends AssistNotificationHistoryItem>({
  pendingNotices,
  historyEntries,
  canMarkAllRead = true,
  canOpenSettings = true,
  labels,
}: {
  pendingNotices: readonly {
    sessionId: string;
    kind: "approval" | "question";
    label: string;
    sessionTitle?: string;
  }[];
  historyEntries: readonly E[];
  canMarkAllRead?: boolean;
  canOpenSettings?: boolean;
  labels: {
    markAllRead: string;
    openSettings: string;
  };
}): {
  draft: DecisionAssistDraft<Record<string, NotificationAssistTarget<E>>>;
  targets: Record<string, NotificationAssistTarget<E>>;
} {
  const used = new Set<string>(["mark_all_read", "open_settings"]);
  const choices: Record<string, string> = {};
  const choiceMeta: DecisionAssistDraft["choiceMeta"] = {};
  const targets: Record<string, NotificationAssistTarget<E>> = {};
  const summaryLines: string[] = [];

  for (
    let i = 0;
    i < pendingNotices.length && Object.keys(choices).length < DECISION_ASSIST_MAX_CHOICES - 2;
    i += 1
  ) {
    const item = pendingNotices[i];
    const id = toAsciiChoiceId("pending", `${item.kind}_${item.sessionId}`, i, used);
    const title = item.sessionTitle ? `${item.sessionTitle}: ${item.label}` : item.label;
    choices[id] = `Respond to waiting ${item.kind}: ${title}`;
    choiceMeta[id] = { label: title };
    targets[id] = { kind: "pending", sessionId: item.sessionId };
    summaryLines.push(`- [waiting ${item.kind}] ${title}`);
  }

  for (
    let i = 0;
    i < historyEntries.length && Object.keys(choices).length < DECISION_ASSIST_MAX_CHOICES - 2;
    i += 1
  ) {
    const entry = historyEntries[i];
    const id = toAsciiChoiceId("notif", entry.key, i, used);
    const label = entry.title || entry.label;
    choices[id] =
      `Open notification (${entry.kind}${entry.read ? ", read" : ", unread"}): ${label}`;
    choiceMeta[id] = { label, detail: entry.label };
    targets[id] = { kind: "history", entry };
    summaryLines.push(`- [${entry.kind}${entry.read ? "" : " unread"}] ${label} — ${entry.label}`);
  }

  if (canMarkAllRead || Object.keys(choices).length < 2) {
    choices.mark_all_read = "Mark non-urgent notification history as read";
    choiceMeta.mark_all_read = { label: labels.markAllRead };
    targets.mark_all_read = { kind: "mark_all_read" };
  }
  if (canOpenSettings || Object.keys(choices).length < 2) {
    choices.open_settings = "Adjust notification settings";
    choiceMeta.open_settings = { label: labels.openSettings };
    targets.open_settings = { kind: "open_settings" };
  }

  const lines = [
    `Pending approvals/questions: ${pendingNotices.length}`,
    `Recent notifications: ${historyEntries.length}`,
    ...summaryLines,
  ];

  return {
    draft: finalizeDraft("notification", lines, choices, choiceMeta, targets),
    targets,
  };
}

/**
 * Builds a Git-to-task decision draft (`kind: "git"`) from current repository status, files, and commit draft.
 */
export function buildGitAssistDraft({
  branch,
  ahead,
  behind,
  files,
  conflicts,
  commitDraft,
  labels,
}: {
  branch?: string | null;
  ahead?: number;
  behind?: number;
  files: readonly AssistGitFile[];
  conflicts: readonly string[];
  commitDraft?: string;
  labels: {
    createFixTask: string;
    createReviewTask: string;
    createFollowupTask: string;
    commitDirectly: string;
  };
}): DecisionAssistDraft {
  const fileLines = files.slice(0, 40).map((f) => {
    const diff =
      f.additions !== undefined || f.deletions !== undefined
        ? ` (+${f.additions ?? 0} -${f.deletions ?? 0})`
        : "";
    return `- [${f.staged ? "staged" : "unstaged"} ${f.status}] ${f.relative}${diff}`;
  });
  const lines = [
    `Branch: ${branch || "(detached)"}`,
    ahead || behind ? `Sync: ahead ${ahead ?? 0}, behind ${behind ?? 0}` : undefined,
    conflicts.length
      ? `Merge conflicts (${conflicts.length}): ${conflicts.slice(0, 15).join(", ")}`
      : undefined,
    commitDraft?.trim() ? `Commit draft: ${commitDraft.trim().slice(0, 500)}` : undefined,
    fileLines.length
      ? `Changed files (${files.length}):\n${fileLines.join("\n")}`
      : "No changed files.",
  ].filter((line): line is string => Boolean(line));

  const choices: Record<string, string> = {
    create_fix_task: "Create a fix or conflict-resolution task from these Git changes",
    create_review_task: "Create a review and verification task for this diff",
    create_followup_task: "Create a follow-up task for remaining work on this branch",
    commit_directly: "Keep in Git and commit directly without creating a task",
  };
  const choiceMeta: DecisionAssistDraft["choiceMeta"] = {
    create_fix_task: { label: labels.createFixTask },
    create_review_task: { label: labels.createReviewTask },
    create_followup_task: { label: labels.createFollowupTask },
    commit_directly: { label: labels.commitDirectly },
  };
  return finalizeDraft("git", lines, choices, choiceMeta);
}

/**
 * Builds a UI regression review draft (`kind: "visual"`) from browser or device frame metadata and issues.
 */
export function buildVisualAssistDraft({
  surface,
  targetLabel,
  dimensions,
  colorScheme,
  issues,
  annotationComment,
  labels,
}: {
  surface: "browser" | "device";
  targetLabel: string;
  dimensions?: { width: number; height: number };
  colorScheme?: string;
  issues?: readonly string[];
  annotationComment?: string;
  labels: {
    passNoRegression: string;
    investigateLayout: string;
    investigateThemeContrast: string;
    captureFollowupTask: string;
  };
}): DecisionAssistDraft {
  const cleanIssues = (issues ?? []).filter((item) => item.trim().length > 0);
  const lines = [
    `Surface: ${surface}`,
    `Target: ${targetLabel || "(unspecified)"}`,
    dimensions ? `Frame size: ${dimensions.width}x${dimensions.height}` : undefined,
    colorScheme ? `Color scheme: ${colorScheme}` : undefined,
    annotationComment?.trim()
      ? `Review note: ${annotationComment.trim().slice(0, 800)}`
      : undefined,
    cleanIssues.length
      ? `Observed notices/errors:\n${cleanIssues.join("\n")}`
      : "Observed notices/errors: none",
  ].filter((line): line is string => Boolean(line));

  const choices: Record<string, string> = {
    pass_no_regression: "No UI regression detected — mark review passed",
    investigate_layout: "Investigate layout, overflow, spacing, or clipping regression",
    investigate_theme_contrast: "Investigate theme token, color, or contrast regression",
    capture_followup_task: "Record findings and prepare a UI follow-up note or task",
  };
  const choiceMeta: DecisionAssistDraft["choiceMeta"] = {
    pass_no_regression: { label: labels.passNoRegression },
    investigate_layout: { label: labels.investigateLayout },
    investigate_theme_contrast: { label: labels.investigateThemeContrast },
    capture_followup_task: { label: labels.captureFollowupTask },
  };
  return finalizeDraft("visual", lines, choices, choiceMeta);
}
