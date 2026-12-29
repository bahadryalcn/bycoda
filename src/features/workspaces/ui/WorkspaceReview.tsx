import { EmptyState } from "../../../shared/ui/EmptyState";
import { Text } from "../../../shared/ui/Text";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useT } from "../../../shared/i18n";
import { Alert } from "../../../shared/ui/Alert";
import { openExternal } from "../../../platform/tauri/openExternal";
import { Button } from "../../../shared/ui/Button";
import { Modal, ModalActions } from "../../../shared/ui/Modal";
import { ErrorNotice } from "../../../shared/ui/ErrorNotice";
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
import {
  describeRemoteError,
  isTransientTransportError,
  presentRemoteError,
  type RemoteErrorView,
} from "../../connections/public/remoteFailure";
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
const PRE_OPERATION_PUBLISH_REJECTION =
  /^(?:(?:Workspace changed|Delivery state changed|Source state changed|Source branch changed|Publication destination changed|Delivery approval expired(?: or changed)?); review again|Workspace revision changed\.|Workspace is still in use or activity is unknown\.)$/;
function isUnrecordedPublicationRejection(error: unknown): boolean {
  const detail = describeRemoteError(error)
    .details.replace(/^(?:Error:\s*)?(?:Host rejected request:\s*)?(?:RPC_WS_REMOTE:\s*)?/i, "")
    .trim();
  return PRE_OPERATION_PUBLISH_REJECTION.test(detail);
}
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
  const [error, setError] = useState<{ title: string; error: RemoteErrorView } | null>(null);
  const [refreshError, setRefreshError] = useState<RemoteErrorView | null>(null);
  const [message, setMessage] = useState<{ text: string; tone: "success" | "warning" } | null>(
    null,
  );
  const [capabilityState, setCapabilityState] = useState<
    { status: "loading" } | { status: "ready"; values: string[] } | { status: "failed" }
  >({ status: "loading" });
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
  const [reconcileFailed, setReconcileFailed] = useState(false);
  const lock = useRef(false);
  const [publicationAttempt, setPublicationAttempt] = useState<PublicationAttempt | null>(() =>
    savedPublication<PublicationAttempt>(workspace, "attempt"),
  );
  const publicationAttemptRef = useRef<PublicationAttempt | null>(publicationAttempt);
  function updatePublicationAttempt(next: PublicationAttempt | null) {
    publicationAttemptRef.current = next;
    setPublicationAttempt(next);
    savePublication(workspace, "attempt", next);
  }
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- syncs publication draft edits to localStorage so closing the review preserves them
  useEffect(() => {
    savePublication(workspace, "draft", publication);
  }, [workspace.id, workspace.environmentId, publication]);
  const [now, setNow] = useState(() => monotonicNow());
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- syncs local expiry timer and window focus/visibility listeners with the active Host plan deadline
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
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- reads Host publication capabilities for the active workspace context on mount/context change
  useEffect(() => {
    let live = true;
    setCapabilityState({ status: "loading" });
    void getWorkspaceCapabilities(context)
      .then((values) => {
        if (live) setCapabilityState({ status: "ready", values });
      })
      .catch((reason) => {
        if (!live) return;
        setCapabilityState({ status: "failed" });
        const message = presentRemoteError(reason);
        if (message)
          setError({
            title: t("Couldn’t check workspace capabilities"),
            error: describeRemoteError(reason),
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
          error: describeRemoteError(reason),
        });
      }
    } finally {
      lock.current = false;
      setPending(null);
    }
  }
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- requests initial Host merge review on mount unless a stored publication attempt needs reconciliation
  useEffect(() => {
    if (!publicationAttemptRef.current) void review("merge");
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
      setReconcileFailed(false);
      updatePublicationAttempt({ plan, key: attempt.key });
    }
    try {
      await apply(attempt);
    } catch (reason) {
      if (plan.action === "publish" && isUnrecordedPublicationRejection(reason)) {
        // The Host rejected before saving an operation for this key, so clearing it
        // cannot trigger a duplicate push or PR.
        updatePublicationAttempt(null);
        setReconcileFailed(false);
        setReceipt(null);
        clearPlan();
      }
      // Otherwise keep the original token and operation key for publication reconciliation.
      // A lost response must never generate a second push or PR intent.
      setError({
        title:
          plan.action === "merge"
            ? t("Couldn’t merge workspace changes")
            : t("Couldn’t confirm pull request creation"),
        error: describeRemoteError(reason),
      });
      if (plan.action === "merge") clearPlan();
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
        updatePublicationAttempt(null);
        setReconcileFailed(false);
        clearPlan();
        setMessage({ tone: "success", text: t("Pull request created.") });
      } else if (result.status === "abandoned") {
        updatePublicationAttempt(null);
        setReconcileFailed(false);
        setReceipt(null);
        clearPlan();
        setMessage(null);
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
      setRefreshError(describeRemoteError(reason));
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
  async function reconcilePublication() {
    const current = publicationAttemptRef.current;
    if (!current || lock.current) return;
    lock.current = true;
    setPending("publish");
    setError(null);
    try {
      await apply(current);
    } catch (reason) {
      if (isUnrecordedPublicationRejection(reason)) {
        updatePublicationAttempt(null);
        setReconcileFailed(false);
        setReceipt(null);
        clearPlan();
      } else if (!isTransientTransportError(reason)) {
        setReconcileFailed(true);
      }
      setError({
        title: t("Couldn’t check publication status"),
        error: describeRemoteError(reason),
      });
    } finally {
      lock.current = false;
      setPending(null);
    }
  }
  async function abandonPublication() {
    const current = publicationAttemptRef.current;
    if (!current || lock.current) return;
    lock.current = true;
    setPending("abandon");
    setError(null);
    try {
      const result = await workspaceRequest(
        "workspaces.delivery.publish.abandon",
        {
          workspaceId: workspace.id,
          expectedRevision: current.plan.expectedRevision,
          idempotencyKey: current.key,
          planToken: current.plan.token,
        },
        context,
      );
      if (result.status === "complete") {
        setReceipt(result);
        updatePublicationAttempt(null);
        setReconcileFailed(false);
        clearPlan();
        setMessage({ tone: "success", text: t("Pull request created.") });
      } else {
        updatePublicationAttempt(null);
        setReconcileFailed(false);
        setReceipt(null);
        clearPlan();
        setMessage(null);
      }
      await refreshWorkspace();
    } catch (reason) {
      setError({
        title: t("Couldn’t reset publication"),
        error: describeRemoteError(reason),
      });
    } finally {
      lock.current = false;
      setPending(null);
    }
  }
  const expired = !!plan && plan.expiresAt <= now;
  const attempted = !!publicationAttempt;
  const canAbandonAttempt = attempted && (receipt?.status === "blocked" || reconcileFailed);
  const executionCwd =
    context.cwd && parseRemotePath(context.cwd)
      ? remotePath(workspace.environmentId, workspace.path)
      : workspace.path;
  const canPublishPr =
    capabilityState.status === "ready" &&
    capabilityState.values.includes("workspaces.pr-publication.v1");
  const createPrDisabledReason =
    capabilityState.status === "loading"
      ? t("Checking workspace capabilities…")
      : capabilityState.status === "failed"
        ? t("Couldn’t check workspace capabilities")
        : !canPublishPr
          ? t("Update bycoda Host to review and deliver workspace changes.")
          : pending
            ? t("Wait for the current operation to finish")
            : undefined;
  return (
    <Modal
      title={mode === "publish" ? t("Create PR") : t("Review changes")}
      size="lg"
      closeDisabled={!!pending}
      onClose={() => {
        if (!lock.current) onClose();
      }}
      footer={
        <ModalActions>
          <Button
            variant="secondary"
            disabled={!!pending}
            disabledReason={pending ? t("Wait for the current operation to finish") : undefined}
            onClick={() => {
              if (!lock.current) onClose();
            }}
          >
            {t("Close")}
          </Button>
          {attempted ? (
            <>
              {canAbandonAttempt && (
                <Button
                  variant="secondary"
                  loading={pending === "abandon"}
                  disabled={!!pending && pending !== "abandon"}
                  disabledReason={
                    pending ? t("Wait for the current operation to finish") : undefined
                  }
                  onClick={() => void abandonPublication()}
                >
                  {t("Start over")}
                </Button>
              )}
              <Button
                loading={pending === "publish"}
                disabled={!!pending && pending !== "publish"}
                disabledReason={pending ? t("Wait for the current operation to finish") : undefined}
                onClick={() => void reconcilePublication()}
              >
                {t("Check publication status")}
              </Button>
            </>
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
              disabled={!!pending || !canPublishPr}
              disabledReason={createPrDisabledReason}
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
        {error &&
          (() => {
            const { message: sentence, details } = error.error;
            return (
              <ErrorNotice
                variant="inline"
                title={error.title}
                message={!details || details !== sentence ? sentence : undefined}
                detail={details || sentence}
              />
            );
          })()}
        {message && (
          <InlineMessage tone={message.tone} live="polite">
            {message.text}
          </InlineMessage>
        )}
        {refreshError &&
          (() => {
            const { message: sentence, details } = refreshError;
            return (
              <ErrorNotice
                variant="inline"
                title={t("Couldn’t refresh workspace status")}
                message={!details || details !== sentence ? sentence : undefined}
                detail={details || sentence}
                action={{
                  label: t("Refresh workspace status"),
                  disabled: !!pending,
                  onClick: () => void retryWorkspaceRefresh(),
                }}
              />
            );
          })()}
        {receipt && (
          <DescriptionList>
            <DescriptionItem term={t("Branch push")}>
              {receipt.push
                ? `${receipt.push.remote}, ${shortSha(receipt.push.sourceHead)}`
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
                          error: describeRemoteError(reason),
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
                  {t("Commit diff")} {shortSha(diffCommit)}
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
                  <InlineError>{plan.artifacts.blockers.join(", ")}</InlineError>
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
