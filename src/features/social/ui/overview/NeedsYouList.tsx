import { useState } from "react";
import { t } from "../../../../shared/i18n";
import { Badge } from "../../../../shared/ui/Badge";
import { Button } from "../../../../shared/ui/Button";
import { Divider } from "../../../../shared/ui/Divider";
import { ErrorDetails } from "../../../../shared/ui/ErrorDetails";
import { Heading } from "../../../../shared/ui/Heading";
import { InlineError } from "../../../../shared/ui/InlineError";
import { Modal } from "../../../../shared/ui/Modal";
import { YouTubeApproval } from "../accounts/youtube/YouTubeApproval";
import { InstagramModerationReviews } from "../inbox/InstagramModerationReviews";
import { Sheet } from "../../../../shared/ui/Sheet";
import { Surface } from "../../../../shared/ui/Surface";
import { Text } from "../../../../shared/ui/Text";
import type { AccountRequestMode, SocialAccountRequest } from "../../model/accountRequests";
import { SOCIAL_PLATFORM_NAMES, type SocialJob } from "../../model/social";
import {
  canApproveReplyDraft,
  dismissReplyDraft,
  type NeedsYouItem,
} from "../../model/socialAttention";
import type { SocialBrowserWorkflow } from "../../model/socialBrowser";
import { accountHealth } from "../accounts/accountsModel";
import { cancelJob, cancelJobLabel, threadForDraft } from "../accounts/activityHistoryModel";
import { ActivityHistoryActions } from "../accounts/ActivityHistoryActions";
import { useReplyReview } from "../inbox/ReplyReview";
import { SignupAccountDialog } from "../accounts/SignupAccountDialog";
import { registrationProfile } from "../accounts/signupModel";
import { useAccountWrite } from "../accounts/useAccountWrite";
import { LiveBrowserPanel } from "../browser/LiveBrowserPanel";
import { needsHumanReasonLabel } from "../browser/NeedsHumanList";
import { NeedsHumanScreenshot } from "../browser/NeedsHumanScreenshot";
import { PlatformMark } from "../common/PlatformIcon";
import type { SocialScreenProps } from "../shell/screens";
import { accountAttentionActionLabel } from "./overviewModel";
import type { OverviewSourceError } from "./useOverviewData";

export type NeedsYouListProps = {
  projectId?: string;
  client: SocialScreenProps["client"];
  items: readonly NeedsYouItem[];
  more?: boolean;
  loadMore?: () => void;
  sourceErrors: readonly OverviewSourceError[];
  disabled: boolean;
  onRefresh: () => void;
  onNavigate: SocialScreenProps["onNavigate"];
};

function jobKindHeading(kind: SocialJob["kind"]): string {
  switch (kind) {
    case "publish":
      return t("Post");
    case "reply":
      return t("Reply");
    case "message":
      return t("Direct message");
    case "comment":
      return t("Comment");
  }
}

function draftKindHeading(kind: "reply" | "message" | "comment"): string {
  switch (kind) {
    case "reply":
      return t("AI reply draft");
    case "message":
      return t("AI message draft");
    case "comment":
      return t("AI comment draft");
  }
}

function suggestedMeta(request: SocialAccountRequest): string | undefined {
  const parts = [
    request.projectName,
    request.suggestedName,
    request.suggestedUsername ? `@${request.suggestedUsername}` : undefined,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : undefined;
}

/**
 * Everything waiting for the person, in urgency order. Every item in the list renders one
 * concrete row with its own action so the header count always matches the visible rows.
 */
export function NeedsYouList({
  projectId,
  client,
  items: incoming,
  more,
  loadMore,
  sourceErrors,
  disabled,
  onRefresh,
  onNavigate,
}: NeedsYouListProps) {
  const [liveBrowser, setLiveBrowser] = useState<{
    accountId: string;
    accountName?: string;
    platform: string;
  }>();
  const [shownScreenshot, setShownScreenshot] = useState<string>();
  const [signup, setSignup] = useState<{
    request: SocialAccountRequest;
    accountId: string;
    workflow?: SocialBrowserWorkflow;
  }>();
  const [signinFailed, setSigninFailed] = useState<string>();
  const [selected, setSelected] = useState<Extract<NeedsYouItem, { kind: "platform_request" }>>();
  const operation = selected?.request.operation;
  const moderation = selected?.request.moderation;
  const [checkTime] = useState(Date.now);
  const offlineReason = disabled ? t("Host is offline.") : undefined;
  const review = useReplyReview(client, offlineReason, onRefresh, {
    surface: "overview",
    projectId,
    onNavigate,
  });
  const items = incoming.filter(
    (item) =>
      item.kind !== "reply_draft" ||
      !review.pending.some((r) => r.preview?.draft?.id === item.draft.id),
  );
  const count = items.length + review.pending.length;
  const [threadProblem, setThreadProblem] = useState<string>();
  const [cancelProblem, setCancelProblem] = useState("");
  const { failureTitle, details, is, write } = useAccountWrite(
    t("The action could not be completed. Try again."),
  );

  if (
    !more &&
    count === 0 &&
    sourceErrors.length === 0 &&
    !review.dialog &&
    !selected &&
    !cancelProblem &&
    !signinFailed &&
    !failureTitle
  ) {
    return null;
  }

  const runAction = (key: string, work: () => Promise<unknown>) =>
    void write(key, async () => {
      await work();
      onRefresh();
    }).catch(() => undefined);

  const approveAccountRequest = (request: SocialAccountRequest, mode: AccountRequestMode) =>
    void write(`req:${mode}:${request.id}`, async () => {
      const result = await client.accountRequests.approve({ id: request.id, mode });
      onRefresh();
      if (
        request.platform === "linkedin" &&
        mode === "signin" &&
        (request.requestedAccountId || request.accountType === "organization")
      ) {
        onNavigate("accounts", { accountId: result.accountId, accountSection: "connection" });
        return;
      }
      if (mode === "create") {
        const workflow = await client
          .browserWorkflowBegin(
            result.accountId,
            "signup",
            undefined,
            registrationProfile(result.request.accountType, {}),
          )
          .catch(() => undefined);
        setSignup({ request: result.request, accountId: result.accountId, workflow });
        return;
      }
      const opened = await client.browserBegin(result.accountId).then(
        () => true,
        () => false,
      );
      if (!opened) {
        setSigninFailed(result.accountId);
        return;
      }
      onNavigate("accounts", { accountId: result.accountId, accountSection: "connection" });
    }).catch(() => undefined);

  return (
    <>
      {review.dialog}
      {selected && !disabled && operation ? (
        <YouTubeApproval
          key={operation.id}
          operation={operation}
          client={client}
          accountName={selected.accountName}
          busy={is("youtube-review")}
          onCancel={() => setSelected(undefined)}
          onApprove={() =>
            runAction("youtube-review", async () => {
              const result = await client.request<{ status: string }>("youtube.operation.approve", {
                accountId: operation.accountId,
                id: operation.id,
                confirm: true,
              });
              if (result?.status !== "done")
                throw Error(t("Check the result in YouTube before trying again."));
              setSelected(undefined);
            })
          }
          error={failureTitle ? <InlineError details={details}>{failureTitle}</InlineError> : null}
        />
      ) : selected && !disabled && moderation ? (
        <Modal title={selected.accountName} onClose={() => setSelected(undefined)}>
          <InstagramModerationReviews
            client={client}
            threadId={moderation.threadId}
            selected={moderation}
            onDone={() => {
              setSelected(undefined);
              onRefresh();
            }}
          />
          {failureTitle ? <InlineError details={details}>{failureTitle}</InlineError> : null}
        </Modal>
      ) : null}
      {cancelProblem ? <InlineError>{cancelProblem}</InlineError> : null}
      <Surface as="section" variant="card" frame="card" radius="card" aria-label={t("Needs you")}>
        <div className="overview-section">
          <header className="overview-section-header">
            <div className="overview-section-title">
              <Heading size="section">{t("Needs you")}</Heading>
              {!more && !sourceErrors.length && count > 0 ? (
                <Badge
                  tone="warning"
                  size="sm"
                  aria-label={t("{p0} waiting for you", { p0: count })}
                >
                  {count}
                </Badge>
              ) : null}
            </div>
            {more ? (
              <Button variant="link" size="sm" onClick={loadMore}>
                {t("Partial results · Load more")}
              </Button>
            ) : null}
          </header>

          {failureTitle ? <InlineError details={details}>{failureTitle}</InlineError> : null}
          {signinFailed ? (
            <InlineError
              retry={{
                onRetry: () => {
                  setSigninFailed(undefined);
                  onNavigate("accounts", { accountId: signinFailed, accountSection: "connection" });
                },
                label: t("Open account"),
              }}
            >
              {t("The sign-in window could not be opened.")}
            </InlineError>
          ) : null}
          {sourceErrors.map((source) => (
            <InlineError
              key={source.id}
              details={source.details}
              retry={{ onRetry: onRefresh, label: t("Try again"), disabled }}
            >
              {source.message}
            </InlineError>
          ))}

          {count > 0 ? (
            <ul className="overview-needs-list">
              {review.recovery}
              {items.map((item, index) => (
                <li key={item.id} className="min-w-0">
                  {index > 0 ? <Divider className="mb-3" /> : null}
                  <div className="overview-needs-row">
                    {item.kind === "browser_check" ? (
                      <>
                        <div className="overview-needs-lead">
                          <PlatformMark platform={item.platform} size="md" />
                          <div className="overview-row-text">
                            <Text size="secondary" tone="primary" weight="medium">
                              {needsHumanReasonLabel(item.item.reason)}
                            </Text>
                            <Text size="caption" tone="muted">
                              {[item.accountName, SOCIAL_PLATFORM_NAMES[item.platform]]
                                .filter(Boolean)
                                .join(" · ")}
                            </Text>
                          </div>
                        </div>
                        <div className="overview-needs-actions">
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={disabled}
                            disabledReason={offlineReason}
                            onClick={() =>
                              setLiveBrowser({
                                accountId: item.accountId,
                                accountName: item.accountName,
                                platform: SOCIAL_PLATFORM_NAMES[item.platform],
                              })
                            }
                          >
                            {t("Open live view")}
                          </Button>
                          {item.item.screenshotRef ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              pressed={shownScreenshot === item.item.id}
                              onClick={() =>
                                setShownScreenshot(
                                  shownScreenshot === item.item.id ? undefined : item.item.id,
                                )
                              }
                            >
                              {shownScreenshot === item.item.id
                                ? t("Hide screenshot")
                                : t("Show screenshot")}
                            </Button>
                          ) : null}
                          <Button
                            size="sm"
                            variant="ghost"
                            loading={is(`human:${item.item.id}`)}
                            disabled={disabled || is(`human:${item.item.id}`)}
                            disabledReason={offlineReason}
                            onClick={() =>
                              runAction(`human:${item.item.id}`, () =>
                                client.browser.needsHuman.resolve(item.item.id),
                              )
                            }
                          >
                            {t("I'm done")}
                          </Button>
                        </div>
                        {shownScreenshot === item.item.id ? (
                          <div className="overview-needs-extra">
                            <NeedsHumanScreenshot
                              client={client}
                              itemId={item.item.id}
                              alt={needsHumanReasonLabel(item.item.reason)}
                            />
                          </div>
                        ) : null}
                      </>
                    ) : item.kind === "failed_send" ? (
                      <>
                        <div className="overview-needs-lead">
                          {item.platform ? (
                            <PlatformMark platform={item.platform} size="md" />
                          ) : null}
                          <div className="overview-row-text">
                            <Text size="secondary" tone="primary" weight="medium">
                              {t("{p0} failed · {p1}", {
                                p0: jobKindHeading(item.job.kind),
                                p1: item.accountName,
                              })}
                            </Text>
                            <Text size="caption" tone="secondary">
                              {item.excerpt}
                            </Text>
                            <Text size="caption" tone="danger">
                              {item.reason}
                            </Text>
                          </div>
                        </div>
                        <div className="overview-needs-actions">
                          <Button
                            size="sm"
                            variant="secondary"
                            loading={is(`retry:${item.job.id}`)}
                            disabled={disabled || is(`retry:${item.job.id}`)}
                            disabledReason={offlineReason}
                            onClick={() =>
                              runAction(`retry:${item.job.id}`, () =>
                                client.request("jobs.retry", { id: item.job.id }),
                              )
                            }
                          >
                            {t("Retry")}
                          </Button>
                          <ActivityHistoryActions
                            job={item.job}
                            client={client}
                            accountName={item.accountName}
                            platform={item.platform}
                            onNavigate={onNavigate}
                            review={review.open}
                            disabledReason={offlineReason}
                          />
                          {item.job.error ? (
                            <ErrorDetails title={item.accountName} detail={item.job.error} />
                          ) : null}
                        </div>
                      </>
                    ) : item.kind === "uncertain_send" ? (
                      <>
                        <div className="overview-needs-lead">
                          {item.platform ? (
                            <PlatformMark platform={item.platform} size="md" />
                          ) : null}
                          <div className="overview-row-text">
                            <Text size="secondary" tone="primary" weight="medium">
                              {t("{p0} needs review · {p1}", {
                                p0: jobKindHeading(item.job.kind),
                                p1: item.accountName,
                              })}
                            </Text>
                            <Text size="caption" tone="secondary">
                              {item.excerpt}
                            </Text>
                            <Text size="caption" tone="warning">
                              {item.reason}
                            </Text>
                          </div>
                        </div>
                        <div className="overview-needs-actions">
                          <ActivityHistoryActions
                            job={item.job}
                            client={client}
                            accountName={item.accountName}
                            platform={item.platform}
                            onNavigate={onNavigate}
                            review={review.open}
                            disabledReason={offlineReason}
                          />
                          {item.job.error ? (
                            <ErrorDetails title={item.accountName} detail={item.job.error} />
                          ) : null}
                        </div>
                      </>
                    ) : item.kind === "held_job" ? (
                      <>
                        <div className="overview-needs-lead">
                          {item.platform ? (
                            <PlatformMark platform={item.platform} size="md" />
                          ) : null}
                          <div className="overview-row-text">
                            <Text size="secondary" tone="primary" weight="medium">
                              {t("{p0} waiting for approval · {p1}", {
                                p0: jobKindHeading(item.job.kind),
                                p1: item.accountName,
                              })}
                            </Text>
                            <Text size="caption" tone="secondary">
                              {item.excerpt}
                            </Text>
                          </div>
                        </div>
                        <div className="overview-needs-actions">
                          <ActivityHistoryActions
                            job={item.job}
                            client={client}
                            accountName={item.accountName}
                            platform={item.platform}
                            onNavigate={onNavigate}
                            review={review.open}
                            disabledReason={offlineReason}
                          />
                          <Button
                            size="sm"
                            variant="ghost"
                            loading={is(`cancel:${item.job.id}`)}
                            disabled={disabled || is(`cancel:${item.job.id}`)}
                            disabledReason={offlineReason}
                            onClick={() =>
                              runAction(`cancel:${item.job.id}`, () =>
                                cancelJob(client, item.job, item.accountName).then(
                                  setCancelProblem,
                                ),
                              )
                            }
                          >
                            {cancelJobLabel(item.job.kind)}
                          </Button>
                        </div>
                      </>
                    ) : item.kind === "reply_draft" ? (
                      <>
                        <div className="overview-needs-lead">
                          {item.platform ? (
                            <PlatformMark platform={item.platform} size="md" />
                          ) : null}
                          <div className="overview-row-text">
                            <Text size="secondary" tone="primary" weight="medium">
                              {item.draft.approvedAt != null
                                ? t("Approved, not sent")
                                : draftKindHeading(item.draft.kind)}{" "}
                              · {item.contactName ?? item.accountName}
                            </Text>
                            <Text size="caption" tone="secondary">
                              {item.excerpt}
                            </Text>
                            {item.draft.reviewReason ? (
                              <Text size="caption" tone="warning">
                                {item.draft.reviewReason}
                              </Text>
                            ) : null}
                          </div>
                        </div>
                        <div className="overview-needs-actions">
                          {item.draft.approvedAt != null || canApproveReplyDraft(item.draft) ? (
                            <Button
                              size="sm"
                              variant="secondary"
                              disabled={disabled}
                              disabledReason={offlineReason}
                              aria-label={t("Review · {p0}", {
                                p0: [
                                  item.accountName,
                                  item.contactName ?? t("Unknown recipient"),
                                  item.excerpt,
                                ].join(" · "),
                              })}
                              onClick={() =>
                                void review.open({
                                  draft: item.draft,
                                  accountName: item.accountName,
                                  recipient: item.contactName,
                                  handle: item.recipientHandle,
                                  platform: item.platform,
                                  onEdit: (thread) =>
                                    onNavigate("inbox", {
                                      threadId: thread.id,
                                      accountId: thread.accountId,
                                    }),
                                })
                              }
                            >
                              {t("Review")}
                            </Button>
                          ) : null}
                          {item.draft.approvedAt == null ? (
                            <Button
                              size="sm"
                              variant={canApproveReplyDraft(item.draft) ? "ghost" : "secondary"}
                              disabled={disabled}
                              disabledReason={offlineReason}
                              onClick={() => {
                                setThreadProblem(undefined);
                                void threadForDraft(client, item.draft).then(
                                  (thread) => {
                                    if (thread)
                                      onNavigate("inbox", {
                                        threadId: thread.id,
                                        accountId: thread.accountId,
                                      });
                                    else setThreadProblem(item.id);
                                  },
                                  () => setThreadProblem(item.id),
                                );
                              }}
                            >
                              {t("Edit in Inbox")}
                            </Button>
                          ) : null}
                          {threadProblem === item.id ? (
                            <InlineError>
                              {t("This conversation could not be verified for this account.")}
                            </InlineError>
                          ) : null}
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => dismissReplyDraft(client, item.draft.id)}
                          >
                            {t("Dismiss")}
                          </Button>
                        </div>
                      </>
                    ) : item.kind === "account_request" ? (
                      <>
                        <div className="overview-needs-lead">
                          <PlatformMark platform={item.platform} size="md" />
                          <div className="overview-row-text">
                            <Text size="secondary" tone="primary" weight="medium">
                              {t("{p0} account", { p0: SOCIAL_PLATFORM_NAMES[item.platform] })}
                            </Text>
                            {suggestedMeta(item.request) ? (
                              <Text size="caption" tone="muted">
                                {suggestedMeta(item.request)}
                              </Text>
                            ) : null}
                            <Text size="caption" tone="secondary">
                              {item.request.reason}
                            </Text>
                          </div>
                        </div>
                        <div className="overview-needs-actions">
                          {item.request.requestedAccountId ? null : (
                            <Button
                              size="sm"
                              variant="secondary"
                              loading={is(`req:create:${item.request.id}`)}
                              disabled={disabled || is(`req:create:${item.request.id}`)}
                              disabledReason={offlineReason}
                              onClick={() => approveAccountRequest(item.request, "create")}
                            >
                              {t("Create account")}
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="secondary"
                            loading={is(`req:signin:${item.request.id}`)}
                            disabled={disabled || is(`req:signin:${item.request.id}`)}
                            disabledReason={offlineReason}
                            onClick={() => approveAccountRequest(item.request, "signin")}
                          >
                            {item.request.requestedAccountId
                              ? t("Sign in")
                              : t("I already have one")}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            loading={is(`req:dismiss:${item.request.id}`)}
                            disabled={disabled || is(`req:dismiss:${item.request.id}`)}
                            disabledReason={offlineReason}
                            onClick={() =>
                              runAction(`req:dismiss:${item.request.id}`, () =>
                                client.accountRequests.dismiss(item.request.id),
                              )
                            }
                          >
                            {t("Dismiss")}
                          </Button>
                        </div>
                      </>
                    ) : item.kind === "platform_request" ? (
                      <>
                        <div className="overview-needs-lead">
                          <PlatformMark platform={item.platform} size="md" />
                          <div className="overview-row-text">
                            <Text size="secondary" tone="primary" weight="medium">
                              {`${item.accountName} · ${SOCIAL_PLATFORM_NAMES[item.platform]}`}
                            </Text>
                            <Text size="caption" tone="secondary">
                              {item.summary}
                            </Text>
                          </div>
                        </div>
                        <div className="overview-needs-actions">
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={disabled}
                            disabledReason={offlineReason}
                            aria-label={t("Review · {p0}", {
                              p0: [item.accountName, item.summary, item.request.id].join(" · "),
                            })}
                            onClick={() =>
                              item.request.operation || item.request.moderation
                                ? setSelected(item)
                                : onNavigate("accounts", {
                                    accountId: item.accountId,
                                    accountSection: "tools",
                                  })
                            }
                          >
                            {t("Review")}
                          </Button>
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="overview-needs-lead">
                          <PlatformMark platform={item.account.platform} size="md" />
                          <div className="overview-row-text">
                            <Text size="secondary" tone="primary" weight="medium">
                              {item.account.name}
                            </Text>
                            <Text
                              size="caption"
                              tone={item.tone === "danger" ? "danger" : "warning"}
                            >
                              {item.statusText}
                            </Text>
                          </div>
                        </div>
                        <div className="overview-needs-actions">
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() =>
                              onNavigate("accounts", {
                                accountId: item.account.id,
                                accountSection: "connection",
                              })
                            }
                          >
                            {accountAttentionActionLabel(
                              item.account,
                              accountHealth({
                                account: item.account,
                                capabilities: [],
                                needsHuman: false,
                                now: checkTime,
                              }),
                            )}
                          </Button>
                        </div>
                      </>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </Surface>

      {liveBrowser ? (
        <Sheet
          side="end"
          title={[liveBrowser.accountName, liveBrowser.platform].filter(Boolean).join(" · ")}
          resizable={{ min: 380, max: 960, defaultSize: 640 }}
          onClose={() => setLiveBrowser(undefined)}
        >
          <LiveBrowserPanel
            client={client}
            accountId={liveBrowser.accountId}
            accountName={liveBrowser.accountName}
            hideHeader
            onClose={() => setLiveBrowser(undefined)}
          />
        </Sheet>
      ) : null}

      {signup ? (
        <SignupAccountDialog
          client={client}
          platform={signup.request.platform}
          accountType={signup.request.accountType}
          initialName=""
          projectIds={[signup.request.projectId]}
          existingAccountId={signup.accountId}
          initialWorkflow={signup.workflow}
          onClose={() => setSignup(undefined)}
          onCreated={(accountId) => {
            setSignup(undefined);
            onNavigate("accounts", { accountId, accountSection: "connection" });
          }}
        />
      ) : null}
    </>
  );
}
