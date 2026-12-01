import { t } from "../../../shared/i18n";
import type { Block, PlanBuildTarget, Session } from "../../sessions";
import { sessionDisplayTitle } from "../../sessions/public/session";
import type {
  ContextualSessionInput,
  ContextualSessionPreview,
  HostDescriptor,
  HostSession,
} from "./protocol";

/** What a new conversation made from a reply needs, as the source's Host knows it. */
export type SessionContext = {
  preview: ContextualSessionPreview;
  source: { sessionId: string; blockId: string; title: string };
  /** The source's checkout, when the new conversation may share it. */
  checkout?: { cwd: string; branch?: string };
};

export type SessionContextRequest = {
  mode: ContextualSessionInput["mode"];
  target: PlanBuildTarget;
  turn: readonly Block[];
};

/** The completed reply of a turn that a Host can make a new conversation from. */
export function replyOf(turn: readonly Block[]): Block | undefined {
  return turn
    .filter(
      (block) =>
        ["assistant", "plan", "tasks"].includes(block.role) &&
        !block.draft &&
        !block.internal &&
        !block.streaming &&
        !!block.text.trim(),
    )
    .pop();
}

/** A managed workspace has one conversation, so only another checkout is shared. */
export function sharedCheckout(
  session: Pick<Session, "workspaceId" | "worktreeCwd" | "branch">,
): SessionContext["checkout"] {
  if (session.workspaceId || !session.worktreeCwd) return undefined;
  return {
    cwd: session.worktreeCwd,
    ...(session.branch ? { branch: session.branch } : {}),
  };
}

/**
 * Asks the Host that owns a conversation for the context of one reply. The pane shows only part of
 * a long conversation, so the Host makes it from the whole one. Nothing is changed or started.
 * `capability` is what the Host needs to take the result.
 */
export async function requestSessionContext(
  { mode, target, turn }: SessionContextRequest,
  owner: {
    descriptor: HostDescriptor | undefined;
    snapshot: HostSession | undefined;
    capability: string;
    request: <T>(method: string, params: unknown) => Promise<T>;
  },
): Promise<SessionContext> {
  const { descriptor, snapshot } = owner;
  if (!descriptor || !snapshot)
    throw new Error(t("Wait for this conversation to load, then try again."));
  if (
    !descriptor.capabilities.includes("sessions.contextual") ||
    !descriptor.capabilities.includes(owner.capability)
  )
    throw new Error(t("Update bycoda on the machine that owns this conversation."));
  const reply = replyOf(turn);
  if (!reply) throw new Error(t("Select a completed reply from this conversation."));
  const preview = await owner.request<ContextualSessionPreview>("sessions.contextual.preview", {
    sessionId: snapshot.session.id,
    sourceBlockId: reply.id,
    expectedRevision: snapshot.revision,
    mode,
    harness: target.harness,
    model: target.model,
    modelSettings: target.modelSettings,
  });
  const checkout = sharedCheckout(snapshot.session);
  return {
    preview,
    source: {
      sessionId: snapshot.session.id,
      blockId: reply.id,
      title: sessionDisplayTitle(snapshot.session.title, snapshot.session.harness),
    },
    ...(checkout ? { checkout } : {}),
  };
}
