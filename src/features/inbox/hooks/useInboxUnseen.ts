import { INBOX_BACKGROUND_POLL_MS, INBOX_HIDDEN_POLL_MS } from "../model/inboxPolling";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  githubWorkItem,
  inboxListCacheKey,
  inboxItemKey,
  inboxProjectsForRail,
  listInboxItems,
  type GithubWorkItem,
  type InboxItem,
  type InboxQuery,
  type InboxProvider,
} from "../model/githubTasks";
import {
  applyInboxFilters,
  inboxFetchState,
  loadInboxFilters,
  pruneInboxFilters,
} from "../model/inboxFilters";
import { inboxBackgroundRead } from "../model/inboxBackgroundRead";
import {
  inboxHasUnseenItems,
  rememberInboxItems,
  markInboxItemsSeen,
  seedInboxSeenIfNeeded,
  subscribeInboxSeen,
  type InboxSeenEntry,
} from "../model/inboxSeen";
import {
  linkedSessionUpdates,
  linkedWorkItemTargets,
  linkedWorkItemUpdateKey,
  type LinkedSessionUpdate,
  type LinkedWorkItemTarget,
} from "../model/linkedSessionUpdates";
import {
  markLinkedSessionUpdateSeen,
  linkedSessionSeenAt,
  subscribeLinkedSessionSeen,
} from "../model/linkedSessionSeen";
import { readHiddenLinearTeamIds } from "../model/linear";
import {
  JIRA_CHANGE_EVENT,
  readHiddenJiraProjectIds,
  jiraBackgroundSyncEnabled,
} from "../model/jira";
import type { RecentProject } from "../../projects/model/recents";
import type { SessionSummary } from "../../sessions/data/sessionStore";
import { playCue } from "../../settings/model/sounds";
import { InboxNotificationTracker, inboxNotificationSubject } from "../model/inboxNotifications";
import {
  InboxTransitionTracker,
  resolveMissingTransitions,
  type InboxTransition,
} from "../model/inboxTransitions";
import { rememberInboxNotificationProjects } from "../../notifications/model/notificationProjects";
import {
  allowsProjectNotificationIndicator,
  loadNotificationPreferences,
  subscribeNotificationPreferences,
  type NotificationSubject,
} from "../../notifications/model/notificationPreferences";
import { consumeInboxSelfActivity, subscribeInboxSelfActivity } from "../model/inboxSelfActivity";
import { pullRequestRequest } from "../../pull-requests/public/panel";
import { PULL_REQUEST_LIMITS } from "../../../shared/model/host-contracts/pull-requests";
import { githubPullRequestRef, workItemFromSnapshot } from "../model/pullRequestReads";

export const POLL_MS = INBOX_BACKGROUND_POLL_MS;
/** While the window is hidden or in the tray: notifications, the tray badge
 * and Inbox automations still ride this refresh, but a few minutes of latency
 * is acceptable and it reads through the freshness cache instead of forcing. */
export const HIDDEN_POLL_MS = INBOX_HIDDEN_POLL_MS;
const FALLBACK_REFRESH_MS = INBOX_BACKGROUND_POLL_MS;
const MAX_CONCURRENT_LOOKUPS = 3;
const SNAPSHOT_BATCH = PULL_REQUEST_LIMITS.snapshotRefs;

type ProjectSeenEntry = InboxSeenEntry & NotificationSubject;

type PollFn = (force: boolean) => Promise<void>;
/** Pull state shared by every run of the poll effect, so replacing a run never overlaps the network read of the last one. */
type PollState = {
  pulling: boolean;
  /** The pull currently in flight. */
  owner: PollFn | null;
  pending: boolean;
  pendingForce: boolean;
  /** The live run's pull; a queued refresh goes only to it, never to a replaced run. */
  run: PollFn | null;
};

function seenEntries(items: readonly InboxItem[]): ProjectSeenEntry[] {
  return items.map((item) => ({
    key: inboxItemKey(item),
    updatedAt: item.updatedAt,
    ...inboxNotificationSubject(item),
  }));
}

function mergeSnapshots(
  current: ReadonlyMap<string, GithubWorkItem>,
  snapshots: readonly (readonly [string, GithubWorkItem])[],
): ReadonlyMap<string, GithubWorkItem> {
  let next: Map<string, GithubWorkItem> | undefined;
  for (const [key, item] of snapshots) {
    if (current.get(key)?.updatedAt === item.updatedAt) continue;
    next ??= new Map(current);
    next.set(key, item);
  }
  return next ?? current;
}

/**
 * Linked pull requests come from the Host's cached snapshots (batched per call), so the
 * background refresh never reads GitHub for them itself. A failed batch is retried by the
 * next shared Inbox poll.
 */
async function fetchPullRequestUpdates(
  cwd: string,
  targets: readonly LinkedWorkItemTarget[],
): Promise<Array<readonly [string, GithubWorkItem]>> {
  const results: Array<readonly [string, GithubWorkItem]> = [];
  const wanted = targets.flatMap((target) => {
    const ref = githubPullRequestRef(target.item.repo, target.item.number);
    return ref ? [{ key: target.key, ref }] : [];
  });
  for (let start = 0; start < wanted.length; start += SNAPSHOT_BATCH) {
    const batch = wanted.slice(start, start + SNAPSHOT_BATCH);
    try {
      const { snapshots } = await pullRequestRequest(cwd, "pullRequests.snapshot", {
        refs: batch.map((entry) => entry.ref),
      });
      batch.forEach((entry, index) => {
        const snapshot = snapshots[index];
        if (!snapshot || "error" in snapshot) return;
        if (Number.isFinite(Date.parse(snapshot.updatedAt)))
          results.push([entry.key, workItemFromSnapshot(snapshot)]);
      });
    } catch {
      // The next shared Inbox poll retries missing items.
    }
  }
  return results;
}

async function fetchFallbackUpdates(
  cwd: string,
  allTargets: readonly LinkedWorkItemTarget[],
): Promise<Array<readonly [string, GithubWorkItem]>> {
  const pullRequests = allTargets.filter((target) => target.item.kind === "pr");
  const targets = allTargets.filter((target) => target.item.kind !== "pr");
  const results: Array<readonly [string, GithubWorkItem]> =
    pullRequests.length > 0 ? await fetchPullRequestUpdates(cwd, pullRequests) : [];
  let cursor = 0;
  const worker = async () => {
    while (cursor < targets.length) {
      const target = targets[cursor++];
      if (!target) return;
      try {
        const item = await githubWorkItem(
          cwd,
          target.item.repo,
          target.item.kind,
          target.item.number,
          { force: true },
        );
        if (Number.isFinite(Date.parse(item.updatedAt))) {
          results.push([target.key, item]);
        }
      } catch {
        // The next shared Inbox poll retries missing items.
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(MAX_CONCURRENT_LOOKUPS, targets.length) }, worker),
  );
  return results;
}

export type InboxActivity = {
  unseen: boolean;
  linkedSessionUpdateIds: ReadonlySet<string>;
  linkedSessionUpdates: ReadonlyMap<string, LinkedSessionUpdate>;
};

/** One background refresh supplies both the Inbox badge and linked sessions. */
export function useInboxActivity(
  recents: RecentProject[],
  cwd: string,
  sessions: readonly SessionSummary[],
  options?: {
    /** Newly appeared items, and GitHub items that changed state. */
    onActivity?: (appeared: InboxItem[], transitions: InboxTransition[]) => void;
  },
): InboxActivity {
  const [unseen, setUnseen] = useState(false);
  const [workItems, setWorkItems] = useState<ReadonlyMap<string, GithubWorkItem>>(() => new Map());
  const [linkedSeenRevision, setLinkedSeenRevision] = useState(0);
  const [notificationRevision, setNotificationRevision] = useState(0);
  const entriesRef = useRef<ProjectSeenEntry[]>([]);
  const notifications = useRef(new InboxNotificationTracker());
  const transitions = useRef(new InboxTransitionTracker());
  const sessionsRef = useRef(sessions);
  const onActivityRef = useRef(options?.onActivity);
  const fallbackFetchedAt = useRef(new Map<string, number>());
  const pollState = useRef<PollState>({
    pulling: false,
    owner: null,
    pending: false,
    pendingForce: false,
    run: null,
  });
  const railProjects = inboxProjectsForRail(recents, cwd);
  const projectsRef = useRef(railProjects);
  // The poll lifecycle keys on project paths and cwd only; a recents reorder or a
  // linked-session change must not restart the timer or the in-flight read.
  const projectKey = railProjects.map((project) => project.path).join("\0");

  const applyUnseen = useCallback(() => {
    const preferences = loadNotificationPreferences();
    // Category choices and mute affect badges, never the item's unread state.
    setUnseen(
      inboxHasUnseenItems(
        entriesRef.current.filter((entry) =>
          allowsProjectNotificationIndicator(entry, preferences),
        ),
      ),
    );
  }, []);

  useLayoutEffect(() => {
    sessionsRef.current = sessions;
  }, [sessions]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Supply the current project list to the existing Inbox poll without restarting it.
  useLayoutEffect(() => {
    projectsRef.current = railProjects;
  }, [railProjects]);

  useLayoutEffect(() => {
    onActivityRef.current = options?.onActivity;
  }, [options?.onActivity]);

  useEffect(() => {
    const stopSeen = subscribeInboxSeen(applyUnseen);
    const stopPreferences = subscribeNotificationPreferences(() => {
      applyUnseen();
      setNotificationRevision((revision) => revision + 1);
    });
    return () => {
      stopSeen();
      stopPreferences();
    };
  }, [applyUnseen]);

  useEffect(
    () => subscribeLinkedSessionSeen(() => setLinkedSeenRevision((revision) => revision + 1)),
    [],
  );

  useEffect(() => {
    const projects = projectsRef.current;
    const poll = pollState.current;
    if (projects.length === 0) {
      entriesRef.current = [];
      applyUnseen();
      return;
    }

    // Set false by cleanup: results from a replaced run are rejected.
    let cancelled = false;

    const pull = async (force: boolean) => {
      if (poll.pulling) {
        if (poll.owner !== pull) {
          // The in-flight pull belongs to a replaced run; this run must read again after it.
          poll.pending = true;
          poll.pendingForce ||= force;
        } else if (force) {
          poll.pending = true;
          poll.pendingForce = true;
        }
        return;
      }
      poll.pulling = true;
      poll.owner = pull;
      const projectPaths = projects.map((project) => project.path);
      const filters = pruneInboxFilters(loadInboxFilters(), projectPaths);
      const query: InboxQuery = {
        assignedToMe: filters.assignedToMe,
        jiraAssignees: filters.jiraAssignees,
        jiraUnassigned: filters.jiraUnassigned,
        jiraStatuses: filters.jiraStatuses,
        state: inboxFetchState(filters),
        search: "",
        // Unreadable scope stays undefined so the fetch fails closed instead of widening.
        linearHiddenTeamIds: readHiddenLinearTeamIds() ?? undefined,
        jiraHiddenProjectIds: readHiddenJiraProjectIds() ?? undefined,
        jiraEnabled: jiraBackgroundSyncEnabled(),
      };
      try {
        const listed = await listInboxItems(projects, query, {
          force,
          maxAgeMs: POLL_MS,
          background: inboxBackgroundRead(cwd, sessionsRef.current),
        });
        if (cancelled) return;
        const visible = applyInboxFilters(listed.items, filters, "");
        rememberInboxNotificationProjects(listed.items);
        const scope = inboxListCacheKey(projects, query);
        const failedProviders = Object.keys(listed.errors) as InboxProvider[];
        const observed = notifications.current.observe(listed.items, scope, failedProviders);
        const moved = transitions.current.observe(listed.items, scope, failedProviders);
        const changed = observed.changed;
        // Invoke on every successful poll so retained automation claims can be
        // retried even when the item is no longer newly appeared.
        onActivityRef.current?.(observed.appeared, moved.transitions);
        const selfAuthored = changed.filter((item) => consumeInboxSelfActivity(item));
        const selfAuthoredKeys = new Set(selfAuthored.map(inboxItemKey));
        const visibleKeys = new Set(visible.map(inboxItemKey));
        // The whole batch is observed even when every cue is suppressed. At most
        // one eligible project chimes; muted projects cannot consume that slot.
        for (const item of changed) {
          if (selfAuthoredKeys.has(inboxItemKey(item))) continue;
          if (!visibleKeys.has(inboxItemKey(item))) continue;
          if (playCue("inboxUnseen", inboxNotificationSubject(item))) break;
        }
        const entries = seenEntries(visible);
        entriesRef.current = entries;
        rememberInboxItems(
          listed.items.map((item) => ({
            key: inboxItemKey(item),
            updatedAt: item.updatedAt,
            projectPath: item.projectPath,
          })),
        );
        // A partial first snapshot cannot define the existing-item baseline:
        // recovered older items must not become false new-activity badges.
        if (failedProviders.length === 0) await seedInboxSeenIfNeeded(entries);
        const selfAuthoredEntries = entries.filter((entry) => selfAuthoredKeys.has(entry.key));
        if (selfAuthoredEntries.length > 0) {
          await markInboxItemsSeen(selfAuthoredEntries);
        }
        for (const item of selfAuthored) {
          if (item.provider !== "github" || (item.kind !== "issue" && item.kind !== "pr")) continue;
          const updatedAt = Date.parse(item.updatedAt);
          if (!Number.isFinite(updatedAt)) continue;
          const key = linkedWorkItemUpdateKey({
            repo: item.repo,
            kind: item.kind,
            number: item.number,
          });
          for (const session of sessionsRef.current) {
            if (session.linkedWorkItem && linkedWorkItemUpdateKey(session.linkedWorkItem) === key) {
              markLinkedSessionUpdateSeen(session.id, updatedAt);
            }
          }
        }
        applyUnseen();

        const targets = linkedWorkItemTargets(sessionsRef.current);
        const targetKeys = new Set(targets.map((target) => target.key));
        const listedKeys = new Set<string>();
        const snapshots: Array<readonly [string, GithubWorkItem]> = [];
        for (const item of listed.items) {
          const kind = item.kind;
          if (item.provider !== "github" || (kind !== "issue" && kind !== "pr")) {
            continue;
          }
          const key = linkedWorkItemUpdateKey({
            repo: item.repo,
            kind,
            number: item.number,
          });
          if (!targetKeys.has(key)) continue;
          listedKeys.add(key);
          if (Number.isFinite(Date.parse(item.updatedAt))) {
            snapshots.push([key, { ...item, kind }]);
          }
        }
        if (snapshots.length > 0) {
          setWorkItems((current) => mergeSnapshots(current, snapshots));
        }

        const now = Date.now();
        const missing = targets.filter((target) => {
          if (listedKeys.has(target.key)) return false;
          const last = fallbackFetchedAt.current.get(target.key) ?? 0;
          if (now - last < FALLBACK_REFRESH_MS) return false;
          fallbackFetchedAt.current.set(target.key, now);
          return true;
        });
        if (missing.length > 0) {
          const fallback = await fetchFallbackUpdates(cwd, missing);
          if (!cancelled && fallback.length > 0) {
            setWorkItems((current) => mergeSnapshots(current, fallback));
          }
        }

        // A closed item just leaves an open-only list, so ask GitHub what
        // happened to it. Report even if this effect was replaced meanwhile:
        // the tracker has already recorded the change and will not repeat it.
        const confirmed = await resolveMissingTransitions(
          transitions.current,
          moved.missing,
          (item) =>
            githubWorkItem(
              item.projectPath,
              item.repo,
              item.kind === "pr" ? "pr" : "issue",
              item.number,
              { force: true },
            ),
        );
        if (confirmed.length > 0) onActivityRef.current?.([], confirmed);
      } catch {
        // Leave the last known badges; a later poll can try again.
      } finally {
        poll.pulling = false;
        poll.owner = null;
        if (poll.pending) {
          const force = poll.pendingForce;
          poll.pending = false;
          poll.pendingForce = false;
          void poll.run?.(force);
        }
      }
    };

    poll.run = pull;
    void pull(false);
    const stopSelfActivity = subscribeInboxSelfActivity(() => void pull(true));
    // Keep polling while minimized or closed-to-tray: the webview is still
    // alive, and Inbox automation triggers ride this same refresh. Slower, and
    // without force, while hidden.
    let timer: number | undefined;
    const arm = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(
        () => {
          void pull(false);
          arm();
        },
        document.hidden ? HIDDEN_POLL_MS : POLL_MS,
      );
    };
    arm();
    const onVis = () => {
      if (!document.hidden) void pull(false);
      arm();
    };
    document.addEventListener("visibilitychange", onVis);
    const onJiraChange = () => void pull(true);
    window.addEventListener(JIRA_CHANGE_EVENT, onJiraChange);
    return () => {
      cancelled = true;
      if (poll.run === pull) poll.run = null;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener(JIRA_CHANGE_EVENT, onJiraChange);
      stopSelfActivity();
    };
  }, [applyUnseen, cwd, projectKey]);

  const updates = useMemo(
    () => linkedSessionUpdates(sessions, workItems, linkedSessionSeenAt),
    [sessions, workItems, linkedSeenRevision],
  );
  const linkedIndicators = useMemo(() => {
    const preferences = loadNotificationPreferences();
    return new Set(
      [...updates]
        .filter(([, update]) =>
          allowsProjectNotificationIndicator(
            inboxNotificationSubject({ ...update.item, provider: "github" }),
            preferences,
          ),
        )
        .map(([id]) => id),
    );
  }, [updates, notificationRevision]);
  return useMemo(
    () => ({ unseen, linkedSessionUpdates: updates, linkedSessionUpdateIds: linkedIndicators }),
    [unseen, updates, linkedIndicators],
  );
}

/** Badge-only compatibility wrapper for consumers that do not render sessions. */
export function useInboxUnseen(recents: RecentProject[], cwd: string): boolean {
  return useInboxActivity(recents, cwd, []).unseen;
}
