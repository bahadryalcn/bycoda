import type { Block, QueuedMessage, SessionMessageAuthor } from "./session";

/** One child's part of a Host delegation notice (host/delegation, host/sessions/session-completion-notice). */
export type DelegationNoticeSection = {
  /** The child's delegated run, or the session itself when `session` is set. */
  runId: string;
  title: string;
  reason: "completion" | "message";
  /** Completion only: succeeded, failed or cancelled. Absent when a started session waits for the owner. */
  status?: string;
  /** The report comes from a session the agent started with `sessions.start`; `runId` opens it. */
  session?: true;
  /** The child's text without the Host's one-line header. */
  body: string;
};

type DelegationAuthor = Extract<SessionMessageAuthor, { kind: "delegation" }>;

/** The Host joins the sections of a batched notice with this separator. */
export const NOTICE_SEPARATOR = "\n\n---\n\n";
const COMPLETION =
  /^(Subagent|Advisor|Conversation) completion: (.+) \(([^()\s]+)\), status (\w+)\./;
const MESSAGE = /^Collaboration message from (.+) \(([^()\s]+)\)\./;

/** The queue row id of a started session's report is this and the session's id. */
export const SESSION_NOTICE_ID = "session_completion_";

/** A started session's report. Unlike a subagent, that session keeps running when its starter stops. */
export const isSessionNotice = (row: Pick<QueuedMessage, "id" | "author">): boolean =>
  row.author?.kind === "delegation" && row.id.startsWith(SESSION_NOTICE_ID);

/** Display-only recovery for old Host steers. Never infer authorship from owner text. */
export function legacyPeerNotice(block: Block): DelegationAuthor | undefined {
  if (block.author || !block.agentText || !block.id.startsWith("agent_message_")) return;
  const hit = MESSAGE.exec(block.text);
  if (hit) return { kind: "delegation", runId: hit[2], title: hit[1], reason: "message" };
}

export function isDelegationNotice(block: Block | undefined): boolean {
  return (
    !!block &&
    (block.author?.kind === "delegation" || !!legacyPeerNotice(block)) &&
    block.role === "user"
  );
}

/** Only the presentation joins the previous turn. The notice still starts its own execution. */
export function isDelegationFollowUp(
  turns: readonly (readonly Block[])[],
  index: number,
  managed = false,
): boolean {
  const previous = turns[index - 1]?.[0];
  return (
    !managed && !!previous && isDelegationNotice(turns[index]?.[0]) && previous.role !== "handoff"
  );
}

/** Splits a delegation-authored text into one section per child; an unreadable section keeps the author's identity. */
export function delegationNoticeSections(
  text: string,
  author: DelegationAuthor,
): DelegationNoticeSection[] {
  return text.split(NOTICE_SEPARATOR).map((part, index) => {
    const completion = COMPLETION.exec(part);
    const message = completion ? null : MESSAGE.exec(part);
    const split = part.indexOf("\n\n");
    const body = ((completion ?? message) && split >= 0 ? part.slice(split + 2) : part).trim();
    if (completion) {
      const [, kind, title, runId, status] = completion;
      return {
        runId,
        title,
        reason: "completion",
        ...(status === "waiting" ? {} : { status }),
        ...(kind === "Conversation" ? { session: true as const } : {}),
        body,
      } satisfies DelegationNoticeSection;
    }
    if (message)
      return {
        runId: message[2],
        title: message[1],
        reason: "message",
        body,
      } satisfies DelegationNoticeSection;
    return {
      runId: index === 0 ? author.runId : "",
      title: index === 0 ? author.title : "",
      reason: author.reason,
      body,
    };
  });
}

const completions = new WeakMap<readonly Block[], Map<string, DelegationNoticeSection>>();

/** The latest completion of each run, shared by all cards in the same transcript. */
export function delegationResultFor(
  blocks: readonly Block[],
  runId: string,
): DelegationNoticeSection | undefined {
  const cached = completions.get(blocks);
  if (cached) return cached.get(runId);
  const results = new Map<string, DelegationNoticeSection>();
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i];
    if (block.role !== "user" || block.author?.kind !== "delegation") continue;
    for (const section of delegationNoticeSections(block.text, block.author)) {
      if (section.reason === "completion" && !results.has(section.runId))
        results.set(section.runId, section);
    }
  }
  completions.set(blocks, results);
  return results.get(runId);
}
