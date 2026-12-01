import { useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { DEFAULT_PROVIDER_ACCOUNT_ID } from "../../../features/providers/model/providerAccounts";
import {
  USAGE_LIMIT_RESUME_GRACE_MS,
  usageLimitResumeDue,
} from "../../../features/sessions/model/usageLimit";
import { type Session } from "../../../features/sessions/model/session";
import { latestTurnNeedsHarnessLogin } from "../../../integrations/harness";
import { setSessions } from "../../../features/sessions/model/sessionsStore";
import { findProjectTerminal } from "../../../features/projects/model/projectTerminal";
import { listRunningTerminals } from "../../../features/terminal/model/terminalTab";
import {
  focusedFileTab,
  type FilePaneTab,
  type WorkspaceTab,
} from "../../../features/workspace/model/layout";
import { findResetTime } from "../control/resetTimes";
import { resumeAtReset, ResumeWaitsError } from "../control/resumeAtReset";
import { USAGE_PROVIDERS } from "../helpers/appHelpers";
import { t } from "../../../shared/i18n";
import { errorText } from "../../../shared/lib/errors";
import { toast } from "../../../shared/ui/ToastRegion";

/** Waits after each failed resume or reset time lookup. After the last one, only the owner can resume. */
const RETRY_MINUTES = [1, 2, 5, 15, 30, 60];

type FailedResume = { resetsAt: number; at: number; count: number; reason: string };
type FailedLookup = { at: number; count: number; running?: true };

/** The wait after `count` failures, or undefined when there were too many. */
function retryWait(count: number): number | undefined {
  const minutes = RETRY_MINUTES[Math.max(0, count - 1)];
  return minutes && minutes * 60_000;
}

/** Usage footer inputs derived from the active session. */
export function useWorkspaceUsage(active: Session | undefined) {
  const usageProviders = USAGE_PROVIDERS;
  const usageSession = useMemo(() => {
    if (!active) return undefined;
    return {
      id: active.id,
      harness: active.harness,
      model: active.model,
      authRequired: latestTurnNeedsHarnessLogin(active.blocks),
      providerAccountId:
        active.providerAccountId ??
        (active.blocks.some((block) => block.role === "user")
          ? DEFAULT_PROVIDER_ACCOUNT_ID
          : undefined),
    };
  }, [active?.id, active?.harness, active?.model, active?.blocks, active?.providerAccountId]);
  return { usageProviders, usageSession };
}

export interface RunningTerminalsDeps {
  projectCwd: string;
  projectTerminals: Parameters<typeof findProjectTerminal>[0];
  tabs: WorkspaceTab[];
  activeTab: WorkspaceTab | undefined;
  currentProjectDock: ReturnType<typeof findProjectTerminal>;
}

/** Running terminal files across the project dock and tab terminal panes. */
export function useRunningTerminals({
  projectCwd,
  projectTerminals,
  tabs,
  activeTab,
  currentProjectDock,
}: RunningTerminalsDeps) {
  const runningTerminals = useMemo(() => {
    const files: FilePaneTab[] = [];
    const dock = findProjectTerminal(projectTerminals, projectCwd);
    if (dock) files.push(...dock.pane.files);
    for (const tab of tabs) {
      for (const pane of tab.terminalPanes ?? []) {
        files.push(...pane.files);
      }
    }
    return listRunningTerminals(files);
  }, [projectCwd, projectTerminals, tabs]);
  const runningTerminalOpen = useMemo(() => {
    const ids = new Set(runningTerminals.map((terminal) => terminal.id));
    if (
      currentProjectDock?.open &&
      currentProjectDock.pane.files.some((file) => ids.has(file.id))
    ) {
      return true;
    }
    const focused = activeTab ? focusedFileTab(activeTab) : undefined;
    return !!focused && ids.has(focused.id);
  }, [activeTab, currentProjectDock, runningTerminals]);
  return { runningTerminals, runningTerminalOpen };
}

export interface UsageLimitResumeDeps {
  sessions: Session[];
  sessionsRef: MutableRefObject<Session[]>;
  movingSessionIds: MutableRefObject<Set<string>>;
  windowTransferPending: boolean;
  windowTransferPendingRef: MutableRefObject<boolean>;
  movingWindows: Set<string>;
}

/** Resumes sessions once their usage limit resets; asks the provider when the stream gave no reset time. */
export function useUsageLimitResume({
  sessions,
  sessionsRef,
  movingSessionIds,
  windowTransferPending,
  windowTransferPendingRef,
  movingWindows,
}: UsageLimitResumeDeps): void {
  // Streaming-only replacements reuse the exact subset consumed by these effects.
  const previousLimits = useRef<Session[]>([]);
  const limited = sessions.filter((session) => session.usageLimit);
  if (
    limited.length !== previousLimits.current.length ||
    limited.some((session, i) => {
      const old = previousLimits.current[i];
      return (
        old?.id !== session.id ||
        old.usageLimit !== session.usageLimit ||
        old.harness !== session.harness ||
        old.providerAccountId !== session.providerAccountId ||
        old.providerSessionId !== session.providerSessionId ||
        old.busy !== session.busy
      );
    })
  )
    previousLimits.current = limited;
  const usageSessions = previousLimits.current;
  const usageResumingRef = useRef(new Set<string>());
  // Resumes that are being sent; this outlives the timers, which every change sets again.
  const usageSendingRef = useRef(new Set<string>());
  // By chat, because every new copy from the Host replaces the limit object.
  const usageFailedRef = useRef(new Map<string, FailedResume>());
  const usageLookupsRef = useRef(new Map<string, FailedLookup>());
  const [usageLimitTick, setUsageLimitTick] = useState(0);
  useEffect(() => {
    // A chat that has no limit any more, or is armed again, starts over.
    const armed = new Set(
      usageSessions.filter((s) => s.usageLimit?.resumeAtReset).map((session) => session.id),
    );
    for (const failed of [usageFailedRef.current, usageLookupsRef.current])
      for (const id of failed.keys()) if (!armed.has(id)) failed.delete(id);
    const now = Date.now();
    const timers: number[] = [];
    const scheduled = new Set<string>();
    let nextCheck = Number.POSITIVE_INFINITY;
    for (const session of usageSessions) {
      const limit = session.usageLimit;
      if (windowTransferPending || movingSessionIds.current.has(session.id)) continue;
      if (!limit?.resumeAtReset || limit.recoveryFrom || limit.resetsAt == null) continue;
      if (!usageLimitResumeDue(session, now)) {
        nextCheck = Math.min(nextCheck, limit.resetsAt + USAGE_LIMIT_RESUME_GRACE_MS - now);
        continue;
      }
      const failed = usageFailedRef.current.get(session.id);
      if (failed?.resetsAt === limit.resetsAt) {
        const wait = retryWait(failed.count);
        if (wait === undefined) continue;
        if (now < failed.at + wait) {
          nextCheck = Math.min(nextCheck, failed.at + wait - now);
          continue;
        }
      }
      if (usageResumingRef.current.has(session.id) || usageSendingRef.current.has(session.id))
        continue;
      usageResumingRef.current.add(session.id);
      scheduled.add(session.id);
      timers.push(
        window.setTimeout(() => {
          usageResumingRef.current.delete(session.id);
          const latest = sessionsRef.current.find((entry) => entry.id === session.id);
          if (
            latest &&
            !windowTransferPendingRef.current &&
            !movingSessionIds.current.has(session.id) &&
            !usageSendingRef.current.has(session.id) &&
            usageLimitResumeDue(latest, Date.now())
          ) {
            usageSendingRef.current.add(session.id);
            void resumeAtReset(latest)
              .catch((error: unknown) => {
                const resetsAt = latest.usageLimit!.resetsAt!;
                const last = usageFailedRef.current.get(session.id);
                const before =
                  last?.resetsAt === resetsAt ? last : { resetsAt, count: 0, reason: "" };
                if (error instanceof ResumeWaitsError) {
                  usageFailedRef.current.set(session.id, { ...before, at: Date.now() });
                  return;
                }
                const reason = errorText(error);
                const count = before.count + 1;
                const stopped = retryWait(count) === undefined;
                // The same reason is shown once, not on every retry.
                if (stopped || before.reason !== reason)
                  toast.show({
                    id: `resume-at-reset:${session.id}`,
                    tone: "warning",
                    title: t("Could not resume {p0} after its usage limit", { p0: latest.title }),
                    detail: reason,
                    ...(stopped
                      ? {
                          message: t(
                            "Automatic resume has stopped. Check the chat, then choose Resume.",
                          ),
                          durationMs: null,
                        }
                      : {}),
                  });
                usageFailedRef.current.set(session.id, {
                  resetsAt,
                  count,
                  reason,
                  at: Date.now(),
                });
              })
              .finally(() => {
                usageSendingRef.current.delete(session.id);
                setUsageLimitTick((tick) => tick + 1);
              });
          }
        }, 0),
      );
    }
    if (Number.isFinite(nextCheck)) {
      // Re-check every minute at most: timers drift while the machine sleeps.
      timers.push(
        window.setTimeout(
          () => setUsageLimitTick((tick) => tick + 1),
          Math.max(1_000, Math.min(nextCheck, 60_000)),
        ),
      );
    }
    return () => {
      for (const timer of timers) window.clearTimeout(timer);
      for (const id of scheduled) usageResumingRef.current.delete(id);
    };
  }, [usageSessions, usageLimitTick, movingWindows, windowTransferPending]);

  // The stream does not always say when the limit resets. Without that time nothing is sent.
  useEffect(() => {
    const now = Date.now();
    const timers: number[] = [];
    const lookups = usageLookupsRef.current;
    for (const session of usageSessions) {
      const limit = session.usageLimit;
      if (!limit?.resumeAtReset || limit.recoveryFrom || limit.resetsAt != null) continue;
      const before = lookups.get(session.id) ?? { at: 0, count: 0 };
      if (before.running) continue;
      const wait = before.count ? retryWait(before.count) : 0;
      if (wait === undefined) continue;
      if (now < before.at + wait) {
        timers.push(
          window.setTimeout(() => setUsageLimitTick((tick) => tick + 1), before.at + wait - now),
        );
        continue;
      }
      lookups.set(session.id, { ...before, running: true });
      void findResetTime(session)
        .catch((error: unknown) => {
          console.warn("The usage limit's reset time could not be read", error);
          return undefined;
        })
        .then((resetsAt) => {
          if (resetsAt !== undefined) {
            lookups.delete(session.id);
            setSessions((prev) =>
              prev.map((entry) =>
                entry.id === session.id && entry.usageLimit === limit
                  ? { ...entry, usageLimit: { ...limit, resetsAt } }
                  : entry,
              ),
            );
          } else {
            const count = before.count + 1;
            lookups.set(session.id, { at: Date.now(), count });
            // The first answer is often only a reading from before the limit.
            if (count === 2)
              toast.show({
                id: `resume-at-reset:${session.id}`,
                tone: "warning",
                title: t("Could not resume {p0} after its usage limit", { p0: session.title }),
                message: t(
                  "Its reset time is unknown. Open the chat and try again when the limit has reset.",
                ),
                durationMs: null,
              });
          }
          setUsageLimitTick((tick) => tick + 1);
        });
    }
    return () => {
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, [usageSessions, usageLimitTick]);
}
