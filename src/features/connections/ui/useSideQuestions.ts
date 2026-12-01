import { useEffect, useSyncExternalStore } from "react";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import type { Block } from "../../sessions";
import {
  sideQuestionAsked,
  sideQuestionsFor,
  type SideQuestionPorts,
  type SideQuestionThread,
} from "../model/sideQuestions";

const NO_THREADS: SideQuestionThread[] = [];
const noThreads = () => NO_THREADS;
const noChanges = () => () => undefined;

/** The user message a side question is about. Empty when that turn is not loaded. */
const turnIdOf = (turn: Block[]) => turn.find((block) => block.role === "user")?.id;

/**
 * Side questions (`/btw`) of a Host chat, as the props the session pane takes. `enabled` is
 * false while the Host has no side threads, the chat does not exist there yet, or it is offline.
 */
export function useSideQuestions({
  environmentId,
  sessionId,
  enabled,
  ...current
}: SideQuestionPorts & { environmentId: string; sessionId: string; enabled: boolean }) {
  const chat = sessionId ? sideQuestionsFor(environmentId, sessionId) : undefined;
  const threads = useSyncExternalStore(
    chat?.subscribe ?? noChanges,
    chat?.getSnapshot ?? noThreads,
  );
  const request = useStableCallback(current.request) as SideQuestionPorts["request"];
  const budgetBlock = useStableCallback(current.budgetBlock);
  const notify = useStableCallback(current.notify);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- keeps the side questions in step with the Host while this chat is shown and online
  useEffect(
    () => (enabled && chat ? chat.connect({ request, budgetBlock, notify }) : undefined),
    [enabled, chat, request, budgetBlock, notify],
  );
  if (!chat) return {};
  return {
    btwThreads: threads,
    onBtwOpen: chat.refresh,
    onBtwSubmit: (
      paneSessionId: string,
      turn: Block[],
      threadId: string,
      messageId: string,
      text: string,
      model?: string,
      modelSettings?: Record<string, string>,
    ): boolean => {
      const options = { turnId: turnIdOf(turn), model, modelSettings };
      const asked = chat.ask(threadId, messageId, text, options);
      if (asked) sideQuestionAsked(paneSessionId);
      return asked;
    },
    onBtwRetry: (_sessionId: string, _turn: Block[], threadId: string) => chat.retry(threadId),
    onBtwStop: (_sessionId: string, _turn: Block[], threadId: string) => chat.stop(threadId),
    onBtwDelete: (_sessionId: string, _turn: Block[], threadId: string) => chat.delete(threadId),
    onBtwModelChange: (
      _sessionId: string,
      _turn: Block[],
      threadId: string,
      model: string,
      modelSettings: Record<string, string>,
    ) => chat.changeModel(threadId, model, modelSettings),
  };
}
