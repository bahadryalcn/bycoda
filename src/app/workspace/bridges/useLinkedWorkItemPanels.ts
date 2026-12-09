import {
  useCallback,
  useContext,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { openExternal } from "../../../platform/tauri/openExternal";
import { parseGithubWorkItemUrl } from "../../../shared/lib/githubWorkItem";
import { pathKey } from "../../../shared/lib/paths";
import type { PullRequestClick } from "../../../features/notifications/model/pullRequestNotification";
import type { LinkedWorkItem, Session } from "../../../features/sessions/model/session";
import type { SessionSummary } from "../../../features/sessions/data/sessionStore";
import {
  completeLinkedWorkItemUpdateCard,
  failLinkedWorkItemUpdateCard,
  pendingLinkedWorkItemUpdateCard,
  type LinkedWorkItemUpdateCard,
} from "../../../features/inbox/model/linkedWorkItemActivity";
import { githubWorkItemThread } from "../../../features/inbox/model/githubTasks";
import type { LinkedSessionUpdate } from "../../../features/inbox/model/linkedSessionUpdates";
import {
  cachedPullRequestLinks,
  isSamePullRequest,
} from "../../../features/pull-requests/public/sessionBadge";
import type { LinkedWorkItemPanelState } from "../helpers/types";

export interface LinkedWorkItemPanelStateResult {
  linkedWorkItemPanels: ReadonlyMap<string, LinkedWorkItemPanelState>;
  setLinkedWorkItemPanels: Dispatch<SetStateAction<ReadonlyMap<string, LinkedWorkItemPanelState>>>;
  linkedWorkItemPanelRequest: MutableRefObject<number>;
  closeLinkedWorkItemPanel: (sessionId: string) => void;
}

/** Linked work-item panel state, keyed by session id. */
export function useLinkedWorkItemPanelState(): LinkedWorkItemPanelStateResult {
  const [linkedWorkItemPanels, setLinkedWorkItemPanels] = useState<
    ReadonlyMap<string, LinkedWorkItemPanelState>
  >(() => new Map());
  const linkedWorkItemPanelRequest = useRef(0);
  const closeLinkedWorkItemPanel = useCallback((sessionId: string) => {
    linkedWorkItemPanelRequest.current += 1;
    setLinkedWorkItemPanels((current) => {
      if (!current.has(sessionId)) return current;
      const next = new Map(current);
      next.delete(sessionId);
      return next;
    });
  }, []);
  return {
    linkedWorkItemPanels,
    setLinkedWorkItemPanels,
    linkedWorkItemPanelRequest,
    closeLinkedWorkItemPanel,
  };
}

export interface RevealLinkedSessionUpdateDeps {
  sessionsRef: MutableRefObject<Session[]>;
  linkedSessionUpdatesRef: MutableRefObject<ReadonlyMap<string, LinkedSessionUpdate>>;
  linkedWorkItemActivityFetches: MutableRefObject<Map<string, number>>;
  setLinkedWorkItemUpdateCard: (
    sessionId: string,
    update: (card: LinkedWorkItemUpdateCard | undefined) => LinkedWorkItemUpdateCard | undefined,
  ) => void;
}

/** Refreshes the linked work-item card of an open session when its update changes. */
export function useRevealLinkedSessionUpdate(deps: RevealLinkedSessionUpdateDeps) {
  const {
    sessionsRef,
    linkedSessionUpdatesRef,
    linkedWorkItemActivityFetches,
    setLinkedWorkItemUpdateCard,
  } = deps;
  return useCallback(
    (sessionId: string, update: LinkedSessionUpdate) => {
      const session = sessionsRef.current.find((entry) => entry.id === sessionId);
      if (!session?.linkedWorkItem) return;
      if (
        session.linkedWorkItemUpdateCard?.updatedAt === update.updatedAt &&
        session.linkedWorkItemUpdateCard.status !== "error"
      ) {
        return;
      }
      if (linkedWorkItemActivityFetches.current.get(sessionId) === update.updatedAt) {
        return;
      }
      const pending = pendingLinkedWorkItemUpdateCard(update);
      linkedWorkItemActivityFetches.current.set(sessionId, update.updatedAt);
      // A stale/error card should not remain visible while fresh details load.
      // The session itself is already open; this request stays fully detached
      // from the navigation path.
      setLinkedWorkItemUpdateCard(sessionId, (current) =>
        current?.updatedAt === update.updatedAt && current.status === "ready" ? current : undefined,
      );

      void githubWorkItemThread(
        session.cwd,
        session.linkedWorkItem.repo,
        session.linkedWorkItem.kind,
        session.linkedWorkItem.number,
        { force: true },
      ).then(
        (thread) => {
          if (linkedWorkItemActivityFetches.current.get(sessionId) !== pending.updatedAt) {
            return;
          }
          linkedWorkItemActivityFetches.current.delete(sessionId);
          if (linkedSessionUpdatesRef.current.get(sessionId)?.updatedAt !== pending.updatedAt) {
            return;
          }
          setLinkedWorkItemUpdateCard(sessionId, () =>
            completeLinkedWorkItemUpdateCard(pending, thread),
          );
        },
        () => {
          if (linkedWorkItemActivityFetches.current.get(sessionId) !== pending.updatedAt) {
            return;
          }
          linkedWorkItemActivityFetches.current.delete(sessionId);
          if (linkedSessionUpdatesRef.current.get(sessionId)?.updatedAt !== pending.updatedAt) {
            return;
          }
          setLinkedWorkItemUpdateCard(sessionId, () => failLinkedWorkItemUpdateCard(pending));
        },
      );
    },
    [setLinkedWorkItemUpdateCard],
  );
}

export interface OpenLinkedWorkItemDeps {
  linkedWorkItemPanelRequest: MutableRefObject<number>;
  setFilePickerOpen: Dispatch<SetStateAction<boolean>>;
  setSettingsOpen: Dispatch<SetStateAction<boolean>>;
  setSearchViewOpen: Dispatch<SetStateAction<boolean>>;
  setNotesViewOpen: Dispatch<SetStateAction<boolean>>;
  setAutomationsViewOpen: Dispatch<SetStateAction<boolean>>;
  setServersViewOpen?: Dispatch<SetStateAction<boolean>>;
  setInboxViewOpen: Dispatch<SetStateAction<boolean>>;
  setLinkedWorkItemPanels: Dispatch<SetStateAction<ReadonlyMap<string, LinkedWorkItemPanelState>>>;
  sessionsRef: MutableRefObject<Session[]>;
  history: SessionSummary[];
  sidebarCwd: string;
  onSelectHistorySession: (sessionId: string) => Promise<unknown>;
}

/**
 * The session a pull request's panel opens beside when the surface has only the pull request
 * (Source Control): the active session, so the user stays in the chat they are in; without one,
 * the first listed session that links it. Undefined when neither exists, and the caller opens the
 * pull request in the browser. `useOpenLinkedWorkItem` pins any item, not only the session's own
 * linked one, so no second panel path is needed.
 */
export function sessionForPullRequest(
  sessions: readonly Pick<SessionSummary, "id" | "linkedWorkItem">[],
  pullRequest: { repo: string; number: number },
  activeSessionId: string | undefined,
  /** The project's cached `pullRequests.links`, when a list badge has read them. */
  links: readonly { sessionId: string; ref: { repo: string; number: number } }[] = [],
): string | undefined {
  if (activeSessionId) return activeSessionId;
  const linking = new Set(
    links.filter((link) => isSamePullRequest(link.ref, pullRequest)).map((link) => link.sessionId),
  );
  return sessions.find(
    (session) =>
      (session.linkedWorkItem?.kind === "pr" &&
        isSamePullRequest(session.linkedWorkItem, pullRequest)) ||
      linking.has(session.id),
  )?.id;
}

/**
 * The session a finished review guide opens beside. A guide belongs to its project, not to a
 * conversation: a session that links the pull request first, then the active session when it is
 * in that project, then the project's most recently active session. Undefined when the project
 * has none, and the caller opens the pull request in the browser.
 */
export function sessionForPullRequestGuide(
  sessions: readonly (Pick<SessionSummary, "id" | "cwd" | "linkedWorkItem"> &
    Partial<Pick<SessionSummary, "lastActivityAt" | "createdAt">>)[],
  pullRequest: { repo: string; number: number },
  cwd: string,
  activeSessionId: string | undefined,
  links: readonly { sessionId: string; ref: { repo: string; number: number } }[] = [],
): string | undefined {
  const linking = sessionForPullRequest(sessions, pullRequest, undefined, links);
  if (linking) return linking;
  const project = pathKey(cwd);
  const inProject = sessions.filter((session) => pathKey(session.cwd) === project);
  if (activeSessionId && inProject.some((session) => session.id === activeSessionId))
    return activeSessionId;
  const recency = (session: (typeof inProject)[number]) =>
    session.lastActivityAt ?? session.createdAt ?? 0;
  return inProject.reduce<(typeof inProject)[number] | undefined>(
    (newest, session) => (!newest || recency(session) > recency(newest) ? session : newest),
    undefined,
  )?.id;
}

export interface OpenPullRequestNotificationDeps {
  /** Opens the conversation; false when it is gone or in a locked group. */
  onOpenApprovalSession: (sessionId: string) => Promise<boolean>;
  onOpenLinkedWorkItem: (
    item: LinkedWorkItem,
    sessionId: string,
    options?: { tab?: "guide" },
  ) => void;
  sessionsRef: MutableRefObject<Session[]>;
  history: SessionSummary[];
  activeSessionId: string | undefined;
}

/**
 * Opens what a pull request notification names: a watch wake opens its conversation with the
 * pull request panel beside it (as the composer's Details does); a finished review guide opens
 * the panel on the Guide tab beside a session of its project. Without such a session the pull
 * request opens in the browser.
 */
export function useOpenPullRequestNotification(deps: OpenPullRequestNotificationDeps) {
  const { onOpenApprovalSession, onOpenLinkedWorkItem, sessionsRef, history, activeSessionId } =
    deps;
  const queryClient = useContext(QueryClientContext);
  return async (click: PullRequestClick): Promise<void> => {
    const item = parseGithubWorkItemUrl(click.url);
    // The listed sessions carry their last activity; open ones the list does not know yet follow.
    const sessions = [
      ...history,
      ...sessionsRef.current.filter((open) => !history.some((entry) => entry.id === open.id)),
    ];
    const sessionId =
      item?.kind !== "pr"
        ? undefined
        : click.kind === "wake"
          ? click.sessionId
          : sessionForPullRequestGuide(
              sessions,
              item,
              click.cwd,
              activeSessionId,
              queryClient ? cachedPullRequestLinks(queryClient, click.cwd) : [],
            );
    if (!item || !sessionId) {
      await openExternal(click.url);
      return;
    }
    if (!(await onOpenApprovalSession(sessionId))) return;
    onOpenLinkedWorkItem(item, sessionId, click.kind === "guide" ? { tab: "guide" } : undefined);
  };
}

/** Opens a session from an inbox work item and pins its linked work-item panel. */
export function useOpenLinkedWorkItem(deps: OpenLinkedWorkItemDeps) {
  const {
    linkedWorkItemPanelRequest,
    setFilePickerOpen,
    setSettingsOpen,
    setSearchViewOpen,
    setNotesViewOpen,
    setAutomationsViewOpen,
    setServersViewOpen,
    setInboxViewOpen,
    setLinkedWorkItemPanels,
    sessionsRef,
    history,
    sidebarCwd,
    onSelectHistorySession,
  } = deps;
  return useCallback(
    (item: LinkedWorkItem, sessionId: string, options?: { tab?: "guide" }) => {
      const request = linkedWorkItemPanelRequest.current + 1;
      linkedWorkItemPanelRequest.current = request;
      setFilePickerOpen(false);
      setSettingsOpen(false);
      setSearchViewOpen(false);
      setNotesViewOpen(false);
      setAutomationsViewOpen(false);
      setServersViewOpen?.(false);
      setInboxViewOpen(false);
      const cwd =
        sessionsRef.current.find((session) => session.id === sessionId)?.cwd ??
        history.find((session) => session.id === sessionId)?.cwd ??
        sidebarCwd;
      void onSelectHistorySession(sessionId).then(() => {
        if (linkedWorkItemPanelRequest.current !== request) return;
        if (!sessionsRef.current.some((session) => session.id === sessionId)) {
          return;
        }
        setLinkedWorkItemPanels((current) => {
          const next = new Map(current);
          // Reinsert the panel so it wins if this workspace tab contains
          // multiple sessions with remembered panels.
          next.delete(sessionId);
          next.set(sessionId, {
            item,
            sessionId,
            cwd,
            ...(options?.tab ? { tab: { name: options.tab, request } } : {}),
          });
          return next;
        });
      });
    },
    [history, onSelectHistorySession, sidebarCwd],
  );
}
