import type { ReactNode } from "react";
import { useT } from "../../../shared/i18n";
import {
  LiveBackgroundLayer,
  useLiveBackground,
  type LiveBackground,
} from "../../settings/public/LiveBackgroundCanvas";
import { useSessionSshActivity } from "../hooks/useSessionSshActivity";
import { useDelegatedCardBlocks } from "../model/reactiveReads";
import type { Block, Session } from "../model/session";
import { usePaneSession, usePaneSessionBlocks } from "../model/sessionsStore";
import { sshTranscript } from "../model/sshTranscript";

/**
 * The live blocks of a session, for the parts of a pane that follow streamed
 * text. The pane itself renders from a session that ignores that text, so only
 * this component re-renders on a frame. While `enabled` is off it reads
 * `fallback` instead of subscribing to the session store.
 */
export function LiveSessionBlocks({
  sessionId,
  visible,
  enabled,
  fallback,
  delegatedCards = false,
  sshActivityServerId,
  children,
}: {
  sessionId: string;
  visible: boolean;
  enabled: boolean;
  fallback: Block[];
  /** The transcript shows this session's delegated runs as cards. */
  delegatedCards?: boolean;
  sshActivityServerId?: string;
  children: (blocks: Block[]) => ReactNode;
}) {
  const live = usePaneSessionBlocks(sessionId, visible, enabled) ?? fallback;
  const blocks = useDelegatedCardBlocks(sessionId, live, delegatedCards);
  const sshActivity = useSessionSshActivity(sessionId, visible ? sshActivityServerId : undefined);
  const t = useT();
  return <>{children(sshTranscript(blocks, sshActivity, t))}</>;
}

/** The animated chat background, driven by the streamed text of the live session. */
export function LiveSessionBackground({
  sessionId,
  fallback,
  follow,
  active,
  visible,
}: {
  sessionId: string;
  fallback: Session;
  /** False for a remote session, whose current state is `fallback`. */
  follow: boolean;
  active: boolean;
  visible: boolean;
}) {
  const effect = useLiveBackground();
  // Keep the scene and its live transcript subscription only while it can paint.
  if (!visible || effect === "none") return null;
  return follow ? (
    <FollowedSessionBackground
      sessionId={sessionId}
      fallback={fallback}
      effect={effect}
      active={active}
    />
  ) : (
    sessionBackground(fallback, effect, active)
  );
}

function FollowedSessionBackground({
  sessionId,
  fallback,
  effect,
  active,
}: {
  sessionId: string;
  fallback: Session;
  effect: LiveBackground;
  active: boolean;
}) {
  const live = usePaneSession(sessionId, true);
  return sessionBackground(live ?? fallback, effect, active);
}

function sessionBackground(session: Session, effect: LiveBackground, active: boolean) {
  return (
    <LiveBackgroundLayer
      effect={effect}
      active={active}
      speech={streamingReplyLength(session)}
      activity={liveTurnActivity(session)}
    />
  );
}

/** Length of the assistant reply currently streaming, or -1 when none is. */
export function streamingReplyLength(session: Session): number {
  const last = session.blocks[session.blocks.length - 1];
  return session.busy && last?.role === "assistant" && last.streaming ? last.text.length : -1;
}

/**
 * Everything the running turn has streamed since the latest user message:
 * reply, reasoning and tool progress. Each step also counts as a short burst,
 * so the live background reacts to tool calls that stream no text. -1 when idle.
 */
function liveTurnActivity(session: Session): number {
  if (!session.busy) return -1;
  let length = 0;
  for (let i = session.blocks.length - 1; i >= 0; i--) {
    const block = session.blocks[i];
    if (block.role === "user") break;
    length += 12 + block.text.length + (block.tool?.detail?.length ?? 0);
  }
  return length;
}
