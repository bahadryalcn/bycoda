import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useFormat, useT } from "../../../shared/i18n";
import {
  PULL_REQUEST_CONFIRM,
  PULL_REQUESTS_WRITE_CAPABILITY,
  type PullRequestDetail,
} from "../../../shared/model/host-contracts/pull-requests";
import { Button } from "../../../shared/ui/Button";
import { useConfirm } from "../../../shared/ui/ConfirmDialog";
import { RotateCcw, ShieldCheck } from "../../../shared/ui/icons";
import { InlineError } from "../../../shared/ui/InlineError";
import { toast } from "../../../shared/ui/ToastRegion";
import { usePullRequestSupport } from "../hooks/usePullRequestSupport";
import { pullRequestErrorMessage } from "../model/prErrors";
import { pullRequestRequest } from "../model/pullRequestClient";
import { pullRequestKeys } from "../model/pullRequestQueries";

/** What the checks area offers: rerunning failed checks, approving held workflow runs. */
export function checksActions(detail: PullRequestDetail): { rerun: number; approve: number } {
  if (detail.state !== "open") return { rerun: 0, approve: 0 };
  // The Host reruns failed and cancelled checks when asked for the failed ones.
  const failed = detail.checkRuns.filter(
    (check) => check.status === "failure" || check.status === "cancelled",
  ).length;
  return {
    rerun: detail.capabilities.rerunChecks ? failed : 0,
    approve: detail.capabilities.approveWorkflows ? detail.checks.awaitingApproval : 0,
  };
}

/**
 * Compact actions above the Summary's checks: rerun the failed checks, and approve the workflow
 * runs GitHub holds for an outside contributor. Approval runs the contributor's code on the
 * repository's runners, so it is confirmed with the head it approves; a rerun repeats what
 * already ran and starts at once. Nothing shows on a Host without pull request writes.
 */
export function PrChecksActions({ cwd, detail }: { cwd: string; detail: PullRequestDetail }) {
  const t = useT();
  const { formatNumber } = useFormat();
  const queryClient = useQueryClient();
  const { confirm, dialog } = useConfirm();
  const offered = checksActions(detail);
  const wanted = offered.rerun > 0 || offered.approve > 0;
  const writes = usePullRequestSupport(cwd, wanted, PULL_REQUESTS_WRITE_CAPABILITY);
  const [rerunning, setRerunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!wanted || writes !== "supported") return null;

  const refresh = () => {
    for (const part of ["detail", "snapshot"] as const)
      void queryClient
        .invalidateQueries({ queryKey: pullRequestKeys.part(cwd, part, detail.ref) })
        .catch(() => {});
  };

  const rerun = () => {
    if (rerunning) return;
    setRerunning(true);
    setError(null);
    void pullRequestRequest(cwd, "pullRequests.checksRerun", {
      ref: detail.ref,
      failed: true,
      confirm: PULL_REQUEST_CONFIRM.rerun,
    })
      .then((result) => {
        if (result.rerun.length === 0) {
          setError(result.notes.join("\n") || t("No failed checks to rerun."));
          return;
        }
        toast.show({
          tone: "success",
          message: t("Rerunning checks: {p0}", { p0: formatNumber(result.rerun.length) }),
        });
      })
      .catch((cause: unknown) => setError(pullRequestErrorMessage(cause, t)))
      .finally(() => {
        setRerunning(false);
        refresh();
      });
  };

  const approve = () => {
    setError(null);
    void confirm({
      title: t("Approve workflows?"),
      message: t(
        "The held workflow runs start on this repository's runners with the contributor's code.",
      ),
      confirmLabel: t("Approve workflows"),
      tone: "neutral",
      details: t("Reviewed head: {p0}", { p0: detail.headSha.slice(0, 7) }),
      onConfirm: async () => {
        try {
          const next = await pullRequestRequest(cwd, "pullRequests.action", {
            ref: detail.ref,
            action: "approve-workflows",
            expectedHeadSha: detail.headSha,
            confirm: PULL_REQUEST_CONFIRM.state,
          });
          queryClient.setQueryData(pullRequestKeys.part(cwd, "detail", detail.ref), next);
        } catch (cause) {
          refresh();
          throw new Error(pullRequestErrorMessage(cause, t));
        }
      },
    }).catch(() => {});
  };

  return (
    // px-2 and pb-3 match the checks list's own content inset and section spacing below.
    <div className="flex min-w-0 flex-col gap-1.5 px-2 pb-3" data-pr-checks-actions>
      <div className="flex flex-wrap gap-1.5">
        {offered.rerun > 0 ? (
          <Button
            size="sm"
            variant="secondary"
            type="button"
            loading={rerunning}
            startIcon={<RotateCcw className="icon-sm" strokeWidth={1.75} />}
            onClick={rerun}
            data-pr-checks-action="rerun"
          >
            {t("Rerun failed")}
          </Button>
        ) : null}
        {offered.approve > 0 ? (
          <Button
            size="sm"
            variant="secondary"
            type="button"
            aria-haspopup="dialog"
            startIcon={<ShieldCheck className="icon-sm" strokeWidth={1.75} />}
            onClick={approve}
            data-pr-checks-action="approve"
          >
            {t("Approve workflows")}
          </Button>
        ) : null}
      </div>
      {error ? (
        <InlineError details={error}>{t("Could not update the checks.")}</InlineError>
      ) : null}
      {dialog}
    </div>
  );
}
