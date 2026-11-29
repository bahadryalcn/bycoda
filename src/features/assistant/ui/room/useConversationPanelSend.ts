import { presentRemoteError } from "../../../connections/public/remoteFailure";
import { t } from "../../../../shared/i18n";
import { operationId } from "../../model/assistantClient";
import {
  type ConversationPanelProps,
  type ConversationPanelState,
} from "./useConversationPanelState";
import type { ConversationPanelMessagesState } from "./useConversationPanelMessages";
const actionError = (cause: unknown) => presentRemoteError(cause, { explicit: true });

export type ConversationPanelSendState = ReturnType<typeof useConversationPanelSend>;

export function useConversationPanelSend(
  input: ConversationPanelProps & ConversationPanelState & ConversationPanelMessagesState,
) {
  const {
    assistantRequest,
    threadId,
    threadVisible,
    scope,
    setMessages,
    drafts,
    setDrafts,
    draftsRef,
    setPending,
    pending,
    clearingRef,
    setError,
    requestKey,
    flushDrafts,
    environmentId,
    sessionId,
    isAppQuitting,
    load,
  } = input;

  async function checkConversation() {
    if (isAppQuitting()) return;
    try {
      await load(threadId);
    } catch (cause) {
      setError(actionError(cause));
    }
  }
  async function send() {
    if (isAppQuitting()) return;
    if (!navigator.locks) {
      setError(
        t("The send identity could not be saved. Keep this window open until the result is known."),
      );
      return;
    }
    try {
      await navigator.locks.request(
        "bycoda.assistant.send-intents",
        { ifAvailable: true },
        async (lock) => {
          if (!lock) {
            setError(
              t("The reply has not been confirmed. Check the conversation before retrying."),
            );
            return;
          }
          await sendLocked();
        },
      );
    } catch {
      setError(
        t("The send identity could not be saved. Keep this window open until the result is known."),
      );
    }
  }
  async function sendLocked() {
    const text = (drafts[threadId] ?? "").trim();
    if (!text || pending || clearingRef.current || !threadVisible(threadId)) return;
    let persisted: typeof requestKey.current;
    try {
      persisted = JSON.parse(localStorage.getItem("bycoda.assistant.send-intents") ?? "{}");
      if (!persisted || typeof persisted !== "object" || Array.isArray(persisted))
        throw new Error("Invalid intents");
    } catch {
      setError(
        t("The send identity could not be saved. Keep this window open until the result is known."),
      );
      return;
    }
    requestKey.current = persisted;
    const previous = persisted[threadId];
    // A retained intent may already have reached the Host. Do not dispatch it
    // again merely because the same draft remains visible after an uncertain
    // result; recovery must establish the original outcome first.
    if (previous) {
      setError(t("The reply has not been confirmed. Check the conversation before retrying."));
      return;
    }
    const sourceEnvironment = environmentId;
    if (!sourceEnvironment) {
      setError(
        t(
          "The original computer could not be verified. Keep this draft and reconnect that computer.",
        ),
      );
      return;
    }
    setPending(true);
    setError("");
    const key = operationId();
    const sourceSession = scope === "session" ? sessionId : undefined;
    requestKey.current[threadId] = {
      text,
      key,
      environmentId: sourceEnvironment,
      ...(sourceSession ? { sessionId: sourceSession } : {}),
    };
    try {
      localStorage.setItem("bycoda.assistant.send-intents", JSON.stringify(requestKey.current));
    } catch {
      setError(
        t("The send identity could not be saved. Keep this window open until the result is known."),
      );
      setPending(false);
      return;
    }
    try {
      const result = await assistantRequest(
        {
          op: "threads.send",
          threadId,
          text,
          via: "text",
          idempotencyKey: key,
          ...(sourceSession ? { sessionId: sourceSession } : {}),
        },
        sourceEnvironment,
      );
      if (!result.messages?.some((message) => message.role === "assistant"))
        throw new Error(
          t("The reply has not been confirmed. Check the conversation before retrying."),
        );
      setMessages((current) => {
        const existing = current[threadId] ?? [];
        return {
          ...current,
          [threadId]: [
            ...existing,
            ...result.messages!.filter(
              (message) => !existing.some((item) => item.id === message.id),
            ),
          ],
        };
      });
      const currentDrafts = draftsRef.current;
      const nextDrafts = {
        ...currentDrafts,
        [threadId]: (currentDrafts[threadId] ?? "").trim() === text ? "" : currentDrafts[threadId],
      };
      draftsRef.current = nextDrafts;
      setDrafts(nextDrafts);
      flushDrafts();
      delete requestKey.current[threadId];
      try {
        const latest = JSON.parse(localStorage.getItem("bycoda.assistant.send-intents") ?? "{}");
        if (latest?.[threadId]?.key === key) delete latest[threadId];
        localStorage.setItem("bycoda.assistant.send-intents", JSON.stringify(latest));
      } catch {
        /* A retained receipt remains safe to retry. */
      }
    } catch (cause) {
      setError(actionError(cause));
    } finally {
      setPending(false);
    }
  }

  return {
    checkConversation,
    send,
    sendLocked,
  };
}
