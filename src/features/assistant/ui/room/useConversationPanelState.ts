import { useAssistantControlSource } from "../../model/useAssistantControlSource";
import { useCallback, useEffect, useRef, useState } from "react";
import { keepDraftBackup, sendDraftBackups } from "../../model/assistantDraftBackups";
import { registerAssistantDraftFlusher } from "../../model/assistantDraftFlush";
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
/** What storage held when the drafts above could not be saved. */
let unsavedDraftsBase: string | null = null;

const THREAD_DRAFTS = "bycoda.assistant.thread-drafts";

function storedDrafts(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(THREAD_DRAFTS) ?? "{}") ?? {};
  } catch {
    return {};
  }
}

export function useConversationPanelState({
  request,
  environmentId,
  snapshot,
  source,
  privacy,
  canSeeProject,
  projectId,
  projects,
  isAppQuitting,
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
    return storedDrafts();
  });
  const draftsRef = useRef(drafts);
  /** The computer each edited conversation belongs to: a later switch must not change it. */
  const draftEnvironments = useRef<Record<string, string>>({});
  function editDraft(text: string) {
    if (isAppQuitting()) return;
    if (environmentId) draftEnvironments.current[threadId] = environmentId;
    draftsRef.current = { ...draftsRef.current, [threadId]: text };
    setDrafts((current) => ({ ...current, [threadId]: text }));
  }
  const [initialSavedDrafts] = useState<string | null>(() =>
    unsavedConversationDrafts ? unsavedDraftsBase : JSON.stringify(drafts),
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
    const edited = draftsRef.current;
    const serialized = JSON.stringify(edited);
    if (serialized === savedDrafts.current && !unsavedConversationDrafts) return;
    try {
      // Another window may have saved since: only this window's changes are written, and text
      // they replace is kept as a backup first.
      const stored = storedDrafts();
      const base: Record<string, string> = JSON.parse(savedDrafts.current ?? "{}");
      let replaced = false;
      for (const id of Object.keys(edited)) {
        const other = stored[id];
        if (edited[id] === base[id] || edited[id] === other) continue;
        if (other && other !== base[id]) {
          // Sending or clearing here says nothing about what was typed there.
          if (!edited[id]) continue;
          const source = draftEnvironments.current[id] ?? currentScope.current.environmentId;
          if (!source) throw new Error("The computer of this draft is unknown.");
          keepDraftBackup({ environmentId: source, threadId: id }, other);
          replaced = true;
        }
        stored[id] = edited[id];
      }
      localStorage.setItem(THREAD_DRAFTS, JSON.stringify(stored));
      savedDrafts.current = serialized;
      unsavedConversationDrafts = undefined;
      draftSaveFailures.current = 0;
      if (report) setDraftSaveError(false);
      // A backup the Host cannot take yet waits in this window's storage.
      if (replaced) sendDraftBackups().catch(() => undefined);
    } catch {
      unsavedConversationDrafts = { ...draftsRef.current };
      unsavedDraftsBase = savedDrafts.current;
      draftSaveFailures.current += 1;
      if (report && draftSaveFailures.current >= 2) setDraftSaveError(true);
    }
  }, []);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Window close waits for this panel's drafts; it is refused while one cannot be saved.
  useEffect(() => {
    let mounted = true;
    const unregister = registerAssistantDraftFlusher(async () => {
      // A later panel owns the drafts once this one is gone.
      if (mounted) {
        draftSaveFailures.current = Math.max(draftSaveFailures.current, 1);
        flushDrafts();
      }
      if (unsavedConversationDrafts)
        throw new Error("An assistant draft could not be saved. Recover it before closing.");
    });
    return () => {
      mounted = false;
      unregister();
    };
  }, [flushDrafts]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Follows drafts another window saved, for conversations with no unsaved edit here.
  useEffect(() => {
    const follow = (event: StorageEvent) => {
      if (event.key !== THREAD_DRAFTS || unsavedConversationDrafts) return;
      const stored = storedDrafts();
      const base: Record<string, string> = JSON.parse(savedDrafts.current ?? "{}");
      const next = { ...draftsRef.current };
      for (const id of Object.keys(stored))
        if (next[id] === base[id]) base[id] = next[id] = stored[id];
      draftsRef.current = next;
      savedDrafts.current = JSON.stringify(base);
      setDrafts(next);
    };
    window.addEventListener("storage", follow);
    return () => window.removeEventListener("storage", follow);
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
    editDraft,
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
