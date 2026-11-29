import { useAssistantControlSource } from "../../model/useAssistantControlSource";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AssistantMessage,
  AssistantSnapshot,
  AssistantThread,
} from "../../../../shared/model/host-contracts/assistant";
import { type ConfirmRequest } from "../../../../shared/ui/ConfirmDialog";
import { visibleAssistantMessages, type AssistantPrivacyScope } from "../../model/assistantPrivacy";
import { type OwnerRequest, type Project } from "./assistantRoomHelpers";

export type ConversationPanelProps = {
  request: OwnerRequest;
  environmentId?: string;
  snapshot: AssistantSnapshot;
  source: AssistantSnapshot;
  privacy: AssistantPrivacyScope;
  canSeeProject: (id: string) => boolean;
  projectId: string;
  projects: readonly Project[];
  sessionId?: string;
  query: string;
  onOpenSession?: (id: string, environmentId?: string) => void | Promise<void>;
  onJob: (id: string) => void;
  isAppQuitting: () => boolean;
};

export type ConversationPanelState = ReturnType<typeof useConversationPanelState>;

let unsavedConversationDrafts: Record<string, string> | undefined;

export function useConversationPanelState({
  request,
  environmentId,
  snapshot,
  source,
  privacy,
  canSeeProject,
  projectId,
  projects,
}: ConversationPanelProps) {
  const [assistantRequest] = useState(() => request);
  const [retainedThreadId, setThreadId] = useState(
    snapshot.threads.find((thread) => !thread.projectId)?.id ?? snapshot.threads[0]?.id ?? "",
  );
  const threadId = snapshot.threads.some((thread) => thread.id === retainedThreadId)
    ? retainedThreadId
    : "";
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const currentScope = useRef({ snapshot, source, privacy, canSeeProject, environmentId });
  currentScope.current = { snapshot, source, privacy, canSeeProject, environmentId };
  function threadVisible(id: string) {
    const thread = currentScope.current.snapshot.threads.find((thread) => thread.id === id);
    return !!thread && (!thread.projectId || currentScope.current.canSeeProject(thread.projectId));
  }
  const roomSourceStatus = useAssistantControlSource(
    threadId && threadVisible(threadId) ? threadId : undefined,
    environmentId,
  );
  function messageVisible(message: AssistantMessage) {
    const current = currentScope.current;
    return (
      threadVisible(message.threadId) &&
      visibleAssistantMessages([message], current.source, current.privacy).length === 1
    );
  }
  const [threadUpdates, setThreadUpdates] = useState<Record<string, AssistantThread>>({});
  const threadUpdatesRef = useRef(threadUpdates);
  threadUpdatesRef.current = threadUpdates;
  function newerThread(left: AssistantThread | undefined, right: AssistantThread | undefined) {
    if (!left) return right;
    if (!right) return left;
    return right.version > left.version ||
      (right.version === left.version &&
        (right.summaryState?.updatedAt ?? 0) > (left.summaryState?.updatedAt ?? 0))
      ? right
      : left;
  }
  function currentThreadFor(id: string) {
    return newerThread(
      currentScope.current.snapshot.threads.find((thread) => thread.id === id),
      threadUpdatesRef.current[id],
    );
  }
  function summaryScopeVisible(id: string) {
    const thread = currentThreadFor(id);
    return (
      threadVisible(id) &&
      !!thread &&
      (!thread.summaryProof ||
        thread.summaryProof.projectIds.every(currentScope.current.canSeeProject))
    );
  }
  function mergeThread(
    thread: AssistantThread,
    expectedId: string,
    expectedEnvironment: string | undefined,
  ) {
    if (
      !alive.current ||
      thread.id !== expectedId ||
      currentScope.current.environmentId !== expectedEnvironment ||
      !threadVisible(expectedId)
    )
      return;
    setThreadUpdates((current) => ({
      ...current,
      [expectedId]: newerThread(current[expectedId], thread)!,
    }));
  }
  const initialProject = projects.some((item) => (item.id ?? item.path) === projectId)
    ? projectId
    : (projects[0]?.id ?? projects[0]?.path ?? "");
  const [scope, setScope] = useState("global");
  const [project, setProject] = useState(initialProject);
  const [messages, setMessages] = useState<Record<string, AssistantMessage[]>>({});
  const [drafts, setDrafts] = useState<Record<string, string>>(() => {
    if (unsavedConversationDrafts) return { ...unsavedConversationDrafts };
    try {
      return JSON.parse(localStorage.getItem("bycoda.assistant.thread-drafts") ?? "{}");
    } catch {
      return {};
    }
  });
  const draftsRef = useRef(drafts);
  const [initialSavedDrafts] = useState<string | null>(() =>
    unsavedConversationDrafts ? null : JSON.stringify(drafts),
  );
  const savedDrafts = useRef(initialSavedDrafts);
  const maximumDraftTimer = useRef<number | undefined>(undefined);
  /** Consecutive failed local saves: the notice appears on the second, because every edit retries. */
  const draftSaveFailures = useRef(0);
  const [draftSaveError, setDraftSaveError] = useState(!!unsavedConversationDrafts);
  const [operationPending, setPending] = useState(false);
  const [loadingMessages, setLoadingMessages] = useState(false);
  /** Threads whose first page of messages has finished loading (successfully or not). */
  const [loadedThreads, setLoadedThreads] = useState<Record<string, boolean>>({});
  const messageLoadSequence = useRef(0);
  const pending = operationPending || loadingMessages;
  const [clearing, setClearing] = useState(false);
  const [threadMenu, setThreadMenu] = useState<HTMLElement | null>(null);
  const [summaryRefreshing, setSummaryRefreshing] = useState(false);
  const summaryPending = useRef(false);
  const [summaryError, setSummaryError] = useState<{ threadId: string; text: string } | null>(null);
  const clearingRef = useRef(false);
  const searchEpoch = useRef(0);
  const [errorState, setErrorState] = useState({ key: privacy.key, text: "" });
  /** The message the panel shows, already a sentence written for the owner. */
  const notice = errorState.key === privacy.key ? errorState.text : "";
  function setError(text: string) {
    setErrorState({ key: privacy.key, text });
  }
  const [confirm, setConfirmState] = useState<ConfirmRequest | null>(null);
  const confirmScope = useRef(privacy.key);
  function setConfirm(request: ConfirmRequest | null) {
    confirmScope.current = privacy.key;
    setConfirmState(request);
  }
  const [hasMore, setHasMore] = useState<Record<string, boolean>>({});
  const selected = useRef(threadId);
  selected.current = threadId;
  const [initialRequestKeys] = useState<
    Record<string, { text: string; key: string; environmentId?: string; sessionId?: string }>
  >(() => {
    try {
      return JSON.parse(localStorage.getItem("bycoda.assistant.send-intents") ?? "{}");
    } catch {
      return {};
    }
  });
  const requestKey = useRef(initialRequestKeys);
  const flushDrafts = useCallback((report = true) => {
    if (maximumDraftTimer.current !== undefined) {
      window.clearTimeout(maximumDraftTimer.current);
      maximumDraftTimer.current = undefined;
    }
    const serialized = JSON.stringify(draftsRef.current);
    if (serialized === savedDrafts.current) return;
    try {
      localStorage.setItem("bycoda.assistant.thread-drafts", serialized);
      savedDrafts.current = serialized;
      unsavedConversationDrafts = undefined;
      draftSaveFailures.current = 0;
      if (report) setDraftSaveError(false);
    } catch {
      unsavedConversationDrafts = { ...draftsRef.current };
      draftSaveFailures.current += 1;
      if (report && draftSaveFailures.current >= 2) setDraftSaveError(true);
    }
  }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => flushDrafts(), 400);
    maximumDraftTimer.current ??= window.setTimeout(() => flushDrafts(), 2000);
    return () => window.clearTimeout(timer);
  }, [drafts, flushDrafts]);
  useEffect(() => {
    // The window may close next, so a failed save here is reported at once instead of retried.
    const flush = () => {
      draftSaveFailures.current = Math.max(draftSaveFailures.current, 1);
      flushDrafts();
    };
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flushDrafts(false);
    };
  }, [flushDrafts]);
  useEffect(() => () => flushDrafts(false), [threadId, flushDrafts]);

  return {
    assistantRequest,
    retainedThreadId,
    setThreadId,
    threadId,
    alive,
    currentScope,
    threadVisible,
    roomSourceStatus,
    messageVisible,
    threadUpdates,
    setThreadUpdates,
    threadUpdatesRef,
    newerThread,
    currentThreadFor,
    summaryScopeVisible,
    mergeThread,
    initialProject,
    scope,
    setScope,
    project,
    setProject,
    messages,
    setMessages,
    drafts,
    setDrafts,
    draftsRef,
    initialSavedDrafts,
    savedDrafts,
    maximumDraftTimer,
    draftSaveError,
    setDraftSaveError,
    operationPending,
    setPending,
    loadingMessages,
    setLoadingMessages,
    loadedThreads,
    setLoadedThreads,
    messageLoadSequence,
    pending,
    clearing,
    setClearing,
    threadMenu,
    setThreadMenu,
    summaryRefreshing,
    setSummaryRefreshing,
    summaryPending,
    summaryError,
    setSummaryError,
    clearingRef,
    searchEpoch,
    errorState,
    setErrorState,
    notice,
    setError,
    confirm,
    setConfirmState,
    confirmScope,
    setConfirm,
    hasMore,
    setHasMore,
    selected,
    initialRequestKeys,
    requestKey,
    flushDrafts,
  };
}
