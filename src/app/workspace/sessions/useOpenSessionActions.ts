import { workspaceFailureDetail } from "../../model/workspaceActionError";
import {
  remoteSessionOwnershipKey,
  reserveSessionWindow,
} from "../../model/sessionWindowOwnership";
import {
  useCallback,
  useEffect,
  useRef,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import { t } from "../../../shared/i18n";
import { toast } from "../../../shared/ui/ToastRegion";
import { getSessions } from "../../../features/sessions/model/sessionsStore";
import {
  delegationParentOf,
  isDelegatedChildOf,
} from "../../../features/sessions/model/delegatedAgents";
import { hostSessionBinding } from "../../../features/connections/public/sessionExecutionBinding";
import { requestViewDelegated } from "../../../features/sessions/ui/delegatedFocus";
import { subscribeSideQuestionAsked } from "../../../features/connections/public/sideQuestions";
import { remoteSessionFor } from "../../../features/connections/public/connections";
import { parseRemotePath } from "../../../features/connections/public/remoteProjects";
import {
  remoteExecutionEnvironment,
  remoteSessionProjectKey,
} from "../../../features/connections/model/sessionMachineTarget";
import { subscribeComposerDrafts } from "../../../features/sessions/model/draftCache";
import {
  hasSessionDraft,
  keepSessionTab,
  openSessionPreview,
  sessionNeedsKeptTab,
} from "../../../features/workspace/model/sessionPreview";
import type { orchestrator } from "../../../features/orchestration/model/orchestration";
import { type Session } from "../../../features/sessions/model/session";
import { type LinkedSessionUpdate } from "../../../features/inbox/model/linkedSessionUpdates";
import {
  withRoomPrivacyMutation,
  type PrivacyMutationToken,
} from "../../../features/group-lock/model/roomPrivacyProjection";
import { leafIds, newTab, type WorkspaceTab } from "../../../features/workspace/model/layout";
import {
  planOpenSessionsSideBySide,
  SIDE_BY_SIDE_LIMIT,
} from "../../../features/workspace/model/workspaceTabGroups";

export interface OpenSessionActionsDeps {
  sessions: Session[];
  tabsRef: MutableRefObject<WorkspaceTab[]>;
  setTabs: (update: WorkspaceTab[] | ((previous: WorkspaceTab[]) => WorkspaceTab[])) => void;
  setActiveTabId: (id: string) => void;
  setProjectTerminalFocused: Dispatch<SetStateAction<boolean>>;
  setComposerFocused: Dispatch<SetStateAction<boolean>>;
  setInspectedWorkerId: Dispatch<SetStateAction<string | null>>;
  followProject: (cwd: string | null | undefined, token?: PrivacyMutationToken) => void;
  appendTab: (tab: WorkspaceTab, cwd?: string) => void;
  insertBesideActive: (prev: WorkspaceTab[], tab: WorkspaceTab, cwd?: string) => WorkspaceTab[];
  ensureOpenSession: (sessionId: string) => Promise<Session | null>;
  focusOpenSession: (sessionId: string, token?: PrivacyMutationToken) => boolean;
  replaceBlankPaneWithSession: (session: Session) => boolean;
  linkedSessionUpdatesRef: MutableRefObject<ReadonlyMap<string, LinkedSessionUpdate>>;
  revealLinkedSessionUpdate: (sessionId: string, update: LinkedSessionUpdate) => void;
  orchestrator: typeof orchestrator;
  workspaceNavigation: { cancel: () => void; captureRequest?: () => () => boolean };
}

/** Every window claims another computer's session by its Host identity, not by its own tab id. */
function windowKeys(session: Session): string[] {
  const remoteId = remoteExecutionEnvironment(session) && remoteSessionFor(session.id);
  return remoteId
    ? [session.id, remoteSessionOwnershipKey(remoteSessionProjectKey(session), remoteId)]
    : [session.id];
}

/** Opens a history session in the workspace, or several side by side in one tab. */
export function useOpenSessionActions({
  sessions,
  tabsRef,
  setTabs,
  setActiveTabId,
  setProjectTerminalFocused,
  setComposerFocused,
  setInspectedWorkerId,
  followProject,
  appendTab,
  insertBesideActive,
  ensureOpenSession,
  focusOpenSession,
  replaceBlankPaneWithSession,
  linkedSessionUpdatesRef,
  revealLinkedSessionUpdate,
  orchestrator,
  workspaceNavigation,
}: OpenSessionActionsDeps) {
  const openRequest = useRef(0);
  useEffect(
    () => () => {
      openRequest.current++;
    },
    [],
  );
  const onKeepSession = useCallback(
    (sessionId: string) => {
      // Every keystroke in a chat lands here, and a tab write walks every session.
      // Skip it when the committed tabs show this chat without a preview. A preview tab
      // that is written but not committed yet is not shown there, so it still goes through.
      const committed = tabsRef.current;
      if (
        !committed.some((tab) => tab.previewSessionId === sessionId) &&
        committed.some((tab) => leafIds(tab.layout).includes(sessionId))
      )
        return;
      setTabs((tabs) => {
        if (!tabs.some((tab) => tab.previewSessionId === sessionId)) return tabs;
        return tabs.map((tab) => (tab.previewSessionId === sessionId ? keepSessionTab(tab) : tab));
      });
    },
    [setTabs, tabsRef],
  );
  useEffect(
    () =>
      subscribeComposerDrafts((id) => {
        if (hasSessionDraft(id)) onKeepSession(id);
      }),
    [onKeepSession],
  );
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- keeps a preview tab when the owner asks a side question in it, which changes nothing in its session
  useEffect(() => subscribeSideQuestionAsked(onKeepSession), [onKeepSession]);
  useEffect(() => {
    for (const tab of tabsRef.current) {
      if (
        tab.previewSessionId &&
        sessionNeedsKeptTab(sessions.find((session) => session.id === tab.previewSessionId))
      )
        onKeepSession(tab.previewSessionId);
    }
  }, [sessions, onKeepSession, tabsRef]);

  const onSelectHistorySession = useCallback(
    async (
      sessionId: string,
      options?: {
        preview?: boolean;
        isCurrent?: () => boolean;
        /**
         * The conversation does not exist here or cannot be shown. Not called when a newer
         * request replaced this one, or when a notice already says what failed.
         */
        onUnavailable?: () => void;
        /**
         * This window put this conversation on screen. Not called when another window has it, or
         * when its parent or lead opened instead.
         */
        onShown?: (sessionId: string) => void;
        workspaceRequestId?: string;
        privacyToken?: PrivacyMutationToken;
      },
    ): Promise<boolean> => {
      if (options?.workspaceRequestId && !options.privacyToken)
        return withRoomPrivacyMutation(
          (token) =>
            onSelectHistorySession(sessionId, {
              ...options,
              workspaceRequestId: undefined,
              privacyToken: token,
            }),
          options.workspaceRequestId,
        );
      const request = ++openRequest.current;
      workspaceNavigation.cancel();
      const navigationCurrent = workspaceNavigation.captureRequest?.() ?? (() => true);
      const isCurrent = () => navigationCurrent() && options?.isCurrent?.() !== false;
      const notOpened = (): false => {
        if (request === openRequest.current && isCurrent()) options?.onUnavailable?.();
        return false;
      };
      let session = await ensureOpenSession(sessionId);
      if (
        request !== openRequest.current ||
        !isCurrent() ||
        !session ||
        // The owner can open a discussion from a list. A Room never can.
        (session.inboxAsk && options?.privacyToken)
      ) {
        if (options?.privacyToken) throw new Error("Room session is unavailable.");
        return notOpened();
      }
      let delegatedChild: string | undefined;
      const delegation = delegationParentOf(session);
      if (delegation) {
        const child = session;
        let candidateIds: string[];
        try {
          const binding = hostSessionBinding(child);
          if (binding) {
            // A local session's shell carries the Host's own id, so the parent is addressed directly.
            candidateIds = [delegation.parentSessionId];
          } else if (parseRemotePath(child.cwd)) {
            if (!remoteSessionFor(child.id)) return notOpened();
            candidateIds = getSessions()
              .filter(
                (candidate) =>
                  candidate.cwd === child.cwd &&
                  remoteSessionFor(candidate.id) === delegation.parentSessionId,
              )
              .map((candidate) => candidate.id);
          } else candidateIds = [delegation.parentSessionId];
        } catch {
          return notOpened();
        }
        if (candidateIds.length !== 1 || candidateIds[0] === child.id) return notOpened();
        const parent = await ensureOpenSession(candidateIds[0]);
        if (
          request !== openRequest.current ||
          !isCurrent() ||
          !parent ||
          parent.inboxAsk ||
          // A subagent's own subagent is reached through its parent's sheet.
          delegationParentOf(parent) ||
          !isDelegatedChildOf(child, parent)
        )
          return notOpened();
        delegatedChild = child.id;
        session = parent;
      }
      const delegatedParentId = session.id;
      const revealDelegated = () => {
        if (delegatedChild) requestViewDelegated(delegatedParentId, delegatedChild);
      };
      let inspectedWorkerId: string | undefined;
      const parentId = session.orchestrationLeadId ?? orchestrator.forSession(session.id)?.leadId;
      if (parentId && parentId !== session.id) {
        session = await ensureOpenSession(parentId);
        if (
          request !== openRequest.current ||
          !isCurrent() ||
          !session ||
          delegationParentOf(session)
        ) {
          if (options?.privacyToken) throw new Error("Room session is unavailable.");
          return notOpened();
        }
        inspectedWorkerId = sessionId;
      }
      const shownId = session.id;
      const shown = () => {
        if (!delegatedChild && !inspectedWorkerId) options?.onShown?.(shownId);
      };
      const linkedUpdate = linkedSessionUpdatesRef.current.get(session.id);
      const follow = (cwd: string) =>
        options?.privacyToken ? followProject(cwd, options.privacyToken) : followProject(cwd);
      if (
        options?.privacyToken
          ? focusOpenSession(session.id, options.privacyToken)
          : focusOpenSession(session.id)
      ) {
        revealDelegated();
        if (inspectedWorkerId) setInspectedWorkerId(inspectedWorkerId);
        if (!options?.preview) onKeepSession(session.id);
        if (linkedUpdate) revealLinkedSessionUpdate(session.id, linkedUpdate);
        shown();
        return true;
      }
      let release: Awaited<ReturnType<typeof reserveSessionWindow>>;
      try {
        release = await reserveSessionWindow(windowKeys(session), inspectedWorkerId);
      } catch (error) {
        if (options?.privacyToken) throw error;
        toast.show({
          tone: "warning",
          title: t("Could not open this conversation"),
          message: workspaceFailureDetail(error),
        });
        return false;
      }
      if (!release) {
        if (options?.privacyToken) throw new Error("Room session ownership is unavailable.");
        // Another window owns the conversation and was focused: it did open, there.
        return true;
      }
      let retained = false;
      try {
        if (request !== openRequest.current || !isCurrent()) {
          if (options?.privacyToken) throw new Error("Room session open was superseded.");
          return false;
        }
        if (inspectedWorkerId) setInspectedWorkerId(inspectedWorkerId);
        if (options?.preview) {
          const replacement = openSessionPreview(tabsRef.current, session, getSessions());
          if (replacement) {
            tabsRef.current = replacement.tabs;
            setTabs(replacement.tabs);
            setActiveTabId(replacement.tab.id);
            follow(session.cwd);
            setComposerFocused(true);
            if (linkedUpdate) revealLinkedSessionUpdate(session.id, linkedUpdate);
            revealDelegated();
            shown();
            retained = true;
            return true;
          }
        }
        if (replaceBlankPaneWithSession(session)) {
          const id = session.id;
          if (options?.preview && !sessionNeedsKeptTab(session)) {
            setTabs((tabs) =>
              tabs.map((tab) =>
                tab.focusedId === id && tab.layout.type === "leaf"
                  ? { ...tab, previewSessionId: id }
                  : tab,
              ),
            );
          }
          follow(session.cwd);
          if (linkedUpdate) revealLinkedSessionUpdate(session.id, linkedUpdate);
          revealDelegated();
          shown();
          retained = true;
          return true;
        }
        const tab = {
          ...newTab(session.id),
          ...(options?.preview && !sessionNeedsKeptTab(session)
            ? { previewSessionId: session.id }
            : {}),
        };
        appendTab(tab, session.cwd);
        setActiveTabId(tab.id);
        follow(session.cwd);
        setComposerFocused(true);
        if (linkedUpdate) revealLinkedSessionUpdate(session.id, linkedUpdate);
        revealDelegated();
        shown();
        retained = true;
        return true;
      } finally {
        await release(retained).catch((error) =>
          console.error("Conversation ownership release failed", error),
        );
      }
    },
    [
      appendTab,
      ensureOpenSession,
      focusOpenSession,
      followProject,
      replaceBlankPaneWithSession,
      revealLinkedSessionUpdate,
      onKeepSession,
      tabsRef,
      setTabs,
      setActiveTabId,
      setComposerFocused,
      setInspectedWorkerId,
      workspaceNavigation.cancel,
      workspaceNavigation.captureRequest,
    ],
  );

  /** Open several history sessions together as a grid in one new tab. */
  const onOpenSessionsSideBySide = useCallback(
    async (
      sessionIds: string[],
      options?: { isCurrent?: () => boolean; requireAll?: boolean },
    ): Promise<boolean> => {
      const wanted = [...new Set(sessionIds)];
      if (wanted.length > SIDE_BY_SIDE_LIMIT) {
        toast.show({
          tone: "warning",
          message: t("Select at most {p0} sessions to open side by side.", {
            p0: SIDE_BY_SIDE_LIMIT,
          }),
        });
        return false;
      }
      if (wanted.length === 0) return false;
      workspaceNavigation.cancel();
      const request = ++openRequest.current;
      const navigationCurrent = workspaceNavigation.captureRequest?.() ?? (() => true);
      const isCurrent = () => navigationCurrent() && options?.isCurrent?.() !== false;
      const loaded = await Promise.all(wanted.map((id) => ensureOpenSession(id)));
      if (request !== openRequest.current || !isCurrent()) return false;
      const opened = loaded.filter(
        (session): session is Session =>
          !!session && !session.inboxAsk && !delegationParentOf(session),
      );
      if (!opened.length || (options?.requireAll && opened.length !== wanted.length)) return false;
      if (opened.length === 1) {
        return onSelectHistorySession(opened[0].id, options);
      }
      let release: Awaited<ReturnType<typeof reserveSessionWindow>>;
      try {
        release = await reserveSessionWindow(opened.flatMap(windowKeys));
      } catch (error) {
        toast.show({
          tone: "warning",
          title: t("Could not open these conversations side by side"),
          message: workspaceFailureDetail(error),
        });
        return false;
      }
      if (!release) return false;
      let retained = false;
      try {
        if (request !== openRequest.current || !isCurrent()) return false;
        const plan = planOpenSessionsSideBySide({
          tabs: tabsRef.current,
          sessionIds: opened.map((session) => session.id),
        });
        if (!plan) return false;
        const cwd = opened[0].cwd;
        const next = insertBesideActive(plan.tabs, plan.tab, cwd);
        tabsRef.current = next;
        setTabs(next);
        setActiveTabId(plan.tab.id);
        setProjectTerminalFocused(false);
        followProject(cwd);
        setComposerFocused(true);
        retained = true;
        return true;
      } finally {
        await release(retained).catch((error) =>
          console.error("Conversation ownership release failed", error),
        );
      }
    },
    [
      ensureOpenSession,
      followProject,
      insertBesideActive,
      onSelectHistorySession,
      tabsRef,
      setTabs,
      setActiveTabId,
      setProjectTerminalFocused,
      setComposerFocused,
      workspaceNavigation.cancel,
      workspaceNavigation.captureRequest,
    ],
  );

  const onPreviewHistorySession = useCallback(
    (id: string, options?: { keepOpen?: boolean }) =>
      onSelectHistorySession(id, { preview: !options?.keepOpen }),
    [onSelectHistorySession],
  );

  return {
    onSelectHistorySession,
    onPreviewHistorySession,
    onKeepSession,
    onOpenSessionsSideBySide,
  };
}
