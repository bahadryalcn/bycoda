import { presentRemoteError } from "../../../connections/public/remoteFailure";
import { useEffect } from "react";
import type { AssistantMessage } from "../../../../shared/model/host-contracts/assistant";
import { t } from "../../../../shared/i18n";
import { refreshAssistantSummary } from "../../model/assistantSummaryRefresh";
import type { ConversationPanelProps, ConversationPanelState } from "./useConversationPanelState";
const actionError = (cause: unknown) => presentRemoteError(cause, { explicit: true });

export type ConversationPanelMessagesState = ReturnType<typeof useConversationPanelMessages>;

export function useConversationPanelMessages(
  input: ConversationPanelProps & ConversationPanelState,
) {
  const {
    assistantRequest,
    setThreadId,
    threadId,
    alive,
    currentScope,
    threadVisible,
    summaryScopeVisible,
    mergeThread,
    scope,
    project,
    setMessages,
    setPending,
    setLoadingMessages,
    setLoadedThreads,
    messageLoadSequence: messageLoadSequenceRef,
    pending,
    setSummaryRefreshing,
    summaryPending: summaryPendingRef,
    setSummaryError,
    clearingRef,
    setError,
    setHasMore,
    selected,
    environmentId,
    privacy,
    canSeeProject,
  } = input;

  async function load(id: string, cursor?: Pick<AssistantMessage, "id" | "createdAt">) {
    const sequence = ++messageLoadSequenceRef.current;
    if (!id || !threadVisible(id)) {
      setLoadingMessages(false);
      return;
    }
    setLoadingMessages(true);
    setError("");
    try {
      const capturedEnvironment = environmentId;
      const result = await assistantRequest(
        {
          op: "threads.messages",
          threadId: id,
          limit: 100,
          ...(cursor ? { before: cursor.createdAt, beforeId: cursor.id } : {}),
        },
        capturedEnvironment,
      );
      if (
        !alive.current ||
        sequence !== messageLoadSequenceRef.current ||
        currentScope.current.environmentId !== capturedEnvironment ||
        !threadVisible(id)
      )
        return;
      if (result.thread) mergeThread(result.thread, id, environmentId);
      const list = result.messages ?? [];
      setMessages((current) => ({
        ...current,
        [id]: cursor ? [...list, ...(current[id] ?? [])] : list,
      }));
      setHasMore((current) => ({ ...current, [id]: list.length === 100 }));
      setLoadedThreads((current) => (current[id] ? current : { ...current, [id]: true }));
    } catch (cause) {
      const message = presentRemoteError(cause);
      if (
        message &&
        sequence === messageLoadSequenceRef.current &&
        selected.current === id &&
        threadVisible(id)
      )
        setError(message);
      if (sequence === messageLoadSequenceRef.current)
        setLoadedThreads((current) => (current[id] ? current : { ...current, [id]: true }));
    } finally {
      if (sequence === messageLoadSequenceRef.current) setLoadingMessages(false);
    }
  }
  useEffect(() => {
    load(threadId);
  }, [threadId]);
  async function refreshSummary() {
    const target = { threadId, environmentId, privacyKey: privacy.key };
    if (
      !target.threadId ||
      !target.environmentId ||
      summaryPendingRef.current ||
      clearingRef.current ||
      !summaryScopeVisible(target.threadId)
    )
      return;
    const current = () =>
      alive.current &&
      selected.current === target.threadId &&
      currentScope.current.environmentId === target.environmentId &&
      currentScope.current.privacy.key === target.privacyKey &&
      summaryScopeVisible(target.threadId);
    summaryPendingRef.current = true;
    setSummaryRefreshing(true);
    setSummaryError(null);
    try {
      const thread = await refreshAssistantSummary(
        localStorage,
        target.environmentId,
        target.threadId,
        assistantRequest,
        current,
      );
      if (current()) mergeThread(thread, target.threadId, target.environmentId);
    } catch {
      if (current())
        setSummaryError({
          threadId: target.threadId,
          text: t("Summary refresh could not be confirmed."),
        });
    } finally {
      summaryPendingRef.current = false;
      if (alive.current) setSummaryRefreshing(false);
    }
  }
  async function open(onOpened: () => void) {
    if (pending || clearingRef.current) return;
    if (scope !== "global" && !canSeeProject(project)) return;
    setPending(true);
    setError("");
    try {
      const result = await assistantRequest({
        op: "threads.open",
        ...(scope !== "global" && project ? { projectId: project } : {}),
      });
      if (result.thread) {
        setThreadId(result.thread.id);
        onOpened();
      }
    } catch (cause) {
      setError(actionError(cause));
    } finally {
      setPending(false);
    }
  }

  return {
    load,
    refreshSummary,
    open,
  };
}
