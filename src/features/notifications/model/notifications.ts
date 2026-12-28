import { subscribePreferenceChanges } from "../../../shared/lib/storedSetting";
import { invoke } from "@tauri-apps/api/core";
import { projectName } from "../../../shared/lib/paths";
import { truncateGraphemes } from "../../../shared/lib/text/truncate";
import { t } from "../../../shared/i18n";
import { sessionDelegationParent } from "../../../shared/model/host-contracts/delegation";
import { isHiddenDiscussion } from "../../sessions/public/discussionVisibility";
import type { Session } from "../../sessions";
import { sessionTurnStatus } from "../../sessions/model/sessionIssue";
import { loadSoundsEnabled, playCue } from "../../settings/model/sounds";
import { isProjectLocked } from "../../group-lock/model/groupLock";
import {
  attentionText,
  createNotificationBatcher,
  decideNotification,
  maskLockedNotification,
  sessionsNeedingAttention,
  turnEndedAt,
  turnErrorId,
  turnKey,
  turnOutcome,
  type AttentionKind,
  type NotificationPayload,
} from "./attention";
import { remoteSessionFor } from "../../connections/public/connections";
import { claimFinish, claimIssue, type EndedTurn } from "./announcedIssues";
import { claimRequest, type AnnouncedRequest } from "./announcedRequests";
import { loadNotificationEvents } from "./notificationEvents";
import { logNotification } from "./notificationLog";
import { allowsProjectNotification, type NotificationSubject } from "./notificationPreferences";
import { knownNotificationProject, sessionNotificationProject } from "./notificationProjects";
import { reminderKey, type DueReminder } from "./reminderNotification";
import { pullRequestGuideTarget, pullRequestWakeTarget } from "./pullRequestNotification";
import { socialWaitingVisibility, type SocialWaitingItem } from "./socialWaiting";
import { SOCIAL_PLATFORM_NAMES } from "../../social/public/waiting";
import { reportAgentEvent } from "./serverRuntime";

const KEY = "bycoda.notifications";

/** Off until the user opts in; enabling asks the OS for permission. */
export const NOTIFICATIONS_DEFAULT = false;

export const NOTIFICATIONS_CHANGE_EVENT = "bycoda:notifications-change";
export const subscribeNotificationsEnabled = (onChange: () => void) =>
  subscribePreferenceChanges([KEY], NOTIFICATIONS_CHANGE_EVENT, onChange);

/** Rust emits this with the session id when a notification is clicked. */
export const NOTIFICATION_CLICK_EVENT = "bycoda:notification-click";

export type NotificationPermission =
  | "prompt"
  | "granted"
  | "denied"
  | "unsupported"
  | "unavailable";

export function loadNotificationsEnabled(): boolean {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw == null) return NOTIFICATIONS_DEFAULT;
    return raw === "1" || raw === "true";
  } catch {
    return NOTIFICATIONS_DEFAULT;
  }
}

export function saveNotificationsEnabled(value: boolean): boolean {
  try {
    localStorage.setItem(KEY, value ? "1" : "0");
  } catch {
    return false;
  }
  if (typeof window !== "undefined")
    window.dispatchEvent(new CustomEvent<boolean>(NOTIFICATIONS_CHANGE_EVENT, { detail: value }));
  return true;
}

let permission: NotificationPermission = "prompt";
let permissionEpoch = 0;

function permissionResult(value: unknown): NotificationPermission {
  return value === "prompt" || value === "granted" || value === "denied" || value === "unsupported"
    ? value
    : "unavailable";
}

/** Last permission the OS reported; refreshed by the probes below. */
export function cachedNotificationPermission(): NotificationPermission {
  return permission;
}

export async function probeNotificationPermission(): Promise<NotificationPermission> {
  const epoch = ++permissionEpoch;
  let result: NotificationPermission;
  try {
    result = permissionResult(await invoke<NotificationPermission>("notification_permission"));
  } catch {
    result = "unavailable";
  }
  if (epoch === permissionEpoch) permission = result;
  return permission;
}

/** Shows the OS prompt when undecided; otherwise reports the current state. */
export async function requestNotificationPermission(): Promise<NotificationPermission> {
  const epoch = ++permissionEpoch;
  let result: NotificationPermission;
  try {
    result = permissionResult(
      await invoke<NotificationPermission>("request_notification_permission"),
    );
  } catch {
    result = "unavailable";
  }
  if (epoch === permissionEpoch) permission = result;
  return permission;
}

export function openNotificationSettings(): Promise<void> {
  return invoke<void>("open_notification_settings");
}

/**
 * Tracked from Tauri's focus event rather than `document.hasFocus()`, which
 * WKWebView keeps reporting true after the window drops to the background.
 */
let windowFocused = typeof document !== "undefined" ? document.hasFocus() : true;

export function setWindowFocused(focused: boolean) {
  windowFocused = focused;
  for (const listener of attentionListeners) listener();
}

export function isWindowFocused(): boolean {
  return windowFocused;
}

const attentionListeners = new Set<() => void>();

/** Notified when window focus changes, so the taskbar can follow. */
export function subscribeAttention(listener: () => void): () => void {
  attentionListeners.add(listener);
  return () => attentionListeners.delete(listener);
}

/**
 * OS banners are for when the user is in another app. In-app attention
 * indicators remain independent of desktop delivery.
 */
export function shouldNotify({
  enabled,
  permission,
  windowFocused,
}: {
  enabled: boolean;
  permission: NotificationPermission;
  windowFocused: boolean;
  sessionVisible: boolean;
}): boolean {
  if (!enabled || windowFocused) return false;
  return permission === "granted" || permission === "prompt";
}

export type RequestEvent = {
  kind: "approval" | "question";
  requestId: number;
};
export type NotificationEvent = "finished" | "failed" | RequestEvent;

export type PendingInputNotification = {
  session: Session;
  event: RequestEvent;
};

/**
 * Track each request, including a new request in an already-waiting session.
 * Which sessions wait is the shared attention definition, so the banners, the
 * counters and the request center cannot disagree.
 */
export function pendingInputNotifications(
  sessions: Session[],
): Map<string, PendingInputNotification> {
  const pending = new Map<string, PendingInputNotification>();
  const { input } = sessionsNeedingAttention(sessions, new Set(), { input: true, unseen: false });
  for (const session of input) {
    for (const block of session.blocks) {
      if (block.approval && !block.approval.decided) {
        pending.set(JSON.stringify([session.id, "approval", block.approval.requestId]), {
          session,
          event: { kind: "approval", requestId: block.approval.requestId },
        });
      }
    }
    if (session.pendingQuestion) {
      pending.set(JSON.stringify([session.id, "question", session.pendingQuestion.requestId]), {
        session,
        event: {
          kind: "question",
          requestId: session.pendingQuestion.requestId,
        },
      });
    }
  }
  return pending;
}

/** App name, then the session title, then the reply itself. */
export type NotificationText = {
  title: string;
  subtitle: string;
  body: string;
};

export function notificationText(session: Session, event: NotificationEvent): NotificationText {
  return attentionText(session, attentionKind(event), {
    requestId: typeof event === "string" ? undefined : event.requestId,
    projectName: notificationProjectName(session),
  });
}

function attentionKind(event: NotificationEvent): AttentionKind {
  return typeof event === "string" ? event : "input";
}

function notificationProjectName(session: Session): string {
  return sessionNotificationProject(session.cwd)?.name ?? projectName(session.cwd);
}

const EVENT_CATEGORY = {
  finished: "agentFinished",
  failed: "agentFailed",
  input: "agentInput",
} as const;

/** Bursts within this window leave as one notification. */
let batchDelayMs = 800;

export function setNotificationBatchDelay(ms: number) {
  batchDelayMs = ms;
}

const batcher = createNotificationBatcher(deliver, () => batchDelayMs);

async function deliver(payload: NotificationPayload): Promise<boolean> {
  // Recheck after batching: the owner may have returned during the delay.
  if (windowFocused) return false;
  try {
    return await invoke<boolean>("show_notification", {
      sessionId: payload.sessionId,
      title: payload.title,
      subtitle: payload.subtitle,
      body: payload.body,
      sound: loadSoundsEnabled(),
    });
  } catch {
    return false;
  }
}

/**
 * Sends the banner when policy allows. Resolves true once the OS accepted it
 * so callers can skip the in-app cue: the OS sound stands in for it. A
 * rejected dispatch resolves false so the cue still plays.
 */
export async function notifySession(
  session: Session,
  event: NotificationEvent,
  sessionVisible: boolean,
): Promise<boolean> {
  // A finished or failed discussion stays quiet. One that asks something is announced.
  if (isHiddenDiscussion(session)) return false;
  const occurredAt = Date.now();
  const project = sessionNotificationProject(session.cwd);
  if (!project) return false;
  return notifyProjectSession(session, event, sessionVisible, {
    projectId: project.id,
    category: EVENT_CATEGORY[attentionKind(event)],
    occurredAt,
  });
}

/** Click targets of background work notifications, sent in place of a session
 * ID. A click on one opens that view instead of a session. */
export const BACKGROUND_NOTIFICATION_TARGETS = {
  tasks: "background:tasks",
  automations: "background:automations",
  summary: "background:summary",
  assistant: "background:assistant",
  /** Items of the signed-in account's feed (new device, announcements). */
  account: "background:account",
  /** Social items that wait for the owner (account requests, browser tasks needing a person). */
  social: "background:social",
  socialHost: "background:social-host",
  /** Social accounts that need a new sign-in; the account id follows after a colon. */
  socialAccounts: "background:social-accounts",
  /** One Social post; the computer, the post and its time follow, each after a colon. */
  socialPost: "background:social-post",
  /** Pull request news that belongs to no conversation (a finished review guide). */
  pullRequests: "background:pull-requests",
} as const;

/** Assistant messages keep the same native delivery, mute and privacy gates. */
export async function notifyAssistant(input: {
  title: string;
  body: string;
  kind: AttentionKind;
  projectPath?: string;
  projectPaths?: string[];
  occurredAt: number;
}): Promise<boolean> {
  // The log follows the event setting alone; the banner also needs the master switch and an
  // unfocused window.
  if (!loadNotificationEvents()[input.kind]) return false;
  let locked = false;
  for (const path of new Set([
    ...(input.projectPaths ?? []),
    ...(input.projectPath ? [input.projectPath] : []),
  ])) {
    const project = knownNotificationProject(path);
    if (
      !project ||
      !allowsProjectNotification({
        projectId: project.id,
        category: EVENT_CATEGORY[input.kind],
        occurredAt: input.occurredAt,
      })
    )
      return false;
    // A queued event cannot reveal a project that was locked after creation.
    if (isProjectLocked(path)) locked = true;
  }
  logNotification({
    kind: "assistant",
    key: `assistant:${input.title}`,
    title: input.title,
    label: input.body,
    target: BACKGROUND_NOTIFICATION_TARGETS.assistant,
    occurredAt: input.occurredAt,
    locked,
  });
  if (
    locked ||
    !shouldNotify({
      enabled: loadNotificationsEnabled(),
      permission,
      windowFocused,
      sessionVisible: false,
    })
  )
    return false;
  return deliver({
    sessionId: BACKGROUND_NOTIFICATION_TARGETS.assistant,
    kind: input.kind,
    title: input.title,
    subtitle: "",
    body: input.body,
    projectName: "",
    sessionTitle: "",
  });
}

/**
 * A watched pull request woke a conversation the owner is not looking at. The project's
 * "Pull requests" category gates the history row, the banner and the cue alike; a locked project
 * is masked. The banner needs the global switch and an unfocused window; when none leaves, the
 * linked-activity cue plays instead. Resolves true once the OS accepted the banner. A review
 * guide run belongs to no conversation: it names its project (`cwd`) alone. A click on the
 * banner or the history row opens the pull request panel: beside the woken conversation, or on
 * the Guide tab for a guide.
 */
export async function notifyPullRequestWake(
  input: (
    | { session: { id: string; cwd: string }; cwd?: undefined }
    | { session?: undefined; cwd: string }
  ) & {
    title: string;
    body: string;
    /** The pull request's GitHub URL. */
    url: string;
    failed: boolean;
    occurredAt: number;
  },
): Promise<boolean> {
  const cwd = input.session?.cwd ?? input.cwd ?? "";
  const project = sessionNotificationProject(cwd);
  if (!project) return false;
  const subject: NotificationSubject = {
    projectId: project.id,
    category: "pullRequests",
    occurredAt: input.occurredAt,
  };
  if (!allowsProjectNotification(subject)) return false;
  const locked = isProjectLocked(cwd);
  const target = input.session
    ? pullRequestWakeTarget(input.session.id, input.url)
    : pullRequestGuideTarget(cwd, input.url);
  logNotification({
    kind: "notice",
    ...(input.failed ? { tone: "danger" as const } : {}),
    key: `pull-request:${input.session?.id ?? project.id}:${input.title}:${input.body}`,
    title: input.title,
    label: input.body,
    // A wake's row reads as its conversation; both rows open through the target.
    ...(input.session ? { session: input.session } : {}),
    target,
    occurredAt: input.occurredAt,
    locked,
  });
  const payload: NotificationPayload = {
    sessionId: target,
    kind: input.failed ? "failed" : "finished",
    title: input.title,
    subtitle: "",
    body: input.body,
    projectName: project.name,
    sessionTitle: "",
  };
  const sent =
    shouldNotify({
      enabled: loadNotificationsEnabled(),
      permission,
      windowFocused,
      sessionVisible: false,
    }) && (await deliver(locked ? maskLockedNotification(payload) : payload));
  if (!sent) playCue("linkedActivity", subject);
  return sent;
}

/**
 * One item of the account's notification feed, announced by the desktop. The global switch and
 * the unfocused-window rule apply like for every other banner; the per-event OS channel and the
 * quiet hours were already applied by `planFeed`.
 */
export async function notifyServerItem(
  item: { title: string; body: string; createdAt?: string },
  options: { log?: boolean } = {},
): Promise<boolean> {
  // The item's own time keeps a retried banner the same occurrence, so a repeat never counts up
  // or turns the row unread again; `log: false` skips an item the caller already logged.
  const created = Date.parse(item.createdAt ?? "");
  if (options.log !== false)
    logNotification({
      kind: "account",
      key: `account:${item.title}`,
      title: item.title,
      label: item.body,
      target: BACKGROUND_NOTIFICATION_TARGETS.account,
      occurredAt: Number.isFinite(created) ? created : Date.now(),
    });
  if (
    !shouldNotify({
      enabled: loadNotificationsEnabled(),
      permission,
      windowFocused,
      sessionVisible: false,
    })
  )
    return false;
  return deliver({
    sessionId: BACKGROUND_NOTIFICATION_TARGETS.account,
    kind: "finished",
    title: item.title,
    subtitle: "",
    body: item.body,
    projectName: "",
    sessionTitle: "",
  });
}

function socialWaitingReason(item: SocialWaitingItem): string {
  if (item.feedback) {
    const { decision, text } = item.feedback;
    const answer = decision && (decision === "approve" ? t("Looks good") : t("Changes requested"));
    return [answer, text].filter(Boolean).join(", ");
  }
  switch (item.reason) {
    case "challenge":
      return t("Security check");
    case "verification":
      return t("Verification code");
    case "login":
      return t("Sign-in needed");
    case "unexpected_screen":
      return t("Unexpected page");
    default:
      return item.kind === "signIn" ? t("Sign-in needed") : t("Account request");
  }
}

function socialWaitingTitle(item: SocialWaitingItem): string {
  if (item.kind === "accountRequest") return t("Account request");
  if (item.kind === "feedback") return t("New feedback on a post");
  return item.kind === "signIn" ? t("Sign in again") : t("Waiting for you");
}

/** Where a click on this item goes: the post or the account it is about, Command otherwise. */
export function socialWaitingTarget(item?: SocialWaitingItem, machineId?: string): string {
  if (item?.feedback)
    return [
      BACKGROUND_NOTIFICATION_TARGETS.socialPost,
      encodeURIComponent(machineId ?? ""),
      encodeURIComponent(item.feedback.campaignId),
      item.feedback.scheduledAt,
    ].join(":");
  const accountId = item?.kind === "signIn" ? item.accountId : undefined;
  if (machineId) {
    const host = `${BACKGROUND_NOTIFICATION_TARGETS.socialHost}:${encodeURIComponent(machineId)}`;
    return accountId ? `${host}:${encodeURIComponent(accountId)}` : host;
  }
  return accountId
    ? `${BACKGROUND_NOTIFICATION_TARGETS.socialAccounts}:${accountId}`
    : BACKGROUND_NOTIFICATION_TARGETS.social;
}

/**
 * Social items seen for the first time that wait for the owner. Each one is logged (event
 * setting "needs your input", mute and lock apply, a locked project is masked); one banner
 * leaves for the batch when the global switch, permission and the unfocused-window rule allow
 * it. Text carries the platform and the reason only, never a project, account name or the
 * AI's own wording. Feedback on a preview adds its shortened text to the body, never the title. A locked item is logged masked and never bannered.
 */
export async function notifySocialWaiting(
  items: readonly SocialWaitingItem[],
  now = Date.now(),
  machineId?: string,
): Promise<boolean> {
  if (!loadNotificationEvents().input) return false;
  const open: SocialWaitingItem[] = [];
  for (const item of items) {
    const visibility = socialWaitingVisibility(item, { now });
    if (visibility === "muted") continue;
    logNotification({
      kind: "background",
      key: `social:${item.id}`,
      title: socialWaitingTitle(item),
      label: `${SOCIAL_PLATFORM_NAMES[item.platform]}, ${socialWaitingReason(item)}`,
      target: socialWaitingTarget(item, machineId),
      occurredAt: item.at,
      locked: visibility === "locked",
    });
    if (visibility === "open") open.push(item);
  }
  if (
    !open.length ||
    !shouldNotify({
      enabled: loadNotificationsEnabled(),
      permission,
      windowFocused,
      sessionVisible: false,
    })
  )
    return false;
  const single = open.length === 1 ? open[0] : undefined;
  return deliver({
    sessionId: socialWaitingTarget(single, machineId),
    kind: "input",
    title: single ? socialWaitingTitle(single) : t("Social Media"),
    subtitle: "",
    body: single
      ? `${SOCIAL_PLATFORM_NAMES[single.platform]}, ${socialWaitingReason(single)}`
      : t("{p0} items are waiting for you", { p0: open.length }),
    projectName: "",
    sessionTitle: "",
  });
}

/** Whether a daily summary would be announced right now. Checked before the
 * summary is gathered so a focused or denied app does no multi-machine work. */
export function canNotifyDailySummary(): boolean {
  return shouldNotify({
    enabled: loadNotificationsEnabled(),
    permission,
    windowFocused,
    sessionVisible: false,
  });
}

/** The daily summary of background work. The global switch applies; it has no
 * event setting of its own beyond the summary's own toggle. */
export async function notifyDailySummary(
  headline: string,
  occurredAt = Date.now(),
): Promise<boolean> {
  if (!canNotifyDailySummary()) return false;
  // A retry of one summary passes the same `occurredAt`, so history dedupes it
  // instead of adding a row per attempt.
  logNotification({
    kind: "background",
    key: "background:summary",
    title: t("Daily summary"),
    label: headline,
    target: BACKGROUND_NOTIFICATION_TARGETS.summary,
    occurredAt,
  });
  return deliver({
    sessionId: BACKGROUND_NOTIFICATION_TARGETS.summary,
    kind: "finished",
    title: t("Daily summary"),
    subtitle: "",
    body: headline,
    projectName: "",
    sessionTitle: "",
  });
}

/**
 * A task or background automation on some machine changed in a way the owner
 * should hear about. Desktop delivery requires an unfocused app; the global
 * switch and the event's own setting still apply.
 */
export async function notifyBackground(transition: {
  target: Exclude<
    keyof typeof BACKGROUND_NOTIFICATION_TARGETS,
    "summary" | "assistant" | "account" | "social" | "socialAccounts" | "socialPost"
  >;
  kind: AttentionKind;
  message: string;
}): Promise<boolean> {
  if (!loadNotificationEvents()[transition.kind]) return false;
  const body = transition.target === "tasks" ? t("Background task") : t("Background automation");
  logNotification({
    kind: "background",
    key: `background:${transition.target}:${transition.message}`,
    title: transition.message,
    label: body,
    target: BACKGROUND_NOTIFICATION_TARGETS[transition.target],
    occurredAt: Date.now(),
  });
  if (
    !shouldNotify({
      enabled: loadNotificationsEnabled(),
      permission,
      windowFocused,
      sessionVisible: false,
    })
  )
    return false;
  return deliver({
    sessionId: BACKGROUND_NOTIFICATION_TARGETS[transition.target],
    kind: transition.kind,
    title: transition.message,
    subtitle: "",
    body,
    projectName: "",
    sessionTitle: "",
  });
}

/** The banner of a reminder that just fell due; a click on it opens the conversation. */
export async function notifyReminder(reminder: DueReminder): Promise<boolean> {
  if (
    !shouldNotify({
      enabled: loadNotificationsEnabled(),
      permission,
      windowFocused,
      sessionVisible: false,
    })
  )
    return false;
  const payload: NotificationPayload = {
    sessionId: reminderKey(reminder),
    kind: "input",
    title: t("Reminder"),
    subtitle: "",
    body: reminder.title,
    projectName: "",
    sessionTitle: "",
  };
  return deliver(isProjectLocked(reminder.cwd) ? maskLockedNotification(payload) : payload);
}

/** The id every window and every list knows a conversation by; a remote tab has its own. */
const hostSessionId = (session: Session) => remoteSessionFor(session.id) ?? session.id;

/**
 * One banner per issue event, also across app restarts. Each error block of a turn is its own
 * event. `summary` marks an announcement made from a Host's session summary before the session
 * was opened: the error block that opening later shows for the same turn is that same event,
 * not a new one.
 */
export async function announceSessionIssue(
  session: Session,
  issue: "retrying" | "failed" | "usage-limited",
  sessionVisible: boolean,
  source?: "summary",
): Promise<void> {
  const key = JSON.stringify([hostSessionId(session), turnKey(session), issue]);
  const error = issue === "retrying" ? "" : turnErrorId(session);
  if (!(await claimIssue(key, source === "summary" ? undefined : error))) return;
  await notifySession(session, "failed", sessionVisible);
}

/**
 * One banner per question or approval, whichever window or list notices it first. `listed` is what
 * a Host's list knows of a request that no transcript here shows.
 */
export async function announceSessionRequest(
  session: Session,
  event: RequestEvent,
  sessionVisible: boolean,
  listed?: Pick<AnnouncedRequest, "run" | "prompt">,
): Promise<void> {
  const request = listed
    ? { sessionId: hostSessionId(session), kind: event.kind, ...listed }
    : transcriptRequest(session, event);
  if (await claimRequest(request)) await notifySession(session, event, sessionVisible);
}

export function transcriptRequest(session: Session, event: RequestEvent): AnnouncedRequest {
  const question = event.kind === "question" ? session.pendingQuestion : undefined;
  return {
    sessionId: hostSessionId(session),
    kind: event.kind,
    id: event.requestId,
    // As the Host shortens it for its list.
    prompt: truncateGraphemes(question?.questions[0]?.prompt ?? question?.title ?? "", 100),
  };
}

/** One banner per finished turn, whichever window or list notices it first. */
export async function announceSessionFinished(
  session: Session,
  sessionVisible: boolean,
  turn: EndedTurn = { endedAt: turnEndedAt(session), otherwise: turnKey(session) },
): Promise<void> {
  const outcome = turnOutcome(session);
  if (outcome === "failed" || outcome === "usage-limited") {
    await announceSessionIssue(session, outcome, sessionVisible);
    return;
  }
  const occurredAt = Date.now();
  const project = sessionNotificationProject(session.cwd);
  if (!project) return;
  const first = await claimFinish(hostSessionId(session), turn);
  // A turn that stays quiet is dealt with too: no list speaks up for it later.
  if (
    !first ||
    outcome === "interrupted" ||
    session.inboxAsk ||
    session.orchestrationLeadId ||
    sessionDelegationParent(session)?.kind === "subagent"
  )
    return;
  const subject: NotificationSubject = {
    projectId: project.id,
    category: "agentFinished",
    occurredAt,
  };
  const sent = await notifyProjectSession(session, "finished", sessionVisible, subject);
  if (!sent) playCue("turnFinished", subject);
}

async function notifyProjectSession(
  session: Session,
  event: NotificationEvent,
  sessionVisible: boolean,
  subject: NotificationSubject,
): Promise<boolean> {
  const kind = attentionKind(event);
  const usageLimited = kind === "failed" && sessionTurnStatus(session) === "usage-limited";
  // The phone hears about it when the owner is away and the project allows notifications. Only
  // the event kind and a hash of the turn leave this computer; see serverRuntime.
  if (!usageLimited && !windowFocused && allowsProjectNotification(subject)) {
    reportAgentEvent(
      kind,
      [session.id, turnKey(session), JSON.stringify(event)],
      subject.occurredAt,
    );
  }
  if (kind !== "input" && loadNotificationEvents()[kind] && allowsProjectNotification(subject)) {
    logNotification({
      kind: usageLimited ? "notice" : kind,
      ...(usageLimited ? { tone: "warning" as const } : {}),
      key: `${session.id}:${kind}:${turnKey(session)}${kind === "failed" ? `:${turnErrorId(session)}` : ""}`,
      title: session.title,
      label: attentionText(session, kind, { projectName: notificationProjectName(session) }).body,
      session,
      // A turn that ended before this was announced (written after a reconnect) keeps its own
      // time; the announcement time is stored apart.
      occurredAt: Math.min(turnEndedAt(session) ?? Infinity, subject.occurredAt ?? Date.now()),
      announcedAt: subject.occurredAt ?? Date.now(),
      locked: isProjectLocked(session.cwd),
    });
  }
  const payload = decideNotification(
    session,
    kind,
    {
      requestId: typeof event === "string" ? undefined : event.requestId,
      projectName: notificationProjectName(session),
    },
    {
      enabled: loadNotificationsEnabled(),
      permission,
      eventEnabled: loadNotificationEvents()[kind],
      projectAllowed: allowsProjectNotification(subject),
      windowFocused,
      sessionVisible,
    },
  );
  if (!payload) return false;
  const cwd = session.cwd;
  return batcher.enqueue(
    isProjectLocked(cwd) ? maskLockedNotification(payload) : payload,
    (queued) => {
      // Preferences and privacy may change while this event waits in the burst.
      // Keep its original occurrence so resuming never replays suppressed work.
      if (
        !shouldNotify({
          enabled: loadNotificationsEnabled(),
          permission,
          windowFocused,
          sessionVisible,
        }) ||
        !loadNotificationEvents()[kind] ||
        !allowsProjectNotification(subject)
      )
        return null;
      return isProjectLocked(cwd) ? maskLockedNotification(queued) : queued;
    },
  );
}
