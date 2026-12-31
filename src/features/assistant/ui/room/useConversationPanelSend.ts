import { presentRemoteError } from "../../../connections/public/remoteFailure";
import { t } from "../../../../shared/i18n";
import { operationId } from "../../model/assistantClient";
import {
  type ConversationPanelProps,
  type ConversationPanelState,
} from "./useConversationPanelState";
import type { ConversationPanelMessagesState } from "./useConversationPanelMessages";
const actionError = (cause: unknown) => presentRemoteError(cause, { explicit: true });

type SendIntents = ConversationPanelState["requestKey"]["current"];
function readIntents(): SendIntents {
  return JSON.parse(localStorage.getItem("bycoda.assistant.send-intents") ?? "{}");
}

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
      try {
        await settleSend();
      } finally {
        // The Host may have ended the send with its own words just now.
        await load(threadId);
      }
    } catch (cause) {
      setError(actionError(cause));
    }
  }
  /** A kept send identity ends only with the Host's own receipt: answered or refused. */
  async function settleSend() {
    const intent = readIntents()[threadId];
    if (!intent?.environmentId || !threadVisible(threadId)) return;
    const identity = await assistantRequest({ op: "threads.sendIdentity" }, intent.environmentId);
    const expectedHostInstance = identity.sendIdentity?.instanceId;
    if (!expectedHostInstance) return;
    const { sendReceipt } = await assistantRequest(
      {
        op: "threads.sendStatus",
        threadId,
        text: intent.text,
        idempotencyKey: intent.key,
        expectedHostInstance,
        ...(intent.sessionId ? { sessionId: intent.sessionId } : {}),
      },
      intent.environmentId,
    );
    if (!sendReceipt || sendReceipt.status === "unknown")
      throw new Error(
        t("The reply has not been confirmed. Check the conversation before retrying."),
      );
    if (sendReceipt.status === "settled") clearSentDraft(intent.text);
    forgetIntent(intent.key);
    return sendReceipt.status;
  }
  function clearSentDraft(text: string) {
    const current = draftsRef.current;
    if ((current[threadId] ?? "").trim() !== text) return;
    const next = { ...current, [threadId]: "" };
    draftsRef.current = next;
    setDrafts(next);
    flushDrafts();
  }
  function forgetIntent(key: string) {
    delete requestKey.current[threadId];
    const latest = readIntents();
    if (latest[threadId]?.key !== key) return;
    delete latest[threadId];
    localStorage.setItem("bycoda.assistant.send-intents", JSON.stringify(latest));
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
    // A retained intent may already have reached the Host. Its receipt says how it ended; until
    // then nothing is sent, and a text that was answered is never sent a second time.
    if (previous) {
      setPending(true);
      setError("");
      try {
        const ended = await settleSend();
        await load(threadId);
        if (!ended)
          throw new Error(
            t("The reply has not been confirmed. Check the conversation before retrying."),
          );
        if (ended !== "refused" && text === previous.text) return;
      } catch (cause) {
        setError(actionError(cause));
        return;
      } finally {
        setPending(false);
      }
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
      // The Host may already know that no answer will come. Its own words then stand in the
      // conversation, and nothing is left to confirm.
      const ended = await settleSend().catch(() => undefined);
      if (ended === "settled") {
        await load(threadId);
        return;
      }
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
