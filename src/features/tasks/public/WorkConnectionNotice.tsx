import { createContext, useContext, useState, useSyncExternalStore, type ReactNode } from "react";
import { t as translate, useLocale, useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { CopyButton } from "../../../shared/ui/CopyButton";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { ErrorDetails } from "../../../shared/ui/ErrorDetails";
import { ErrorNotice } from "../../../shared/ui/ErrorNotice";
import { FailureState } from "../../../shared/ui/FailureState";
import { InlineMessage } from "../../../shared/ui/InlineError";
import type { NoticeAction } from "../../../shared/ui/Notice";
import { OutputBlock } from "../../../shared/ui/OutputBlock";
import type { SearchableSelectOption } from "../../../shared/ui/SearchableSelect";
import type { IllustrationName } from "../../../shared/ui/StateIllustration";
import { Text } from "../../../shared/ui/Text";
import { LocalHostStartButton } from "../../connections/public/LocalHostDownNotice";
import {
  readMachineIssue,
  subscribeAvailability,
  type MachineIssue,
} from "../../connections/public/machineAvailability";
import {
  classifyRemoteError,
  describeRemoteError,
  sanitizeConnectionError,
} from "../../connections/public/remoteFailure";
import { subscribeBackgroundPollingState } from "../../connections/public/remoteHealth";

/** Event listened to by the workspace settings surface to open Settings → Devices & sharing. */
const OPEN_CONNECTIONS_EVENT = "bycoda:open-connections";

/** Opens Settings → Devices & sharing on this desktop window. */
export function openConnectionsSettings(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(OPEN_CONNECTIONS_EVENT));
}

export type WorkConnectionSubject = "tasks" | "sprints" | "automations" | "crews" | "workflows";

export type WorkMachineIssueInput = {
  /** Display name of the machine (e.g. "MacBook Pro" or "This computer"). */
  machineName: string;
  /** Stable environmentId, used to read live F1 `MachineIssue` state. */
  environmentId?: string;
  /** Machine id, kept for callers that identify affected machines. */
  machineId?: string;
  /** Original error from the failed read/probe, passed to F1's `readMachineIssue`. */
  failure?: unknown;
  /** Pre-resolved F1 `MachineIssue` (optional; otherwise read live from `readMachineIssue`). */
  issue?: MachineIssue;
  /** Machine answered, but its bycoda Host is too old for this tab's capability. */
  outdated?: boolean;
  /** True when cached/last-known items from this machine are still displayed. */
  hasCachedData?: boolean;
  /** True when this entry is this computer and its local Host service is stopped. */
  localHostStopped?: boolean;
};

export type WorkMachineIssueReason =
  | MachineIssue["reason"]
  | "outdated"
  | "local-host-stopped"
  | "error";

export type WorkMachineIssueView = {
  machineName: string;
  environmentId?: string;
  machineId?: string;
  reason: WorkMachineIssueReason;
  /** Plain sentence naming the machine and real reason as far as known. */
  summary: string;
  /** Plain sentence saying what the app is doing now or the next step. */
  activity?: string;
  /** One helpful action kind for this machine. */
  actionKind: "retry" | "manage-machines" | "start-local-host";
  /** Label for the primary action button. */
  actionLabel: string;
  /** Redacted diagnostic detail for Details / Technical details. */
  detail?: string;
  hasCachedData?: boolean;
};

type WorkflowsConnectionContextValue = {
  /** True when Workflows renders the shared toolbar connection notice for embedded tabs. */
  headerNoticeOwned: boolean;
  /** Triggers a shared Workflows refresh across the active tab. */
  onRetry?: () => void;
};

const WorkflowsConnectionContext = createContext<WorkflowsConnectionContextValue>({
  headerNoticeOwned: false,
});

/** Provided by `TasksView` so embedded tabs (Automations, Sprints, Crews) never duplicate the header notice. */
export function WorkflowsConnectionProvider({
  headerNoticeOwned = true,
  onRetry,
  children,
}: {
  headerNoticeOwned?: boolean;
  onRetry?: () => void;
  children: ReactNode;
}) {
  return (
    <WorkflowsConnectionContext.Provider value={{ headerNoticeOwned, onRetry }}>
      {children}
    </WorkflowsConnectionContext.Provider>
  );
}

/** True when the current tab is mounted inside the Workflows shell that already owns the header connection chip. */
export function useWorkflowsConnectionHeader(): WorkflowsConnectionContextValue {
  return useContext(WorkflowsConnectionContext);
}

/** Only said when old rows are on screen; an unreachable machine without rows needs no remark. */
function cachedNote(subject: WorkConnectionSubject, t: typeof translate): string {
  switch (subject) {
    case "tasks":
      return t("Showing last known tasks.");
    case "sprints":
      return t("Showing last known sprints.");
    case "automations":
      return t("Showing last known automations.");
    case "crews":
      return t("Showing last known crews.");
    case "workflows":
      return t("Showing last known workflow data.");
  }
}

function fallbackIssueFromFailure(failure: unknown): MachineIssue | undefined {
  if (failure === undefined) return undefined;
  const classified = classifyRemoteError(failure);
  const described = describeRemoteError(failure);
  if (classified.kind === "disabled") return { reason: "turned-off", retrying: false };
  if (classified.kind === "identity")
    return { reason: "pairing-refused", retrying: false, details: described.message };
  if (classified.kind === "unreachable")
    return { reason: "offline", retrying: true, details: described.message };
  return undefined;
}

function rawDetail(entry: WorkMachineIssueInput, issue?: MachineIssue): string | undefined {
  if (entry.failure !== undefined) {
    const described = describeRemoteError(entry.failure);
    const cleaned = sanitizeConnectionError(described.details);
    if (cleaned) return cleaned;
  }
  return issue?.details ? sanitizeConnectionError(issue.details) : undefined;
}

function isGenericOfflineDetail(detail: string | undefined): boolean {
  if (!detail) return true;
  return (
    /^(?:The machine did not answer(?:\. It may be off, asleep or offline)?\.?|Machine is unreachable\.?|Waiting for the connection to this computer\. Try again once it is back\.?)$/i.test(
      detail.trim(),
    ) || detail.trim() === ""
  );
}

/** Pure resolver: turns a machine entry + F1's live `readMachineIssue` into consistent user copy. */
export function describeWorkMachineIssue(
  entry: WorkMachineIssueInput,
  subject: WorkConnectionSubject = "workflows",
  t: typeof translate = translate,
): WorkMachineIssueView {
  const { machineName, environmentId, machineId, hasCachedData } = entry;
  const lastKnown = hasCachedData ? cachedNote(subject, t) : undefined;
  const dataNote = lastKnown ? ` ${lastKnown}` : "";
  if (entry.localHostStopped) {
    return {
      machineName,
      environmentId,
      machineId,
      reason: "local-host-stopped",
      summary: t("The host on this computer is not running."),
      activity: t("Start the local host to load its data."),
      actionKind: "start-local-host",
      actionLabel: t("Start host"),
      detail: rawDetail(entry),
      hasCachedData,
    };
  }
  if (entry.outdated) {
    return {
      machineName,
      environmentId,
      machineId,
      reason: "outdated",
      summary: t("bycoda Host on {p0} needs an update.", { p0: machineName }),
      activity: `${t("Update it in Settings → Devices & sharing.")}${dataNote}`,
      actionKind: "manage-machines",
      actionLabel: t("Manage machines"),
      detail: rawDetail(entry),
      hasCachedData,
    };
  }
  const issue =
    entry.issue ??
    (environmentId ? readMachineIssue(environmentId, entry.failure) : undefined) ??
    fallbackIssueFromFailure(entry.failure);
  const detail = rawDetail(entry, issue);
  if (!issue) {
    if (entry.failure !== undefined) {
      const described = describeRemoteError(entry.failure);
      return {
        machineName,
        environmentId,
        machineId,
        reason: "error",
        summary: t("{p0}: {p1}", { p0: machineName, p1: described.message }),
        activity: lastKnown,
        actionKind: "retry",
        actionLabel: t("Retry"),
        detail,
        hasCachedData,
      };
    }
    return {
      machineName,
      environmentId,
      machineId,
      reason: "offline",
      summary: t("{p0} isn’t reachable right now.", { p0: machineName }),
      activity: lastKnown,
      actionKind: "retry",
      actionLabel: t("Retry"),
      detail,
      hasCachedData,
    };
  }
  switch (issue.reason) {
    case "turned-off":
      return {
        machineName,
        environmentId,
        machineId,
        reason: "turned-off",
        summary: t("{p0} is turned off on this computer.", { p0: machineName }),
        activity: `${t("Turn it on in Settings → Devices & sharing.")}${dataNote}`,
        actionKind: "manage-machines",
        actionLabel: t("Manage machines"),
        detail,
        hasCachedData,
      };
    case "not-added":
      return {
        machineName,
        environmentId,
        machineId,
        reason: "not-added",
        summary: t("{p0} isn’t added on this computer.", { p0: machineName }),
        activity: `${t("Add it in Settings → Devices & sharing.")}${dataNote}`,
        actionKind: "manage-machines",
        actionLabel: t("Manage machines"),
        detail,
        hasCachedData,
      };
    case "pairing-refused":
      return {
        machineName,
        environmentId,
        machineId,
        reason: "pairing-refused",
        summary: t("{p0} no longer accepts this computer’s pairing.", { p0: machineName }),
        activity: `${t("Pair it again in Settings → Devices & sharing.")}${dataNote}`,
        actionKind: "manage-machines",
        actionLabel: t("Manage machines"),
        detail,
        hasCachedData,
      };
    case "needs-sign-in":
      return {
        machineName,
        environmentId,
        machineId,
        reason: "needs-sign-in",
        summary: t("{p0} needs you to sign in again.", { p0: machineName }),
        activity: `${t("Open Settings → Devices & sharing to reconnect.")}${dataNote}`,
        actionKind: "manage-machines",
        actionLabel: t("Manage machines"),
        detail,
        hasCachedData,
      };
    case "host-key":
      return {
        machineName,
        environmentId,
        machineId,
        reason: "host-key",
        summary: t("SSH doesn’t trust {p0}’s host key.", { p0: machineName }),
        activity: `${t("Review it in Settings → Devices & sharing.")}${dataNote}`,
        actionKind: "manage-machines",
        actionLabel: t("Manage machines"),
        detail,
        hasCachedData,
      };
    case "connection-blocked":
      return {
        machineName,
        environmentId,
        machineId,
        reason: "connection-blocked",
        summary:
          issue.details && !isGenericOfflineDetail(issue.details)
            ? t("{p0}: {p1}", { p0: machineName, p1: issue.details })
            : t("Connection to {p0} was blocked.", { p0: machineName }),
        activity: `${t("Check its settings in Settings → Devices & sharing.")}${dataNote}`,
        actionKind: "manage-machines",
        actionLabel: t("Manage machines"),
        detail,
        hasCachedData,
      };
    case "updating":
      return {
        machineName,
        environmentId,
        machineId,
        reason: "updating",
        summary: t("bycoda Host on {p0} is restarting for an update.", { p0: machineName }),
        activity: `${
          issue.retrying ? t("bycoda will reconnect automatically.") : t("Try again in a moment.")
        }${dataNote}`,
        actionKind: "retry",
        actionLabel: t("Retry"),
        detail,
        hasCachedData,
      };
    case "host-not-running":
      return {
        machineName,
        environmentId,
        machineId,
        reason: "host-not-running",
        summary: t("{p0} is reachable, but bycoda Host isn’t running there.", {
          p0: machineName,
        }),
        activity: `${
          issue.retrying
            ? t("Start bycoda Host there; bycoda keeps checking.")
            : t("Start bycoda Host there, then retry.")
        }${dataNote}`,
        actionKind: "retry",
        actionLabel: t("Retry"),
        detail,
        hasCachedData,
      };
    case "offline": {
      const specific = issue.details && !isGenericOfflineDetail(issue.details);
      return {
        machineName,
        environmentId,
        machineId,
        reason: "offline",
        summary: specific
          ? t("{p0}: {p1}", { p0: machineName, p1: issue.details! })
          : t("{p0} isn’t reachable right now.", { p0: machineName }),
        activity: `${
          issue.retrying
            ? t("bycoda keeps trying in the background.")
            : t("Automatic reconnect is off.")
        }${dataNote}`,
        actionKind: "retry",
        actionLabel: t("Retry"),
        detail,
        hasCachedData,
      };
    }
  }
}

/** Short one-line summary for tooltips or compact labels. */
export function summarizeWorkMachineIssues(
  entries: readonly WorkMachineIssueInput[],
  subject: WorkConnectionSubject = "workflows",
  t: typeof translate = translate,
): string {
  const views = entries.map((entry) => describeWorkMachineIssue(entry, subject, t));
  if (views.length === 0) return "";
  if (views.length === 1) return views[0]!.summary;
  return views.map((view) => view.summary).join(" ");
}

function subscribeConnectionStores(listener: () => void): () => void {
  const stopAvailability = subscribeAvailability(listener);
  const stopPolling = subscribeBackgroundPollingState(listener);
  return () => {
    stopAvailability();
    stopPolling();
  };
}

function useLiveWorkMachineIssues(
  machines: readonly WorkMachineIssueInput[],
  subject: WorkConnectionSubject,
): WorkMachineIssueView[] {
  const t = useT();
  useLocale();
  const hasEnvs = machines.some((entry) => Boolean(entry.environmentId));
  const snapshot = () =>
    machines
      .map((entry) => {
        const live = entry.environmentId
          ? readMachineIssue(entry.environmentId, entry.failure)
          : undefined;
        return `${entry.environmentId ?? ""}|${live?.reason ?? ""}|${live?.retrying ? "1" : "0"}|${live?.details ?? ""}`;
      })
      .join("\n");
  useSyncExternalStore(hasEnvs ? subscribeConnectionStores : subscribeNothing, snapshot, snapshot);
  return machines.map((entry) => describeWorkMachineIssue(entry, subject, t));
}

const subscribeNothing = () => () => undefined;

function illustrationForReason(reason: WorkMachineIssueReason): IllustrationName {
  switch (reason) {
    case "turned-off":
    case "not-added":
    case "outdated":
      return "connect-computer";
    case "pairing-refused":
    case "needs-sign-in":
    case "host-key":
    case "connection-blocked":
      return "permission";
    case "offline":
    case "host-not-running":
    case "updating":
    case "local-host-stopped":
    case "error":
      return "unreachable";
  }
}

function defaultPanelTitle(
  views: readonly WorkMachineIssueView[],
  subject: WorkConnectionSubject,
  t: typeof translate,
): string {
  if (views.length === 1) {
    const view = views[0]!;
    if (view.reason === "local-host-stopped") return t("The host on this computer is not running.");
    if (view.reason === "turned-off") return t("{p0} is turned off", { p0: view.machineName });
    if (view.reason === "outdated")
      return t("Update bycoda Host on {p0}", { p0: view.machineName });
    if (view.reason === "updating")
      return t("{p0} is restarting for an update", { p0: view.machineName });
    if (
      view.reason === "pairing-refused" ||
      view.reason === "needs-sign-in" ||
      view.reason === "host-key" ||
      view.reason === "connection-blocked"
    )
      return t("{p0} needs attention", { p0: view.machineName });
    return t("Can’t reach {p0}", { p0: view.machineName });
  }
  switch (subject) {
    case "tasks":
      return t("Tasks unavailable");
    case "sprints":
      return t("Sprints unavailable");
    case "automations":
      return t("Automations unavailable");
    case "crews":
      return t("Crews unavailable");
    case "workflows":
      return t("Machines unavailable");
  }
}

function combinedDetails(
  views: readonly WorkMachineIssueView[],
  explicitDetails?: string | null,
): string | undefined {
  if (explicitDetails) return explicitDetails;
  const parts: string[] = [];
  const seen = new Set<string>();
  const multiple = views.length > 1;
  for (const view of views) {
    if (!view.detail) continue;
    const line = multiple ? `${view.machineName}: ${view.detail}` : view.detail;
    if (!seen.has(line)) {
      seen.add(line);
      parts.push(line);
    }
  }
  return parts.length ? parts.join("\n\n") : undefined;
}

/** Unreachable machines as disabled choices, so a Machine picker says why one cannot be used. */
export function unavailableMachineOptions(
  issues: readonly WorkMachineIssueInput[],
  usable: readonly { id: string }[],
): SearchableSelectOption[] {
  return issues.flatMap((entry) =>
    entry.machineId && !usable.some((machine) => machine.id === entry.machineId)
      ? [
          {
            value: entry.machineId,
            label: entry.machineName,
            disabled: true,
            disabledReason: describeWorkMachineIssue(entry).summary,
          },
        ]
      : [],
  );
}

export type WorkConnectionNoticeProps = {
  /** Affected machines (unavailable, outdated, local host stopped, or failed read). */
  machines: readonly WorkMachineIssueInput[];
  /** What this tab displays: "tasks" | "sprints" | "automations" | "crews" | "workflows". */
  subject?: WorkConnectionSubject;
  /**
   * - `"panel"`: full-pane FailureState replacing an empty state when all machines in scope are unavailable.
   * - `"inline"`: compact inline notice for a tab without the Workflows header.
   * - `"popover"`: structured body for the toolbar "Connection issue" popover.
   */
  variant?: "panel" | "inline" | "popover";
  /** Optional title override for `variant="panel"`. */
  title?: string;
  /** Optional freshness line for old rows (e.g. "Last verified …"). */
  statusLine?: string;
  /** Retry handler for retryable issues. */
  onRetry?: () => void;
  /** Explicit user-initiated retry is in progress. */
  retrying?: boolean;
  /** Feedback shown after a manual retry finished while still failing. */
  retryFeedback?: string;
  /** Optional secondary action (e.g. "Switch server" on Sprints). */
  secondaryAction?: NoticeAction;
  /** Optional combined technical details string (falls back to redacted per-machine details). */
  details?: string | null;
  className?: string;
};

/**
 * One reusable connection notice for Work items, Sprints, Automations and Crews.
 * Shows each affected machine's name, the real reason as far as it is known,
 * what the app is doing now, and the one button that helps.
 */
export function WorkConnectionNotice({
  machines,
  subject = "workflows",
  variant = "inline",
  title,
  statusLine,
  onRetry,
  retrying = false,
  retryFeedback,
  secondaryAction,
  details,
  className,
}: WorkConnectionNoticeProps) {
  const t = useT();
  const [startError, setStartError] = useState<string>();
  const views = useLiveWorkMachineIssues(machines, subject);
  if (views.length === 0) return null;

  const hasLocalStopped = views.some((view) => view.actionKind === "start-local-host");
  const hasManage = views.some((view) => view.actionKind === "manage-machines");
  const hasRetry = views.some((view) => view.actionKind === "retry");
  const technical = combinedDetails(views, details);

  if (variant === "panel") {
    const lead = views[0]!;
    // The title of a single machine already says the plain reason; only a specific one is added.
    const restated =
      !title &&
      views.length === 1 &&
      (["turned-off", "outdated", "updating", "local-host-stopped"].includes(lead.reason) ||
        lead.summary === t("{p0} isn’t reachable right now.", { p0: lead.machineName }));
    const description = views
      .map((view) => [restated ? null : view.summary, view.activity].filter(Boolean).join(" "))
      .join(" ");
    const manageAction: NoticeAction | undefined = hasManage
      ? { label: t("Manage machines"), onClick: openConnectionsSettings }
      : undefined;
    const panelRetry = hasRetry && onRetry ? onRetry : undefined;
    const panelAction = !panelRetry ? manageAction : secondaryAction;
    const panelSecondary = panelRetry ? (manageAction ?? secondaryAction) : secondaryAction;
    return (
      <FailureState
        data-work-connection-notice="panel"
        context="panel"
        className={className}
        illustration={illustrationForReason(lead.reason)}
        title={title ?? defaultPanelTitle(views, subject, t)}
        description={description}
        onRetry={panelRetry}
        retryLabel={t("Retry")}
        retrying={retrying}
        action={panelAction}
        secondaryAction={panelAction !== panelSecondary ? panelSecondary : undefined}
        extra={
          hasLocalStopped ? (
            <LocalHostStartButton onStarted={onRetry} onError={setStartError} />
          ) : undefined
        }
        error={startError ?? technical}
      />
    );
  }

  if (variant === "inline") {
    const text = views
      .map((view) => [view.summary, view.activity].filter(Boolean).join(" "))
      .join(" ");
    const inlineManage: NoticeAction | undefined = hasManage
      ? { label: t("Manage machines"), onClick: openConnectionsSettings }
      : undefined;
    const inlineRetry =
      hasRetry && onRetry ? { onRetry, label: t("Retry"), pending: retrying } : undefined;
    return (
      <div className={className} data-work-connection-notice="inline">
        <InlineMessage
          tone="warning"
          retry={inlineRetry}
          action={!inlineRetry ? inlineManage : secondaryAction}
          secondaryAction={inlineRetry ? (inlineManage ?? secondaryAction) : secondaryAction}
          extra={
            technical ? <ErrorDetails title={views[0]!.summary} detail={technical} /> : undefined
          }
        >
          {text}
          {retryFeedback ? ` ${retryFeedback}` : ""}
        </InlineMessage>
      </div>
    );
  }

  // variant === "popover"
  return (
    <div
      className={["flex min-w-0 flex-col gap-2", className].filter(Boolean).join(" ")}
      data-work-connection-notice="popover"
    >
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {views.map((view, index) => (
          <li
            key={view.environmentId ?? view.machineId ?? `${view.machineName}-${index}`}
            className="flex min-w-0 flex-col gap-0.5"
          >
            <Text as="p" wrap="anywhere">
              {view.summary}
            </Text>
            {view.activity ? (
              <Text as="p" size="caption" tone="secondary" wrap="anywhere">
                {view.activity}
              </Text>
            ) : null}
          </li>
        ))}
      </ul>
      {statusLine ? (
        <Text as="p" size="caption" tone="secondary">
          {statusLine}
        </Text>
      ) : null}
      {retryFeedback ? <InlineMessage tone="warning">{retryFeedback}</InlineMessage> : null}
      <div className="task-status-actions">
        {hasRetry && onRetry ? (
          <Button variant="primary" size="sm" loading={retrying} onClick={onRetry}>
            {t("Retry")}
          </Button>
        ) : null}
        {hasManage ? (
          <Button
            variant={hasRetry && onRetry ? "secondary" : "primary"}
            size="sm"
            onClick={openConnectionsSettings}
          >
            {t("Manage machines")}
          </Button>
        ) : null}
        {hasLocalStopped ? (
          <LocalHostStartButton onStarted={onRetry} onError={setStartError} />
        ) : null}
        {secondaryAction ? (
          <Button variant="secondary" size="sm" onClick={secondaryAction.onClick}>
            {secondaryAction.label}
          </Button>
        ) : null}
      </div>
      {startError ? (
        <ErrorNotice title={t("Could not start the local Host.")} detail={startError} />
      ) : null}
      {technical ? (
        <Disclosure variant="compact" summary={t("Technical details")}>
          <div className="task-board-status-details">
            <CopyButton size="sm" label={t("Copy")} text={technical} resetKeys={[technical]} />
            <OutputBlock aria-label={t("Error details")} frame="filled" size="caption">
              {technical}
            </OutputBlock>
          </div>
        </Disclosure>
      ) : null}
    </div>
  );
}
