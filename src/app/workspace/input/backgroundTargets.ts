import { BACKGROUND_NOTIFICATION_TARGETS } from "../../../features/notifications/model/notifications";
import {
  pullRequestFromClick,
  type PullRequestClick,
} from "../../../features/notifications/model/pullRequestNotification";
import {
  requestSocialScreen,
  SOCIAL_PANEL_EVENT,
} from "../../../features/social/model/socialNavigation";
import { requestSummaryPanel } from "../../../features/tasks/model/dailySummaryClient";

/** Window event that asks the workspace to open a background notification target. */
export const OPEN_BACKGROUND_TARGET_EVENT = "bycoda:open-background-target";

export function requestBackgroundTarget(target: string) {
  window.dispatchEvent(new CustomEvent<string>(OPEN_BACKGROUND_TARGET_EVENT, { detail: target }));
}

export type BackgroundTargetActions = {
  onOpenTasks: () => void;
  onOpenAutomations: () => void;
  openSettings: (section: "account") => void;
  /** Opens the pull request a notification names, beside its conversation or project. */
  onOpenPullRequest: (click: PullRequestClick) => Promise<void>;
};

/**
 * The view a `background:*` target opens, shared by OS banner clicks and the
 * notification history, or `null` when the target is a conversation. A pull request wake names
 * a conversation too; banner clicks route it to the window holding that conversation first.
 */
export function backgroundTargetAction(
  target: string,
  actions: BackgroundTargetActions,
): (() => void) | null {
  const openAssistant = () =>
    window.dispatchEvent(new CustomEvent("bycoda:open-assistant", { detail: { tab: "today" } }));
  const openSocial = (accountId?: string, machineId?: string) => {
    window.dispatchEvent(new CustomEvent(SOCIAL_PANEL_EVENT, { detail: { cwd: "" } }));
    requestSocialScreen(
      accountId ? "accounts" : "command",
      accountId ? { accountId } : undefined,
      machineId,
    );
  };
  // A guide (and, from the history, a wake) opens its pull request's panel.
  const pullRequest = pullRequestFromClick(target);
  if (pullRequest)
    return () => {
      void actions.onOpenPullRequest(pullRequest).catch((error: unknown) => {
        console.warn("Could not open the pull request", error);
      });
    };
  const hostPrefix = `${BACKGROUND_NOTIFICATION_TARGETS.socialHost}:`;
  if (target.startsWith(hostPrefix)) {
    const [host, account, extra] = target.slice(hostPrefix.length).split(":");
    if (!host || extra !== undefined) return null;
    try {
      const machineId = decodeURIComponent(host);
      const accountId = account ? decodeURIComponent(account) : undefined;
      return () => openSocial(accountId, machineId);
    } catch {
      return null;
    }
  }
  const postPrefix = `${BACKGROUND_NOTIFICATION_TARGETS.socialPost}:`;
  if (target.startsWith(postPrefix)) {
    const [host, post, at, extra] = target.slice(postPrefix.length).split(":");
    if (!post || !at || !Number.isFinite(Number(at)) || extra !== undefined) return null;
    try {
      const machineId = decodeURIComponent(host) || undefined;
      const campaignId = decodeURIComponent(post);
      return () => {
        window.dispatchEvent(new CustomEvent(SOCIAL_PANEL_EVENT, { detail: { cwd: "" } }));
        requestSocialScreen("content", { campaignId, at: Number(at) }, machineId);
      };
    } catch {
      return null;
    }
  }
  const accountPrefix = `${BACKGROUND_NOTIFICATION_TARGETS.socialAccounts}:`;
  if (
    target === BACKGROUND_NOTIFICATION_TARGETS.socialAccounts ||
    target.startsWith(accountPrefix)
  ) {
    // Accounts opens that account; a target without one shows the list.
    const accountId = target.slice(accountPrefix.length);
    return () => {
      window.dispatchEvent(new CustomEvent(SOCIAL_PANEL_EVENT, { detail: { cwd: "" } }));
      requestSocialScreen("accounts", accountId ? { accountId } : undefined);
    };
  }
  switch (target) {
    case BACKGROUND_NOTIFICATION_TARGETS.tasks:
      return actions.onOpenTasks;
    case BACKGROUND_NOTIFICATION_TARGETS.automations:
      return actions.onOpenAutomations;
    case BACKGROUND_NOTIFICATION_TARGETS.summary:
      return () => {
        requestSummaryPanel();
        actions.onOpenTasks();
      };
    case BACKGROUND_NOTIFICATION_TARGETS.assistant:
    case "": // Rust assistant banners carry no session.
      return openAssistant;
    case BACKGROUND_NOTIFICATION_TARGETS.social:
      // Command lists the waiting account requests and browser tasks.
      return () => openSocial();
    case BACKGROUND_NOTIFICATION_TARGETS.account:
      return () => actions.openSettings("account");
    case BACKGROUND_NOTIFICATION_TARGETS.pullRequests:
      // A history row stored before guides named their pull request; the app is in front.
      return () => {};
    default:
      return null;
  }
}
