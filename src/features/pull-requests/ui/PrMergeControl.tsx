import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useRetainedState } from "../../../shared/hooks/useRetainedState";
import { errorText } from "../../../shared/lib/errors";
import { openUrlSafely } from "../../../shared/lib/openUrlSafely";
import { useT, type t as appT } from "../../../shared/i18n";
import {
  PULL_REQUEST_CONFIRM,
  type MergeMethod,
  type PullRequestAction,
  type PullRequestDetail,
} from "../../../shared/model/host-contracts/pull-requests";
import { Button } from "../../../shared/ui/Button";
import { useConfirm, type ConfirmRequest } from "../../../shared/ui/ConfirmDialog";
import {
  GitBranch,
  GitCommitVertical,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  RefreshCw,
  X,
} from "../../../shared/ui/icons";
import { InlineError } from "../../../shared/ui/InlineError";
import { SplitButton, type SplitButtonAction } from "../../../shared/ui/SplitButton";
import { resolveMergeControl, type MergeBlocker, type MergeControl } from "../model/mergeControl";
import { pullRequestErrorMessage } from "../model/prErrors";
import { pullRequestRequest } from "../model/pullRequestClient";
import { pullRequestKeys } from "../model/pullRequestQueries";

type Translate = typeof appT;

/** The primary button's label for each state of the merge control. */
export function mergeControlLabel(control: MergeControl, t: Translate): string {
  switch (control.kind) {
    case "resolve-conflicts":
      return t("Resolve conflicts");
    case "ready":
      return t("Ready for review");
    case "merge":
      return control.method ? mergeMethodLabel(control.method, t) : t("Merge pull request");
    case "enable-auto-merge":
      return t("Enable auto-merge");
    case "disable-auto-merge":
      return t("Disable auto-merge");
    case "queued":
      return t("In merge queue");
    case "merged":
      return t("Merged");
    case "closed":
      return t("Closed");
  }
}

/** Why the primary action cannot finish yet, as the button's description. */
export function mergeBlockerText(blocker: MergeBlocker, t: Translate): string {
  switch (blocker) {
    case "conflicts":
      return t("This branch has conflicts that must be resolved.");
    case "draft":
      return t("This pull request is still a draft.");
    case "checks-failing":
      return t("Some checks are failing.");
    case "checks-pending":
      return t("Checks are still running.");
    case "changes-requested":
      return t("A reviewer requested changes.");
    case "review-required":
      return t("A review is required before merging.");
    case "behind":
      return t("This branch is behind the base branch.");
    case "checking":
      return t("GitHub is still checking whether this can merge.");
    case "blocked":
      return t("Branch protection blocks merging.");
    case "merge-queue":
      return t("Waiting in the merge queue.");
    case "no-permission":
      return t("You do not have permission to do this.");
    case "no-method":
      return t("The repository allows no merge method.");
    case "unsupported":
      return t("This pull request does not support that action.");
  }
}

export function mergeMethodLabel(method: MergeMethod, t: Translate): string {
  switch (method) {
    case "merge":
      return t("Merge pull request");
    case "squash":
      return t("Squash and merge");
    case "rebase":
      return t("Rebase and merge");
  }
}

function mergeMethodDescription(method: MergeMethod, t: Translate): string {
  switch (method) {
    case "merge":
      return t("Add every commit to the base branch.");
    case "squash":
      return t("Combine the commits into one.");
    case "rebase":
      return t("Add the commits without a merge commit.");
  }
}

function mergeMethodIcon(method: MergeMethod) {
  switch (method) {
    case "merge":
      return <GitMerge className="icon-sm" strokeWidth={1.5} />;
    case "squash":
      return <GitCommitVertical className="icon-sm" strokeWidth={1.5} />;
    case "rebase":
      return <GitBranch className="icon-sm" strokeWidth={1.5} />;
  }
}

type Confirmation = Pick<ConfirmRequest, "title" | "message" | "confirmLabel" | "pendingLabel"> & {
  danger?: boolean;
};

/** The confirmation of an action that cannot be undone with one click, or null to run it at once. */
export function actionConfirmation(
  action: PullRequestAction,
  method: MergeMethod | undefined,
  detail: Pick<PullRequestDetail, "baseBranch" | "headBranch">,
  t: Translate,
): Confirmation | null {
  const source = detail.headBranch ? `“${detail.headBranch}”` : t("this branch");
  const destination = detail.baseBranch ? `“${detail.baseBranch}”` : t("the base branch");
  const branches = { p0: source, p1: destination };
  switch (action) {
    case "merge":
      if (method === "squash")
        return {
          title: t("Squash and merge?"),
          message: t("The commits from {p0} will be combined into one commit on {p1}.", branches),
          confirmLabel: t("Squash and merge"),
          pendingLabel: t("Merging…"),
        };
      if (method === "rebase")
        return {
          title: t("Rebase and merge?"),
          message: t("The commits from {p0} will be rebased individually onto {p1}.", branches),
          confirmLabel: t("Rebase and merge"),
          pendingLabel: t("Merging…"),
        };
      return {
        title: t("Merge this pull request?"),
        message: t("Every commit from {p0} will be added to {p1} with a merge commit.", branches),
        confirmLabel: t("Merge pull request"),
        pendingLabel: t("Merging…"),
      };
    case "enable-auto-merge":
      return {
        title: t("Enable auto-merge?"),
        message: t("GitHub merges this pull request into {p0} once its requirements are met.", {
          p0: destination,
        }),
        confirmLabel: t("Enable auto-merge"),
        pendingLabel: t("Updating…"),
      };
    case "close":
      return {
        title: t("Close this pull request?"),
        message: t("The pull request will close without merging. You can reopen it later."),
        confirmLabel: t("Close pull request"),
        pendingLabel: t("Closing…"),
        danger: true,
      };
    default:
      return null;
  }
}

const HEAD_SHA = /^[0-9a-f]{40}$/i;

type Props = {
  cwd: string;
  detail: PullRequestDetail;
  /** Asks the session to resolve conflicts; without it GitHub's conflict page opens. */
  onResolveConflicts?: () => void;
  /** The Host's answer after a state change, for owners that show the pull request elsewhere. */
  onDetail?: (detail: PullRequestDetail) => void;
};

/**
 * The pull request's one primary control: resolve conflicts, ready for review, merge (with the
 * repository's methods in the menu), auto-merge, or the finished state. Every action carries the
 * head SHA the panel shows, so the Host refuses it when new commits arrived. Merge, auto-merge
 * and close are confirmed; draft, ready, reopen and branch updates are reversible and run at once.
 */
export function PrMergeControl({ cwd, detail, onResolveConflicts, onDetail }: Props) {
  const t = useT();
  const queryClient = useQueryClient();
  const { confirm, dialog } = useConfirm();
  const [preferred, setPreferred] = useRetainedState<MergeMethod | null>(
    `pullRequests:mergeMethod:${detail.ref.repo.toLowerCase()}`,
    null,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = useRef(true);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- owns in-flight Host action completions only while this pull request's control is mounted.
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  const control = resolveMergeControl(detail, preferred ?? undefined);
  const open = detail.state === "open";
  const reopen = control.kind === "closed" && detail.capabilities.close && detail.viewer.canUpdate;

  const run = async (action: PullRequestAction, method?: MergeMethod) => {
    if (!HEAD_SHA.test(detail.headSha))
      throw new Error(t("Refresh the pull request, then try again."));
    try {
      const next = await pullRequestRequest(cwd, "pullRequests.action", {
        ref: detail.ref,
        action,
        ...(method ? { method } : {}),
        expectedHeadSha: detail.headSha,
        confirm: PULL_REQUEST_CONFIRM.state,
      });
      queryClient.setQueryData(pullRequestKeys.part(cwd, "detail", detail.ref), next);
      void queryClient.invalidateQueries({
        queryKey: pullRequestKeys.part(cwd, "snapshot", detail.ref),
      });
      if (active.current) onDetail?.(next);
    } catch (cause) {
      // A moved head or a changed state: read the pull request again before the next try.
      void queryClient.invalidateQueries({
        queryKey: pullRequestKeys.part(cwd, "detail", detail.ref),
      });
      throw new Error(pullRequestErrorMessage(cause, t));
    }
  };

  const start = (action: PullRequestAction, method?: MergeMethod) => {
    if (busy) return;
    setError(null);
    const confirmation = actionConfirmation(action, method, detail, t);
    if (confirmation) {
      void confirm({
        ...confirmation,
        tone: confirmation.danger ? "danger" : "neutral",
        details: HEAD_SHA.test(detail.headSha)
          ? t("Reviewed head: {p0}", { p0: detail.headSha.slice(0, 7) })
          : undefined,
        onConfirm: () => run(action, method),
      }).catch(() => {});
      return;
    }
    setBusy(true);
    void run(action, method)
      .catch((cause: unknown) => {
        if (active.current) setError(errorText(cause));
      })
      .finally(() => {
        if (active.current) setBusy(false);
      });
  };

  const onPrimary = () => {
    if (reopen) return start("reopen");
    if (control.kind === "resolve-conflicts") {
      if (onResolveConflicts) onResolveConflicts();
      else openUrlSafely(`${detail.url}/conflicts`);
      return;
    }
    if (control.action) start(control.action, control.method);
  };

  const actions: SplitButtonAction[] = [];
  if (open && (control.kind === "merge" || control.kind === "enable-auto-merge"))
    for (const method of detail.mergeMethods)
      actions.push({
        id: `method:${method}`,
        label: mergeMethodLabel(method, t),
        description: mergeMethodDescription(method, t),
        icon: mergeMethodIcon(method),
        checked: control.method === method,
        selectionRole: "radio",
        onSelect: () => setPreferred(method),
      });
  const methodCount = actions.length;
  const pushSectionAction = (action: SplitButtonAction) => {
    const firstAfterMethods = methodCount > 0 && actions.length === methodCount;
    actions.push(firstAfterMethods ? { ...action, separatorBefore: true } : action);
  };
  const canAutoMerge =
    detail.autoMergeAllowed && detail.capabilities.autoMerge && detail.viewer.canMerge;
  if (open && !detail.isDraft && control.kind === "merge" && canAutoMerge && control.method)
    pushSectionAction({
      id: "enable-auto-merge",
      label: t("Enable auto-merge"),
      description: t("Merge once the requirements are met."),
      icon: <GitMerge className="icon-sm" strokeWidth={1.5} />,
      popup: "dialog",
      onSelect: () => start("enable-auto-merge", control.method),
    });
  if (detail.autoMerge && control.kind !== "disable-auto-merge" && canAutoMerge)
    pushSectionAction({
      id: "disable-auto-merge",
      label: t("Disable auto-merge"),
      icon: <X className="icon-sm" strokeWidth={1.5} />,
      onSelect: () => start("disable-auto-merge"),
    });
  if (
    open &&
    detail.capabilities.updateBranch &&
    detail.viewer.canUpdateBranch &&
    (detail.mergeState === "behind" || (detail.behindBy ?? 0) > 0)
  )
    pushSectionAction({
      id: "update-branch",
      label: t("Update branch"),
      description: t("Bring in the latest changes from {p0}.", {
        p0: detail.baseBranch || t("the base branch"),
      }),
      icon: <RefreshCw className="icon-sm" strokeWidth={1.5} />,
      onSelect: () => start("update-branch"),
    });
  const canEdit = detail.capabilities.draft && detail.viewer.canUpdate;
  if (open && detail.isDraft && control.kind !== "ready" && canEdit)
    pushSectionAction({
      id: "ready",
      label: t("Ready for review"),
      icon: <GitPullRequest className="icon-sm" strokeWidth={1.5} />,
      onSelect: () => start("ready"),
    });
  if (open && !detail.isDraft && canEdit)
    pushSectionAction({
      id: "draft",
      label: t("Convert to draft"),
      icon: <GitPullRequestDraft className="icon-sm" strokeWidth={1.5} />,
      onSelect: () => start("draft"),
    });
  if (open && detail.capabilities.close && detail.viewer.canUpdate)
    actions.push({
      id: "close",
      label: t("Close pull request"),
      icon: <GitPullRequestClosed className="icon-sm" strokeWidth={1.5} />,
      danger: true,
      separatorBefore: true,
      popup: "dialog",
      onSelect: () => start("close"),
    });

  const label = reopen ? t("Reopen pull request") : mergeControlLabel(control, t);
  const enabled = reopen || control.enabled;
  const blocker = reopen || !control.blocker ? "" : mergeBlockerText(control.blocker, t);
  const icon =
    control.kind === "closed" ? (
      reopen ? (
        <GitPullRequest className="icon-sm" strokeWidth={1.5} />
      ) : (
        <GitPullRequestClosed className="icon-sm" strokeWidth={1.5} />
      )
    ) : control.kind === "ready" ? (
      <GitPullRequest className="icon-sm" strokeWidth={1.5} />
    ) : (
      <GitMerge className="icon-sm" strokeWidth={1.5} />
    );

  const shared = {
    type: "button",
    variant: enabled && !reopen ? "primary" : "secondary",
    startIcon: icon,
    disabled: !enabled,
    disabledReason: !enabled && blocker ? blocker : undefined,
    tooltip: enabled && blocker ? blocker : undefined,
    "aria-description": blocker || undefined,
    loading: busy,
    "data-pr-merge-control": reopen ? "reopen" : control.kind,
    onClick: onPrimary,
  } as const;
  return (
    <>
      {actions.length > 0 ? (
        <SplitButton
          {...shared}
          label={label}
          menuLabel={t("Pull request actions")}
          actions={actions}
          menuDisabled={busy}
        />
      ) : (
        // Nothing else to offer (merged, or no permission): one plain control, no empty menu.
        <Button {...shared}>{label}</Button>
      )}
      {error ? (
        <InlineError className="w-full" details={error}>
          {t("Could not complete this action.")}
        </InlineError>
      ) : null}
      {dialog}
    </>
  );
}
