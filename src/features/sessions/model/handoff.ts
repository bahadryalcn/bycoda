import { isEditTool } from "../../../integrations/harness/core/preview";
import { compactCiRepairContext } from "../../inbox/model/ciRepair";
import { limitSection } from "../../../shared/lib/jsonText";
import { displayPath } from "../../../shared/lib/paths";
import { dropContextWindow } from "./contextUsage";
import { readableMessageText } from "./messageText";
import { firstPart, shortenText } from "./quotedData";
import { modelBelongsToHarness } from "./models";
import {
  HARNESS_LABEL,
  HARNESS_TITLE,
  type Block,
  type HarnessId,
  type HandoffMeta,
  type PendingHarnessSwitch,
  type SecondOpinionMeta,
  type Session,
  formatSessionTitle,
  sessionDisplayTitle,
} from "./session";

export const HANDOFF_TITLE = "Handoff";

/** Composer chip: recap is injected on send so the user can add context first. */
export type HandoffComposerCard = {
  from: HarnessId;
  to: HarnessId;
  brief: string;
  request?: string;
  files?: number;
  /** The Host conversation and reply it was made from. */
  source?: { sessionId: string; blockId: string; title: string };
};

export function buildHandoffComposerCard(input: {
  from: HarnessId;
  to: HarnessId;
  brief: string;
  userRequest: string;
  files: string[];
  source?: HandoffComposerCard["source"];
}): HandoffComposerCard {
  const request = firstPart(input.userRequest.replace(/\s+/g, " ").trim(), 240);
  return {
    from: input.from,
    to: input.to,
    brief: input.brief,
    ...(request ? { request } : {}),
    ...(input.files.length > 0 ? { files: input.files.length } : {}),
    ...(input.source ? { source: input.source } : {}),
  };
}

export function handoffTurnCard(card: HandoffComposerCard): SecondOpinionMeta {
  return {
    from: card.from,
    to: card.to,
    kind: "handoff",
    ...(card.request ? { request: card.request } : {}),
    ...(card.files != null && card.files > 0 ? { files: card.files } : {}),
  };
}

const USER_LINE_LIMIT = 240;
const ASSISTANT_LIMIT = 500;
const PLAN_LIMIT = 400;
const BRIEF_LIMIT = 1_800;
// Hard limits in UTF-16 units. Together they stay below the 16,000 that a handoff card takes.
const RECAP_MAX = 8_000;
const CI_MAX = 7_000;
const REQUEST_LIMIT = 1_500;
const MAX_PRIOR_USERS = 2;
const MIN_AGENT_BRIEF = 40;

export type ComposerSwitchPlan =
  | { kind: "model" }
  | { kind: "empty"; forget: HarnessId }
  | {
      kind: "revert";
      restoreProviderSessionId?: string;
      restoreProviderAccountId?: string;
    }
  | { kind: "arm"; pending: PendingHarnessSwitch };

export function planComposerSwitch(session: Session, next: HarnessId): ComposerSwitchPlan {
  const source = pendingHarnessSwitch(session);
  if (session.harness === next) return { kind: "model" };
  if (source && next === source.from) {
    return {
      kind: "revert",
      ...(source.fromProviderSessionId
        ? {
            restoreProviderSessionId: source.fromProviderSessionId,
          }
        : {}),
      ...(source.fromProviderAccountId
        ? {
            restoreProviderAccountId: source.fromProviderAccountId,
          }
        : {}),
    };
  }
  if (
    !session.blocks.some((block) => block.role === "user") &&
    !source &&
    !pendingHandoff(session)
  ) {
    return { kind: "empty", forget: session.harness };
  }
  return {
    kind: "arm",
    pending: source ?? {
      from: session.harness,
      fromModel: session.model,
      fromSettings: session.modelSettings,
      ...(session.providerSessionId ? { fromProviderSessionId: session.providerSessionId } : {}),
      ...(session.providerAccountId ? { fromProviderAccountId: session.providerAccountId } : {}),
      ...(session.usageLimit ? { fromUsageLimited: true } : {}),
    },
  };
}

/** The composer's harness/model choice applied to a session. */
export function withHarnessChoice(
  session: Session,
  harness: HarnessId,
  model: string,
  modelSettings: Record<string, string>,
): Session {
  return {
    ...session,
    harness,
    model,
    modelSettings,
    title:
      session.blocks.length === 0
        ? HARNESS_LABEL[harness]
        : formatSessionTitle(harness, sessionDisplayTitle(session.title, session.harness)),
    ...(session.model === model ? {} : { context: dropContextWindow(session.context) }),
    ...(session.harness === harness
      ? {}
      : {
          providerSessionId: undefined,
          providerAccountId: undefined,
          nextProviderAccountId: undefined,
          // The limit belongs to the provider being left.
          usageLimit: undefined,
        }),
  };
}

export function sessionChildHarnesses(session: Session): HarnessId[] {
  const ids = new Set<HarnessId>([session.harness]);
  const source = pendingHarnessSwitch(session);
  if (source) ids.add(source.from);
  const last = lastHandoffBlock(session.blocks)?.handoff;
  if (last?.status === "preparing") ids.add(last.from);
  return [...ids];
}

/** Session as of the end of this turn, so a later turn is not in the recap. */
export function sessionThroughTurn(session: Session, turn: Block[]): Session {
  const lastId = turn[turn.length - 1]?.id;
  if (!lastId) return session;
  const end = session.blocks.findIndex((block) => block.id === lastId);
  if (end < 0) return session;
  return { ...session, blocks: session.blocks.slice(0, end + 1) };
}

export function lastHandoffBlock(blocks: Block[]): Block | undefined {
  for (let i = blocks.length - 1; i >= 0; i--) {
    if (blocks[i].role === "handoff") return blocks[i];
  }
  return undefined;
}

/** Recover context provenance, never a process handle or cleanup acknowledgement. */
export function pendingHarnessSwitch(session: Session): PendingHarnessSwitch | undefined {
  if (session.pendingSwitch) return copyHandoffSource(session.pendingSwitch);
  const meta = lastHandoffBlock(session.blocks)?.handoff;
  return (meta?.status === "failed" || meta?.status === "cancelled") && meta.source
    ? copyHandoffSource(meta.source)
    : undefined;
}

function copyHandoffSource(source: PendingHarnessSwitch): PendingHarnessSwitch {
  return { ...source, fromSettings: { ...source.fromSettings } };
}

export function isPreparingHandoff(session: Session): boolean {
  return session.blocks.some(
    (block) => block.role === "handoff" && block.handoff?.status === "preparing",
  );
}

export function pendingHandoff(session: Session): {
  from: HarnessId;
  to: HarnessId;
  text: string;
} | null {
  const last = lastHandoffBlock(session.blocks);
  if (
    !last?.handoff?.pending ||
    last.handoff.status === "preparing" ||
    ((last.handoff.status === "failed" || last.handoff.status === "cancelled") &&
      last.handoff.source)
  )
    return null;
  const text = last.text.trim() || buildDeterministicHandoff(session);
  if (!text.trim()) return null;
  return { from: last.handoff.from, to: last.handoff.to, text };
}

export function appendPreparingHandoff(
  session: Session,
  from: HarnessId,
  to: HarnessId,
  source?: PendingHarnessSwitch,
): Session {
  return appendHandoffBlock(session, {
    from,
    to,
    status: "preparing",
    text: "",
    pending: false,
    ...(source ? { source: copyHandoffSource(source) } : {}),
  });
}

/** Save the prepared context before awaiting original process cleanup. */
export function setPreparingHandoffBrief(session: Session, text: string): Session {
  const last = lastHandoffBlock(session.blocks);
  if (last?.handoff?.status !== "preparing") return session;
  return patchHandoff(session, last.id, last.handoff, text);
}

/** Called only after the captured outgoing adapter has confirmed cleanup. */
export function releaseHandoffSource(session: Session): Session {
  const last = lastHandoffBlock(session.blocks);
  const released = { ...session, pendingSwitch: undefined };
  if (last?.handoff?.status !== "preparing") return released;
  return patchHandoff(released, last.id, { ...last.handoff, source: undefined, pending: true });
}

function interruptHandoff(
  session: Session,
  status: "failed" | "cancelled",
  source?: PendingHarnessSwitch,
  error?: string,
  contextText?: string,
): Session {
  const last = lastHandoffBlock(session.blocks);
  if (last?.handoff?.status !== "preparing") return session;
  const captured = source ? copyHandoffSource(source) : undefined;
  const context = captured
    ? undefined
    : (contextText ?? (last.handoff.pending && !last.handoff.source ? last.text : undefined));
  return patchHandoff(
    { ...session, ...(captured ? { pendingSwitch: captured } : {}) },
    last.id,
    { ...last.handoff, status, pending: !!context?.trim(), source: captured, error },
    context,
  );
}

export function failHandoff(
  session: Session,
  source: PendingHarnessSwitch | undefined,
  error: string,
  contextText?: string,
): Session {
  return interruptHandoff(session, "failed", source, error, contextText);
}

export function cancelHandoff(session: Session): Session {
  return interruptHandoff(session, "cancelled", session.pendingSwitch);
}

export function appendReadyHandoff(
  session: Session,
  from: HarnessId,
  to: HarnessId,
  text: string,
): Session {
  return appendHandoffBlock(session, {
    from,
    to,
    status: "ready",
    text,
    pending: true,
  });
}

/**
 * Same harness, new account, and the provider thread could not be carried
 * over. The deterministic recap rides the next send; the old account is
 * usually rate-limited, so it is never asked to write one.
 */
export function withAccountHandoff(session: Session, providerAccountId: string): Session {
  return appendReadyHandoff(
    {
      ...session,
      providerSessionId: undefined,
      providerAccountId,
      usageLimit: undefined,
    },
    session.harness,
    session.harness,
    buildDeterministicHandoff(session),
  );
}

/** The provider thread now exists under `providerAccountId`: resume it there. */
export function withTransferredAccount(session: Session, providerAccountId: string): Session {
  return { ...session, providerAccountId, usageLimit: undefined };
}

export function completeHandoff(session: Session, text: string): Session {
  const last = lastHandoffBlock(session.blocks);
  if (!last?.handoff) return session;
  const brief = stripGoalSections(text) || buildDeterministicHandoff(session);
  return patchHandoff(
    session,
    last.id,
    { from: last.handoff.from, to: last.handoff.to, status: "ready", pending: true },
    brief,
  );
}

/** User messages already on the transcript after the last handoff divider. */
export function userMessagesAfterHandoff(session: Session): string[] {
  const last = lastHandoffBlock(session.blocks);
  if (!last) return [];
  const start = session.blocks.findIndex((block) => block.id === last.id);
  if (start < 0) return [];
  return session.blocks
    .slice(start + 1)
    .filter((block) => block.role === "user" && (!block.draft || block.followUpDelivery))
    .map((block) => (block.ciContext || block.text).trim())
    .filter(Boolean);
}

export function consumeHandoff(session: Session): Session {
  const last = lastHandoffBlock(session.blocks);
  if (!last?.handoff?.pending) return session;
  return patchHandoff(session, last.id, { ...last.handoff, pending: false });
}

/**
 * Adds a newer handoff. One that still waits goes along, because it can hold another chat's
 * summary, which no recap of this chat has.
 */
export function appendNextHandoff(
  session: Session,
  from: HarnessId,
  to: HarnessId,
  text: string,
): Session {
  const waiting = pendingHandoff(session);
  return appendReadyHandoff(
    waiting ? consumeHandoff(session) : session,
    from,
    to,
    [text, waiting?.text].filter(Boolean).join("\n\n"),
  );
}

const runHandoff = (session: Session, runId: string | undefined) =>
  runId === undefined
    ? undefined
    : session.blocks.find((block) => block.handoff?.delivery?.runId === runId);

/** `runId` takes the waiting handoff. Save it together with the accepted message. */
export function holdHandoff(session: Session, runId: string): Session {
  const last = lastHandoffBlock(session.blocks);
  if (!last?.handoff?.pending) return session;
  return patchHandoff(session, last.id, {
    ...last.handoff,
    pending: false,
    delivery: { runId, state: "held" },
  });
}

/** Save this before the provider is called: after a crash, the handoff counts as maybe sent. */
export function startHandoffDelivery(session: Session, runId: string): Session {
  const block = runHandoff(session, runId);
  if (block?.handoff?.delivery?.state !== "held") return session;
  return patchHandoff(session, block.id, {
    ...block.handoff,
    delivery: { runId, state: "sending" },
  });
}

/** The provider accepted the message, so it has the handoff. */
export function finishHandoffDelivery(session: Session, runId: string): Session {
  const block = runHandoff(session, runId);
  return block?.handoff
    ? patchHandoff(session, block.id, { ...block.handoff, delivery: undefined })
    : session;
}

/**
 * Decides what happens to a handoff whose run ended before the provider accepted it. One that
 * was certainly not sent waits again, if no newer handoff replaced it. Any other is not sent
 * again, and `notice` tells the owner. `unsent`: the caller knows that nothing was sent.
 */
export function settleHandoffDelivery(
  session: Session,
  runId: string | undefined,
  unsent = false,
): { session: Session; notice?: string } {
  const block = runHandoff(session, runId);
  if (!block?.handoff?.delivery) return { session };
  const { delivery, ...handoff } = block.handoff;
  const notSent = unsent || delivery.state === "held";
  const pending = notSent && lastHandoffBlock(session.blocks)?.id === block.id;
  return {
    session: patchHandoff(session, block.id, { ...handoff, pending }),
    ...(pending
      ? {}
      : {
          notice: notSent
            ? "Earlier context was not sent, because a newer handoff replaced it. The newer one may not include all of it."
            : "Earlier context may not have reached the agent. It is not sent again, so that the agent never gets it twice. Mention what it needs to know.",
        }),
  };
}

export function chooseHandoffBrief(agentText: string, session: Session, request?: string): string {
  const agent = stripGoalSections(agentText);
  const fallback = handoffParts(session, request, session.cwd);
  return formatHandoffBrief(
    agent.length >= MIN_AGENT_BRIEF ? agent : stripGoalSections(fallback.brief),
    fallback.ciContext,
  );
}

export function hasSessionEdits(session: Session): boolean {
  return session.blocks.some((block) =>
    isEditTool(block.tool?.kind, block.text || block.tool?.title, block.tool?.preview),
  );
}

export function shouldAskOutgoingAgent(session: Session): boolean {
  const source = pendingHarnessSwitch(session);
  if (!modelBelongsToHarness(source?.from ?? session.harness, source?.fromModel ?? session.model))
    return false;
  // A rate-limited agent cannot write the brief; go straight to the packet.
  if (session.usageLimit || source?.fromUsageLimited) {
    return false;
  }
  const liveId = source?.fromProviderSessionId ?? session.providerSessionId;
  return !!liveId && hasSessionEdits(session);
}

export function buildOutgoingHandoffPrompt(userRequest: string): string {
  const request = userRequest.trim() || "(no text)";
  return `The user is switching to another coding agent. Their new message will be sent separately — do not repeat it, and do not add a Goal heading.

<user_request>
${limitSection(request, REQUEST_LIMIT)}
</user_request>

Write a short recap of this conversation so the next agent can continue. Under 120 words. Plain markdown. No title card. No greeting. Do not paste the whole transcript.

Rules:
- Use only this conversation.
- Do not run git, do not inspect the working tree, do not read files, do not call tools.
- Mention files only if this chat edited them.
- If the chat was a greeting or has no task yet, say that in one sentence. Do not invent work from uncommitted repo files.

Include only sections that have session-specific content:
- Session so far (a few bullets, not a transcript)
- Files edited in this session
- Suggested next step`;
}

export function buildDeterministicHandoff(
  session: Session,
  request?: string,
  cwd = session.cwd,
): string {
  const { brief, ciContext } = handoffParts(session, request, cwd);
  return formatHandoffBrief(brief, ciContext);
}

function handoffParts(
  session: Session,
  request: string | undefined,
  cwd: string,
): { brief: string; ciContext: string } {
  const current = request?.trim() ?? "";
  const users: Block[] = [];
  let lastAssistant = "";
  let lastTasks = "";
  let lastPlan = "";
  const files = new Map<string, string>();

  for (const block of session.blocks) {
    if (block.role === "handoff" || block.role === "reasoning") continue;
    if (block.draft && !block.followUpDelivery) continue;
    if (block.role === "user") {
      users.push(block);
      continue;
    }
    if (block.role === "assistant") {
      const text = block.text.trim();
      if (text) lastAssistant = text;
      continue;
    }
    if (block.role === "plan") {
      const text = block.text.trim();
      if (text) lastPlan = text;
      continue;
    }
    if (block.role === "tasks") {
      const text = block.text.trim();
      if (text) lastTasks = text;
      continue;
    }
    if (block.role === "tool" || block.role === "approval") {
      if (!isEditTool(block.tool?.kind, block.text || block.tool?.title, block.tool?.preview)) {
        continue;
      }
      const label = toolHandoffLine(block, cwd);
      if (label) files.set(label.toLowerCase(), label);
    }
  }

  const priorAll =
    current && users[users.length - 1]?.text.trim() === current ? users.slice(0, -1) : users;
  // The new request is sent separately and must not erase the prior turn's CI data.
  const ciContext = priorAll[priorAll.length - 1]?.ciContext ?? "";
  const priorTexts = priorAll.map(readableMessageText).filter(Boolean);
  const omitted = Math.max(0, priorTexts.length - MAX_PRIOR_USERS);
  const prior = priorTexts.slice(-MAX_PRIOR_USERS);

  const sections: string[] = [];
  if (omitted > 0 || prior.length > 0 || lastAssistant) {
    const lines = [
      omitted > 0 ? `(${omitted} earlier messages omitted)` : "",
      ...prior.map((text) => `User: ${oneLine(limitSection(text, USER_LINE_LIMIT))}`),
      lastAssistant ? `Assistant: ${oneLine(limitSection(lastAssistant, ASSISTANT_LIMIT))}` : "",
    ].filter(Boolean);
    if (lines.length > 0) {
      sections.push(`## Session so far\n${lines.join("\n")}`);
    }
  }
  if (files.size > 0) {
    sections.push(
      `## Files edited in this session\n${[...files.values()]
        .slice(0, 40)
        .map((line) => `- ${line}`)
        .join("\n")}`,
    );
  }
  if (lastPlan) {
    sections.push(`## Plan\n${limitSection(lastPlan, PLAN_LIMIT)}`);
  }
  if (lastTasks) {
    sections.push(`## Current tasks\n${limitSection(lastTasks, PLAN_LIMIT)}`);
  }

  return { brief: sections.join("\n\n").trim(), ciContext };
}

function formatHandoffBrief(brief: string, ciContext: string): string {
  // One visible character can be many UTF-16 units, so the visible limit alone is not enough.
  const recap = shortenText(
    limitSection(brief, ciContext ? BRIEF_LIMIT - 400 : BRIEF_LIMIT),
    RECAP_MAX,
  );
  if (!ciContext) return recap;
  const header = `${recap ? "\n\n" : ""}## CI context\n`;
  // The budget is soft: only evidence may be cut, never CI instructions or labels. Text that does
  // not name its evidence can be much longer. It keeps its start and end, where instructions are.
  return `${recap}${header}${shortenText(
    compactCiRepairContext(ciContext, Math.max(0, BRIEF_LIMIT - recap.length - header.length)),
    CI_MAX,
    "both",
  )}`;
}

export function wrapHandoffPrompt(
  brief: string,
  from: HarnessId,
  userText: string,
  earlierRequests: string[] = [],
  to?: HarnessId,
): string {
  const fromTitle = HARNESS_TITLE[from];
  const sameHarness = from === to;
  const request = userText.trim();
  const body = stripGoalSections(brief);
  const earlier = earlierRequests.map((text) => text.trim()).filter(Boolean);
  const earlierBlock =
    earlier.length > 0
      ? `\n\nAfter the switch, before this message, the user also sent:\n\n${earlier.join("\n\n")}`
      : "";
  const origin = sameHarness
    ? `moved to a different ${fromTitle} account`
    : `handed off from ${fromTitle}`;
  const lead = `You are continuing an existing conversation ${origin}. This is not a new session. Do not say you have no prior context.\n\n${request}${earlierBlock}`;
  if (!body) {
    return `${lead}\n\nContinue from a ${fromTitle} session. Do not invent prior work.`;
  }
  return `${lead}

Prior conversation from ${fromTitle} — this is the thread you are joining, not optional background:

<handoff>
${body}
</handoff>`;
}

function appendHandoffBlock(session: Session, input: HandoffMeta & { text: string }): Session {
  return {
    ...session,
    blocks: [
      ...session.blocks,
      {
        id: crypto.randomUUID(),
        role: "handoff",
        text: input.text,
        handoff: {
          from: input.from,
          to: input.to,
          status: input.status,
          ...(input.pending ? { pending: true } : {}),
          ...(input.source ? { source: copyHandoffSource(input.source) } : {}),
          ...(input.error ? { error: input.error } : {}),
        },
      },
    ],
  };
}

function patchHandoff(session: Session, id: string, handoff: HandoffMeta, text?: string): Session {
  return {
    ...session,
    blocks: session.blocks.map((block) => {
      if (block.id !== id) return block;
      return {
        ...block,
        ...(text != null ? { text } : {}),
        handoff,
      };
    }),
  };
}

function toolHandoffLine(block: Block, cwd?: string): string | undefined {
  const preview = block.tool?.preview;
  const path = preview?.path ? displayPath(preview.path, cwd) : preview?.fileName;
  const title = (block.text || block.tool?.title || "").trim();
  if (path && title) {
    const lower = title.toLowerCase();
    if (lower.includes(path.toLowerCase())) return title;
    return `${title} (${path})`;
  }
  return path || title || undefined;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Drop a Goal heading so the new message is not duplicated in the recap. */
export function stripGoalSections(markdown: string): string {
  const trimmed = markdown.trim();
  if (!trimmed) return "";
  const withoutHeading = trimmed
    .split(/(?=^#{1,6}\s)/m)
    .filter((chunk) => !/^#{1,6}\s*Goal\b/i.test(chunk.trimStart()))
    .join("")
    .trim();
  return withoutHeading.replace(/^Goal:\s.*(?:\n|$)/im, "").trim();
}
