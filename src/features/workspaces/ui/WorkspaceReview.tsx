import { EmptyState } from "../../../shared/ui/EmptyState";
import { Text } from "../../../shared/ui/Text";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useT } from "../../../shared/i18n";
import { Alert } from "../../../shared/ui/Alert";
import { openExternal } from "../../../platform/tauri/openExternal";
import { Button } from "../../../shared/ui/Button";
import { Modal, ModalActions } from "../../../shared/ui/Modal";
import { InlineError, InlineMessage } from "../../../shared/ui/InlineError";
import { LoadingText } from "../../../shared/ui/LoadingText";
import { TextField } from "../../../shared/ui/TextField";
import { TextareaField } from "../../../shared/ui/TextareaField";
import type { TaskDeliveryArtifactsPreview } from "../../tasks/model/hostTasks";
import { parseRemotePath, remotePath } from "../../connections/model/remoteProjects";
import type {
  BranchDeliveryPlan,
  BranchPublicationReceipt,
  ManagedWorkspace,
} from "../model/contracts";
import {
  getWorkspaceCapabilities,
  workspaceOperationKey,
  workspaceRequest,
  type WorkspaceContext,
} from "../model/workspaceClient";
import { DescriptionItem, DescriptionList } from "../../../shared/ui/DescriptionList";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { Heading } from "../../../shared/ui/Heading";
import { describeRemoteError, presentRemoteError } from "../../connections/public/remoteFailure";
import { hostLifetimeDeadline, remainingUntil } from "../../../shared/lib/time/hostLifetime";
import { monotonicNow } from "../../../shared/lib/time/timestamps";
import { shortSha } from "../../../shared/lib/shortSha";

const CommitDiff = lazy(() =>
  import("../../source-control/ui/CommitDiff").then((module) => ({
    default: module.CommitDiff,
  })),
);
const branchName = (ref: string) => ref.replace(/^refs\/heads\//, "");
type PublicationDraft = Extract<BranchDeliveryPlan, { action: "publish" }>["publication"];
type PublicationAttempt = {
  plan: Extract<BranchDeliveryPlan, { action: "publish" }>;
  key: string;
};
const publicationStorageKey = (workspace: ManagedWorkspace, kind: string) =>
  `bycoda.workspace-publication.${kind}.${workspace.environmentId}.${workspace.id}`;
function savedPublication<T>(workspace: ManagedWorkspace, kind: string): T | null {
  try {
    const raw = localStorage.getItem(publicationStorageKey(workspace, kind));
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}
function savePublication(workspace: ManagedWorkspace, kind: string, value: unknown) {
  try {
    if (value === null) localStorage.removeItem(publicationStorageKey(workspace, kind));
    else localStorage.setItem(publicationStorageKey(workspace, kind), JSON.stringify(value));
  } catch {
    /* An unavailable preference store must not discard the in-memory intent. */
  }
}

export function WorkspaceReview({
  workspace,
  context,
  onClose,
  onWorkspaceChange,
}: {
  workspace: ManagedWorkspace;
  context: WorkspaceContext;
  onClose: () => void;
  onWorkspaceChange?: (workspace: ManagedWorkspace) => void;
}) {
  const t = useT();
  const [plan, setPlan] = useState<
    (BranchDeliveryPlan & { artifacts?: TaskDeliveryArtifactsPreview }) | null
  >(null);
  const [mode, setMode] = useState<"merge" | "publish">(() =>
    savedPublication(workspace, "attempt") ? "publish" : "merge",
  );
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<{ title: string; detail: string } | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; tone: "success" | "warning" } | null>(
    null,
  );
  const [capabilities, setCapabilities] = useState<string[]>([]);
  const [publication, setPublication] = useState<PublicationDraft>(
    () =>
      savedPublication<PublicationDraft>(workspace, "draft") ?? {
        repository: "",
        remote: "origin",
        baseBranchRef: workspace.targetBranchRef,
        headBranchRef: workspace.branchRef,
        title: "",
        body: "",
      },
  );
  const [receipt, setReceipt] = useState<BranchPublicationReceipt | null>(null);
  const [diffCommit, setDiffCommit] = useState<string | null>(null);
  const lock = useRef(false);
  const publicationAttempt = useRef<PublicationAttempt | null>(
    savedPublication<PublicationAttempt>(workspace, "attempt"),
  );
  // Persist the draft so closing the review does not discard publication edits.
  useEffect(() => {
    savePublication(workspace, "draft", publication);
  }, [workspace.id, workspace.environmentId, publication]);
  const [now, setNow] = useState(() => monotonicNow());
  // Recheck the Host plan lifetime after the window regains focus or visibility.
  useEffect(() => {
    if (!plan) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      clearTimeout(timer);
      const remaining = remainingUntil(plan.expiresAt);
      setNow(monotonicNow());
      if (remaining > 0) timer = setTimeout(check, Math.min(remaining, 2_147_483_647));
    };
    check();
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [plan]);
  // Read publication capabilities for the active workspace's Host.
  useEffect(() => {
    let live = true;
    void getWorkspaceCapabilities(context)
      .then((value) => {
        if (live) setCapabilities(value);
      })
      .catch((reason) => {
        const message = presentRemoteError(reason);
        if (live && message)
          setError({
            title: t("Couldn’t check workspace capabilities"),
            detail: describeRemoteError(reason).details,
          });
      });
    return () => {
      live = false;
    };
  }, [context.cwd, context.environmentId]);

  const publicationReady = !!publication.repository.trim() && !!publication.title.trim();
  function clearPlan() {
    setPlan(null);
    setDiffCommit(null);
  }

  async function review(action: "merge" | "publish") {
    if (lock.current || (action === "publish" && !publicationReady)) return;
    lock.current = true;
    setPending("review");
    setError(null);
    setMessage(null);
    clearPlan();
    try {
      const fresh = await workspaceRequest(
        "workspaces.get",
        { workspaceId: workspace.id },
        context,
      );
      if (!fresh) throw new Error(t("This workspace is no longer available."));
      const sentAt = monotonicNow();
      const result = await workspaceRequest(
        "workspaces.delivery.review",
        {
          workspaceId: fresh.id,
          expectedRevision: fresh.revision,
          action,
          ...(action === "publish" ? { publication } : {}),
        } as Parameters<typeof workspaceRequest<"workspaces.delivery.review">>[1],
        context,
      );
      // `expiresAt` becomes a local monotonic deadline from the Host's lifetime; the Host's wall
      // clock reading is not used here. The apply call sends only the token.
      setPlan({ ...result, expiresAt: hostLifetimeDeadline(result.expiresInMs, sentAt) });
      setNow(monotonicNow());
    } catch (reason) {
      const message = presentRemoteError(reason);
      if (message) {
        setError({
          title:
            action === "publish"
              ? t("Couldn’t review publication")
              : t("Couldn’t review workspace changes"),
          detail: describeRemoteError(reason).details,
        });
      }
    } finally {
      lock.current = false;
      setPending(null);
    }
  }
  // Prepare the initial merge review unless there is a publication to reconcile.
  useEffect(() => {
    if (!publicationAttempt.current) void review("merge");
  }, [workspace.id]);

  async function deliver() {
    if (
      !plan ||
      lock.current ||
      plan.expiresAt <= monotonicNow() ||
      plan.blockers.length ||
      plan.artifacts?.blockers.length ||
      plan.overlappingPaths.length
    )
      return;
    lock.current = true;
    setPending(plan.action);
    setError(null);
    const attempt = { plan, key: workspaceOperationKey() };
    if (plan.action === "publish") {
      publicationAttempt.current = { plan, key: attempt.key };
      savePublication(workspace, "attempt", publicationAttempt.current);
    }
    try {
      await apply(attempt);
    } catch (reason) {
      // Keep the original token and operation key for publication reconciliation.
      // A lost response must never generate a second push or PR intent.
      setError({
        title:
          plan.action === "merge"
            ? t("Couldn’t merge workspace changes")
            : t("Couldn’t confirm pull request creation"),
        detail: describeRemoteError(reason).details,
      });
      if (plan.action === "merge") clearPlan();
      else forgetRefusedAttempt(reason);
    } finally {
      lock.current = false;
      setPending(null);
    }
  }
  async function apply(attempt: { plan: BranchDeliveryPlan; key: string }) {
    const params = {
      workspaceId: workspace.id,
      expectedRevision: attempt.plan.expectedRevision,
      idempotencyKey: attempt.key,
      planToken: attempt.plan.token,
    };
    if (attempt.plan.action === "merge") {
      await workspaceRequest("workspaces.delivery.merge", params, context);
      setMessage({
        tone: "success",
        text: t("Merged into {p0}.", {
          p0: branchName(attempt.plan.targetBranchRef),
        }),
      });
      clearPlan();
    } else {
      const result = await workspaceRequest("workspaces.delivery.publish", params, context);
      setReceipt(result);
      if (result.status === "complete") {
        publicationAttempt.current = null;
        savePublication(workspace, "attempt", null);
        clearPlan();
        setMessage({ tone: "success", text: t("Pull request created.") });
      } else {
        setMessage({
          tone: "warning",
          text: t(
            "Publication is incomplete. Check the recorded push and pull request before continuing.",
          ),
        });
      }
    }
    await refreshWorkspace();
  }
  async function refreshWorkspace() {
    setRefreshError(null);
    try {
      const fresh = await workspaceRequest(
        "workspaces.get",
        { workspaceId: workspace.id },
        context,
      );
      if (fresh) onWorkspaceChange?.(fresh);
    } catch (reason) {
      const { details, message } = describeRemoteError(reason);
      setRefreshError(details || message);
    }
  }
  async function retryWorkspaceRefresh() {
    if (lock.current) return;
    lock.current = true;
    setPending("refresh");
    try {
      await refreshWorkspace();
    } finally {
      lock.current = false;
      setPending(null);
    }
  }
  /**
   * The Host answers "review again" only when it refused this plan before recording an operation
   * (stale or expired approval, changed source or target); a recorded operation that can no
   * longer resume says it stays held instead. Retrying the same token can never succeed, so the
   * attempt is dropped and review, the fields and Back to review return; a lost response or a
   * recorded, blocked publication keeps the attempt for reconciliation.
   */
  function forgetRefusedAttempt(reason: unknown) {
    if (!/review again/i.test(describeRemoteError(reason).details)) return;
    publicationAttempt.current = null;
    savePublication(workspace, "attempt", null);
    setReceipt(null);
    clearPlan();
  }
  async function reconcilePublication() {
    if (!publicationAttempt.current || lock.current) return;
    lock.current = true;
    setPending("publish");
    setError(null);
    try {
      await apply(publicationAttempt.current);
    } catch (reason) {
      setError({
        title: t("Couldn’t check publication status"),
        detail: describeRemoteError(reason).details,
      });
      forgetRefusedAttempt(reason);
    } finally {
      lock.current = false;
      setPending(null);
    }
  }
  const expired = !!plan && plan.expiresAt <= now;
  const attempted = !!publicationAttempt.current;
  const executionCwd =
    context.cwd && parseRemotePath(context.cwd)
      ? remotePath(workspace.environmentId, workspace.path)
      : workspace.path;
  return (
    <Modal
      title={mode === "publish" ? t("Create PR") : t("Review changes")}
      size="lg"
      onClose={() => {
        if (!lock.current) onClose();
      }}
      footer={
        <ModalActions>
          <Button variant="secondary" disabled={!!pending} onClick={onClose}>
            {t("Close")}
          </Button>
          {attempted ? (
            <Button loading={pending === "publish"} onClick={() => void reconcilePublication()}>
              {t("Check publication status")}
            </Button>
          ) : (
            <>
              <Button
                variant="secondary"
                loading={pending === "review"}
                loadingLabel={t("Preparing review…")}
                disabled={
                  (!!pending && pending !== "review") || (mode === "publish" && !publicationReady)
                }
                disabledReason={
                  mode === "publish" && !publicationReady
                    ? t("Enter a repository and title.")
                    : undefined
                }
                onClick={() => void review(mode)}
              >
                {plan
                  ? t("Refresh review")
                  : mode === "publish"
                    ? t("Review publication")
                    : t("Retry review")}
              </Button>
              {plan && (
                <Button
                  loading={pending === mode}
                  disabled={
                    !!pending ||
                    expired ||
                    !!plan.blockers.length ||
                    !!plan.artifacts?.blockers.length ||
                    !!plan.overlappingPaths.length
                  }
                  disabledReason={
                    pending
                      ? t("Wait for the current operation to finish")
                      : expired
                        ? t("This review expired or is unavailable. Request a new review.")
                        : t("Resolve the listed blockers first.")
                  }
                  onClick={() => void deliver()}
                >
                  {mode === "publish"
                    ? t("Push branch and create PR")
                    : t("Merge into {p0}", {
                        p0: branchName(plan.targetBranchRef),
                      })}
                </Button>
              )}
            </>
          )}
        </ModalActions>
      }
    >
      <Text as="div" size="body" tone="inherit" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Text as="p" size="inherit" tone="secondary" className="min-w-0 break-all">
            {branchName(workspace.branchRef)} → {branchName(workspace.targetBranchRef)}
          </Text>
          {mode === "merge" && (
            <Button
              variant="secondary"
              disabled={!!pending || !capabilities.includes("workspaces.pr-publication.v1")}
              disabledReason={
                capabilities.includes("workspaces.pr-publication.v1")
                  ? undefined
                  : t("Update bycoda Host to review and deliver workspace changes.")
              }
              onClick={() => {
                setMode("publish");
                clearPlan();
                setError(null);
              }}
            >
              {t("Create PR")}
            </Button>
          )}
          {mode === "publish" && !attempted && (
            <Button
              variant="ghost"
              disabled={!!pending}
              onClick={() => {
                setMode("merge");
                void review("merge");
              }}
            >
              {t("Back to review")}
            </Button>
          )}
        </div>
        {mode === "publish" && (
          <>
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,16rem),1fr))] gap-3">
              {(
                [
                  ["repository", t("Repository")],
                  ["remote", t("Remote")],
                  ["baseBranchRef", t("Base branch")],
                  ["headBranchRef", t("Head branch")],
                  ["title", t("Title")],
                ] as const
              ).map(([key, label]) => (
                <TextField
                  key={key}
                  label={label}
                  value={publication[key]}
                  disabled={!!pending || attempted}
                  onChange={(event) => {
                    setPublication((value) => ({
                      ...value,
                      [key]: event.target.value,
                    }));
                    clearPlan();
                  }}
                />
              ))}
            </div>
            <TextareaField
              label={t("Description")}
              rows={4}
              value={publication.body}
              disabled={!!pending || attempted}
              onChange={(event) => {
                setPublication((value) => ({
                  ...value,
                  body: event.target.value,
                }));
                clearPlan();
              }}
            />
          </>
        )}
        {error && <InlineError details={error.detail}>{error.title}</InlineError>}
        {message && (
          <InlineMessage tone={message.tone} live="polite">
            {message.text}
          </InlineMessage>
        )}
        {refreshError && (
          <InlineError
            details={refreshError}
            action={{
              label: t("Refresh workspace status"),
              disabled: !!pending,
              onClick: () => void retryWorkspaceRefresh(),
            }}
          >
            {t("Couldn’t refresh workspace status")}
          </InlineError>
        )}
        {receipt && (
          <DescriptionList>
            <DescriptionItem term={t("Branch push")}>
              {receipt.push
                ? `${receipt.push.remote} · ${shortSha(receipt.push.sourceHead)}`
                : t("Not confirmed")}
            </DescriptionItem>
            <DescriptionItem term={t("Pull request")}>
              {receipt.pullRequest ? (
                <Button
                  variant="link"
                  onClick={() => {
                    if (receipt.pullRequest) {
                      setError(null);
                      void openExternal(receipt.pullRequest.url).catch((reason) =>
                        setError({
                          title: t("Couldn’t open the pull request"),
                          detail: describeRemoteError(reason).details,
                        }),
                      );
                    }
                  }}
                >
                  #{receipt.pullRequest.number}
                </Button>
              ) : (
                t("Not confirmed")
              )}
            </DescriptionItem>
          </DescriptionList>
        )}
        {plan && (
          <>
            <Disclosure summary={t("Details")}>
              <DescriptionList>
                <DescriptionItem term={t("Source SHA")} monospace>
                  {plan.sourceHead}
                </DescriptionItem>
                <DescriptionItem term={t("Target SHA")} monospace>
                  {plan.targetHead}
                </DescriptionItem>
                <DescriptionItem term={t("Workspace revision")}>
                  {plan.expectedRevision}
                </DescriptionItem>
                <DescriptionItem term={t("Target status fingerprint")} monospace>
                  {plan.targetStatusFingerprint}
                </DescriptionItem>
              </DescriptionList>
            </Disclosure>
            {expired && (
              <InlineMessage tone="warning" live="assertive">
                {t("This review expired. Refresh review before approving.")}
              </InlineMessage>
            )}
            {!!plan.blockers.length && (
              <Alert tone="danger" title={t("Delivery blocked")}>
                <ul className="list-inside list-disc">
                  {plan.blockers.map((blocker) => (
                    <li key={blocker} className="break-words">
                      {blocker}
                    </li>
                  ))}
                </ul>
              </Alert>
            )}
            {!!plan.overlappingPaths.length && (
              <Alert tone="danger" title={t("Overlapping target changes")}>
                <ul>
                  {plan.overlappingPaths.map((path) => (
                    <li key={path} className="break-all">
                      {path}
                    </li>
                  ))}
                </ul>
              </Alert>
            )}
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,18rem),1fr))] gap-4">
              <section>
                <Heading size="item" level={3}>
                  {t("Commits")} ({plan.commits.length})
                </Heading>
                <ul>
                  {plan.commits.map((sha) => (
                    <li key={sha}>
                      <Button
                        variant="ghost"
                        className="max-w-full"
                        tooltip={sha}
                        onClick={() => setDiffCommit((value) => (value === sha ? null : sha))}
                      >
                        {shortSha(sha)}
                      </Button>
                    </li>
                  ))}
                </ul>
              </section>
              <section>
                <Heading size="item" level={3}>
                  {t("Changed files")} ({plan.changedPaths.length})
                </Heading>
                <ul>
                  {plan.changedPaths.map((path) => (
                    <Text as="li" size="inherit" tone="secondary" key={path} className="break-all">
                      {path}
                    </Text>
                  ))}
                </ul>
              </section>
            </div>
            {diffCommit && plan.commits.includes(diffCommit) && (
              <section className="min-w-0 overflow-hidden">
                <Heading size="item" level={3}>
                  {t("Commit diff")} · {shortSha(diffCommit)}
                </Heading>
                <Suspense fallback={<LoadingText>{t("Loading diff…")}</LoadingText>}>
                  <CommitDiff cwd={executionCwd} sha={diffCommit} />
                </Suspense>
              </section>
            )}
            {plan.artifacts && (
              <section>
                <Heading size="item" level={3}>
                  {t("Additional delivery files")}
                </Heading>
                <DescriptionList size="sm">
                  {plan.artifacts.paths.map((path) => (
                    <DescriptionItem key={path} term={path} monospace>
                      {plan.artifacts?.hashes[path]}
                    </DescriptionItem>
                  ))}
                </DescriptionList>
                {!!plan.artifacts.blockers.length && (
                  <InlineError>{plan.artifacts.blockers.join(" · ")}</InlineError>
                )}
              </section>
            )}
            <section>
              <Heading size="item" level={3}>
                {t("Checks")}
              </Heading>
              {plan.checks.length ? (
                <ul>
                  {plan.checks.map((check) => (
                    <li key={check.name} className="break-words">
                      {check.name}:{" "}
                      {
                        { passed: t("Passed"), failed: t("Failed"), unknown: t("Unknown") }[
                          check.status
                        ]
                      }
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyState
                  size="inline"
                  kind="filtered"
                  description={t("No check results recorded.")}
                />
              )}
            </section>
            <section>
              <Heading size="item" level={3}>
                {t("Visual evidence")}
              </Heading>
              {plan.visualEvidence.length ? (
                <ul>
                  {plan.visualEvidence.map((evidence) => (
                    <Text
                      as="li"
                      size="inherit"
                      tone="secondary"
                      key={evidence}
                      className="break-all"
                    >
                      {evidence}
                    </Text>
                  ))}
                </ul>
              ) : (
                <EmptyState
                  size="inline"
                  kind="empty"
                  description={t("No visual evidence recorded.")}
                />
              )}
            </section>
          </>
        )}
      </Text>
    </Modal>
  );
}
