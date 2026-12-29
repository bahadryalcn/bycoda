import { useRef, useState, useSyncExternalStore } from "react";
import { CommentDestination, postCheckReason } from "./CommentDestination";
import type { SocialScreenProps } from "../shell/screens";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { Modal } from "../../../../shared/ui/Modal";
import { InlineError } from "../../../../shared/ui/InlineError";
import { Text } from "../../../../shared/ui/Text";
import type {
  SocialDraft,
  SocialCommentDestination,
  SocialContact,
  SocialJob,
  SocialThread,
  SocialPlatform,
  SocialMedia,
} from "../../model/social";
import { Badge } from "../../../../shared/ui/Badge";
import { ArrowRight } from "../../../../shared/ui/icons";
import { Surface, surfaceAttributes } from "../../../../shared/ui/Surface";
import { PlatformMark } from "../common/PlatformIcon";
import { ReplyAttachment } from "./ReplyAttachment";
import { dismissReplyDraft, recoverableReply } from "../../model/socialAttention";
import type { SocialClient } from "../../model/socialClient";
import { heldForApproval, threadForDraft } from "../accounts/activityHistoryModel";
import {
  createInboxReplyOperation,
  resumeInboxReply,
  jobsForDraft,
  reviewRead,
  updateHost,
  type InboxReplyOperation,
} from "./inboxReplyOperation";

type Target = {
  accountName: string;
  destination?: SocialCommentDestination;
  platform?: SocialPlatform;
  recipient?: string;
  handle?: string;
  onEdit?: (thread: SocialThread) => void;
  draft?: SocialDraft;
  job?: SocialJob;
};
type Preview = Target & { thread?: SocialThread; reviewedCancellations?: string[] };
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const changed = () => t("This draft changed. Review it again.");
const unavailable = () => t("The full reply could not be verified. Refresh and review it again.");

const missingPost = () =>
  t("The destination post could not be verified. Refresh and review it again.");
function reason(error: unknown) {
  return error instanceof Error && [changed(), missingPost(), updateHost()].includes(error.message)
    ? error.message
    : unavailable();
}
async function commentDestination(client: SocialClient, target: Target, draft: SocialDraft) {
  if (draft.kind !== "comment") return;
  const id = draft.postId;
  if (!id || id !== target.job?.payload.postId) throw Error(missingPost());
  const post = await reviewRead(() => client.comments.destination(draft.id));
  if (post?.accountId !== draft.accountId || post.postId !== id) throw Error(missingPost());
  return {
    accountId: post.accountId,
    postId: post.postId,
    author: post.author,
    text: post.text,
    media: post.media,
    url: post.url?.startsWith("https://") && URL.canParse(post.url) ? post.url : undefined,
  };
}

export async function readReview(client: SocialClient, target: Target): Promise<Preview> {
  const { job, draft: shown } = target;
  const id = job?.draftId ?? shown?.id;
  if (!id || (job && !heldForApproval(job))) throw Error(unavailable());
  const draft = await client.request<SocialDraft>("drafts.read", { id });
  if (draft?.id !== id || (shown && !same(shown, draft))) throw Error(changed());
  if (
    !draft.contactId ||
    (draft.approvedAt != null && (job || shown?.approvedAt == null)) ||
    draft.approval ||
    draft.ruleId ||
    draft.reviewReason ||
    (draft.generation && draft.generation.status !== "completed")
  )
    throw Error(unavailable());
  const thread = await threadForDraft(client, draft);
  if (
    (draft.kind === "reply" && !thread) ||
    (draft.inboundEventId &&
      thread?.events.filter((e) => e.direction === "inbound").pop()?.id !== draft.inboundEventId)
  )
    throw Error(changed());
  if (job) {
    const current = await client.request<SocialJob>("jobs.status", { id: job.id });
    if (
      !same(current, job) ||
      draft.accountId !== job.accountId ||
      !!(
        job.payload.whatsapp ||
        job.payload.youtube ||
        job.payload.reddit ||
        job.payload.x ||
        job.payload.linkedinFormat ||
        job.payload.tiktok ||
        job.payload.instagram ||
        job.payload.snapchat ||
        job.payload.facebook ||
        job.payload.pinterest
      ) ||
      draft.kind !== job.kind ||
      job.contactId !== draft.contactId ||
      draft.text !== job.payload.text ||
      !same(draft.media ?? [], job.payload.media ?? []) ||
      !!draft.facebookPrivateReply !== !!job.payload.facebookPrivateReply ||
      !!draft.instagramPrivateReply !== !!job.payload.instagramPrivateReply
    )
      throw Error(changed());
  }
  const { jobs, canReplaceCancelled, currentDraft, otherReplyOperationId } = await jobsForDraft(
    client.request,
    draft.id,
  );
  const reviewedCancellations =
    !job && draft.kind === "reply"
      ? jobs
          .filter(
            (row) =>
              row.status === "cancelled" &&
              row.dispatchedAt == null &&
              row.accountId === draft.accountId,
          )
          .map((row) => row.id)
      : undefined;
  if (
    job
      ? jobs.length !== 1 || !same(jobs[0], job)
      : jobs.length &&
        (canReplaceCancelled !== true || reviewedCancellations?.length !== jobs.length)
  )
    throw Error(unavailable());
  if (draft.approvedAt != null) {
    if (currentDraft === undefined) throw Error(updateHost());
    if (
      currentDraft !== true ||
      !recoverableReply(draft, thread, [], [], undefined, otherReplyOperationId)
    )
      throw Error(changed());
  }
  const contact = await client
    .request<SocialContact>("contacts.history", { id: draft.contactId, limit: 1 })
    .catch(() => undefined);
  const person =
    contact?.id === draft.contactId && contact.accountId === draft.accountId ? contact : undefined;
  return {
    ...target,
    reviewedCancellations,
    destination: await commentDestination(client, target, draft),
    draft,
    thread,
    recipient: person?.name || target.recipient,
    handle:
      job?.payload.instagramRecipientHandle ||
      job?.payload.recipientId ||
      person?.platformId ||
      target.handle,
  };
}

function reviewIdentity(preview: Preview) {
  const { draft, job, thread } = preview;
  return [
    draft,
    job,
    thread?.id,
    thread?.kind,
    thread?.platformThreadId,
    thread?.platformPostId,
    thread?.contactId,
    thread?.events.find((e) => e.id === draft?.inboundEventId)?.text,
    preview.reviewedCancellations,
    preview.destination,
    preview.recipient,
    preview.handle,
  ];
}

type ReviewState = {
  client: SocialClient;
  target: Target;
  preview?: Preview;
  operation?: InboxReplyOperation;
  notice?: string;
  superseded?: boolean;
};
type Scope = {
  surface: "overview" | "thread" | "activity";
  projectId?: string;
  threadId?: string;
  onNavigate?: SocialScreenProps["onNavigate"];
};
const keyFor = (d: SocialDraft) => JSON.stringify([d.projectId, d.threadId, d.id]);
const pendingByClient = new WeakMap<
  SocialClient,
  { rows: ReviewState[]; listeners: Set<() => void> }
>();
function storeFor(client: SocialClient) {
  let store = pendingByClient.get(client);
  if (!store) {
    store = { rows: [], listeners: new Set() };
    pendingByClient.set(client, store);
  }
  return store;
}
function retain(client: SocialClient, draft: SocialDraft, value?: ReviewState) {
  const store = storeFor(client);
  store.rows = store.rows.filter((row) => keyFor(row.preview!.draft!) !== keyFor(draft));
  if (value) store.rows.push(value);
  for (const notify of store.listeners) notify();
}

/** Keep the review mounted outside paged rows. Approval can remove its own row before send settles. */
export function useReplyReview(
  client: SocialClient,
  /** Why no review can start or send now; unset while it can. */
  disabledReason: string | undefined,
  onDone: (draft: SocialDraft, job?: SocialJob) => void,
  scope: Scope,
) {
  const disabled = !!disabledReason;
  const store = storeFor(client);
  const rows = useSyncExternalStore(
    (notify) => {
      store.listeners.add(notify);
      return () => {
        store.listeners.delete(notify);
      };
    },
    () => store.rows,
    () => store.rows,
  );
  const pending = rows.filter((row) => {
    const draft = row.preview!.draft!;
    return scope.surface === "thread"
      ? draft.threadId === scope.threadId && scope.projectId === draft.projectId
      : !scope.projectId || scope.projectId === draft.projectId;
  });
  const [review, setReview] = useState<ReviewState>();
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const active =
    review?.client === client &&
    (!scope.projectId ||
      !review.preview?.draft ||
      review.preview.draft.projectId === scope.projectId)
      ? review
      : undefined;
  const open = async (target: Target) => {
    if (lock.current || disabled) return;
    setChecked(new Set());
    const retained = pending.find(
      (row) => row.preview?.draft?.id === (target.draft?.id ?? target.job?.draftId),
    );
    if (retained) {
      setReview(retained);
      return;
    }
    lock.current = true;
    setBusy(true);
    setReview({ client, target });
    try {
      const preview = await readReview(client, target);
      setReview({ client, target, preview });
    } catch (error) {
      setReview({
        client,
        target,
        notice: reason(error),
      });
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const preview = active?.preview;
  const draft = preview?.draft;
  const held = preview?.job;
  const recovered = draft?.approvedAt != null;
  const uncertain = active?.operation?.approved;
  const [checkedPost, setCheckedPost] = useState<SocialCommentDestination>();
  const post = preview?.destination;
  const postBlock = post && checkedPost !== post ? postCheckReason(post) : undefined;
  const [checked, setChecked] = useState<Set<string>>(() => new Set());
  const attachmentKey = (item: SocialMedia, index: number) =>
    JSON.stringify([draft?.id, held?.id, index, item]);
  const attachmentBlocked = !!draft?.media?.some(
    (item, index) => !checked.has(attachmentKey(item, index)),
  );
  const superseded = t("A newer message arrived. Review the conversation before replying.");
  const resolution = active?.operation?.conflict ?? active?.operation?.job;
  const terminal = active?.superseded || !!resolution;
  const inspect = (item: SocialMedia, index: number, ok: boolean) =>
    setChecked((current) => {
      const next = new Set(current);
      const key = attachmentKey(item, index);
      if (ok) next.add(key);
      else next.delete(key);
      return next;
    });
  const submit = async () => {
    if (
      !active ||
      !preview ||
      !draft ||
      disabled ||
      lock.current ||
      attachmentBlocked ||
      postBlock ||
      terminal
    )
      return;
    lock.current = true;
    setBusy(true);
    const operation: InboxReplyOperation = active.operation
      ? { ...active.operation }
      : {
          ...createInboxReplyOperation({
            threadId: draft.threadId ?? "",
            text: draft.text,
            factIds: draft.factIds,
          }),
          draft,
          heldJobId: held?.id,
          reviewedCancellations: preview.reviewedCancellations,
        };
    try {
      if (!operation.approved) {
        const current = await readReview(client, preview);
        if (!same(reviewIdentity(current), reviewIdentity(preview))) throw Error(changed());
      }
      if (recovered) {
        operation.approved = true;
        operation.approvedAt = draft.approvedAt;
        operation.sendAttempted = true;
      }
      await resumeInboxReply(client.request, operation, async () => {
        if (draft.inboundEventId) {
          const currentThread = await threadForDraft(client, draft);
          if (
            currentThread?.events.filter((event) => event.direction === "inbound").pop()?.id !==
            draft.inboundEventId
          )
            throw Error(superseded);
        }
        const current = await client.request<SocialDraft>("drafts.read", { id: draft.id });
        if (!current || !same(recovered ? current : { ...current, approvedAt: undefined }, draft))
          throw Error(changed());
      });
      if (!operation.job || operation.job.draftId !== draft.id || (held && !operation.queued))
        throw Error(unavailable());
      if (operation.job?.status === "cancelled" || operation.job?.status === "failed")
        throw Error("Terminal receipt");
      retain(client, draft);
      dismissReplyDraft(client, draft.id);
      setReview(undefined);
      onDone(draft, operation.job);
    } catch (error) {
      const next = {
        ...active,
        operation,
        superseded: error instanceof Error && error.message === superseded,
        notice:
          error instanceof Error && error.message === superseded
            ? superseded
            : (operation.conflict ?? operation.job)?.status === "cancelled"
              ? t("Reply cancelled.")
              : (operation.conflict ?? operation.job)?.status === "failed"
                ? t("Reply failed.")
                : operation.conflict
                  ? t("Another reply was sent for this message. Your text was kept.")
                  : error instanceof Error && error.message === updateHost()
                    ? updateHost()
                    : operation.approved
                      ? t("Approved, sending unconfirmed")
                      : reason(error),
      };
      if (operation.approved) retain(client, draft, next);
      setReview(next);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const label = uncertain
    ? t("Retry same reply")
    : recovered
      ? t("Send approved reply")
      : t("Approve and send");
  const fallback = active?.target.job;
  const recipient = preview?.recipient || t("Unknown recipient");
  const edit = async () => {
    if (!preview?.onEdit || !draft || busy) return;
    setBusy(true);
    try {
      const thread = await threadForDraft(client, draft);
      if (!thread) throw Error(changed());
      setReview(undefined);
      preview.onEdit(thread);
    } catch {
      setReview({
        ...active!,
        notice: t("This conversation could not be verified for this account."),
      });
    } finally {
      setBusy(false);
    }
  };
  const isPrivate =
    draft?.kind === "message" ||
    preview?.thread?.kind === "message" ||
    draft?.instagramPrivateReply ||
    draft?.facebookPrivateReply;
  return {
    open,
    pending,
    recovery: pending.map((row) => (
      <li key={keyFor(row.preview!.draft!)}>
        <Text>
          {row.preview!.accountName} · {row.preview!.recipient ?? t("Unknown recipient")}
        </Text>
        <Button size="sm" variant="secondary" onClick={() => setReview(row)}>
          {row.superseded ||
          row.operation?.job ||
          row.operation?.conflict?.status === "cancelled" ||
          row.operation?.conflict?.status === "failed"
            ? t("Review reply")
            : row.operation?.conflict
              ? t("Another reply was sent")
              : t("Approved, sending unconfirmed")}
        </Button>
      </li>
    )),
    dialog: active ? (
      <Modal
        title={
          held?.kind === "comment" || fallback?.kind === "comment"
            ? t("Review comment (reply)")
            : t("Review reply")
        }
        closeDisabled={busy}
        onClose={() => setReview(undefined)}
        footer={
          active.notice === updateHost() ? (
            <Button variant="secondary" onClick={() => setReview(undefined)}>
              {t("Close")}
            </Button>
          ) : terminal ? (
            <>
              <Button
                variant="secondary"
                onClick={() => {
                  retain(client, draft!);
                  setReview(undefined);
                  dismissReplyDraft(client, draft!.id);
                }}
              >
                {t("Dismiss")}
              </Button>
              {resolution ? (
                <Button
                  variant="primary"
                  onClick={() => {
                    setReview(undefined);
                    scope.onNavigate?.("overview", {
                      view: "activity",
                      jobId: resolution.id,
                      projectId: draft?.projectId,
                    });
                  }}
                >
                  {active.operation?.conflict &&
                  resolution.status !== "cancelled" &&
                  resolution.status !== "failed"
                    ? t("View other reply")
                    : t("Activity history")}
                </Button>
              ) : null}
            </>
          ) : draft ? (
            <>
              {preview?.onEdit && !held && !uncertain && !recovered ? (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={disabled || busy}
                  disabledReason={disabledReason ?? t("Wait for the current action to finish.")}
                  onClick={() => void edit()}
                >
                  {t("Edit in Inbox")}
                </Button>
              ) : null}
              <Button
                variant="primary"
                disabled={disabled || busy || attachmentBlocked || !!postBlock}
                disabledReason={
                  postBlock ??
                  (attachmentBlocked
                    ? t("Open each attachment without a preview before approving.")
                    : disabledReason)
                }
                loading={busy}
                onClick={() => void submit()}
                aria-label={t("{p0} · {p1} · {p2}", {
                  p0: label,
                  p1: active.target.accountName,
                  p2: recipient,
                })}
              >
                {label}
              </Button>
            </>
          ) : undefined
        }
      >
        <div className="flex min-w-0 flex-col gap-3 wrap-anywhere">
          {draft && preview ? (
            <ReplyCard
              client={client}
              target={preview}
              visibility={isPrivate ? t("Private") : t("Public")}
              text={draft.text}
              media={draft.media}
              inspect={inspect}
              destination={
                post ? (
                  <CommentDestination
                    post={post}
                    platform={preview.platform}
                    checked={checkedPost === post}
                    onCheck={(ok) => setCheckedPost(ok ? post : undefined)}
                  />
                ) : null
              }
              link={held?.payload.link}
              quote={
                preview.thread?.events.find(
                  (event) => event.direction === "inbound" && event.id === draft.inboundEventId,
                )?.text
              }
            />
          ) : busy ? (
            <Text>{t("Loading…")}</Text>
          ) : fallback ? (
            <ReplyCard
              client={client}
              target={active.target}
              text={fallback.payload.text}
              media={fallback.payload.media}
              link={fallback.payload.link}
            />
          ) : active.target.draft && active.notice === updateHost() ? (
            <Text as="p" className="whitespace-pre-wrap">
              {active.target.draft.text}
            </Text>
          ) : null}
          {preview?.reviewedCancellations?.length ? (
            <Text tone="secondary">{t("An earlier reply was cancelled before it was sent.")}</Text>
          ) : null}
          {active.notice ? <InlineError>{active.notice}</InlineError> : null}
        </div>
      </Modal>
    ) : scope.surface === "thread" ? (
      pending.map((row) => (
        <Button
          key={keyFor(row.preview!.draft!)}
          size="sm"
          variant="secondary"
          onClick={() => setReview(row)}
        >
          {row.superseded ||
          row.operation?.job ||
          row.operation?.conflict?.status === "cancelled" ||
          row.operation?.conflict?.status === "failed"
            ? t("Review reply")
            : row.operation?.conflict
              ? t("Another reply was sent")
              : t("Approved, sending unconfirmed")}
        </Button>
      ))
    ) : null,
  };
}

function ReplyCard({
  client,
  target,
  visibility,
  text,
  quote,
  media,
  inspect,
  destination,
  link,
}: {
  client: SocialClient;
  target: Target;
  visibility?: string;
  text: string;
  quote?: string;
  media?: SocialMedia[];
  inspect?: (item: SocialMedia, index: number, ok: boolean) => void;
  link?: string;
  destination?: React.ReactNode;
}) {
  const handle =
    target.handle ||
    target.job?.payload.instagramRecipientHandle ||
    target.job?.payload.recipientId;
  const username =
    handle &&
    handle !== target.draft?.contactId &&
    handle !== target.job?.contactId &&
    (/^@[\w.-]+$/.test(handle) ||
      (["x", "instagram", "bluesky", "telegram", "tiktok"].includes(target.platform ?? "") &&
        /^[a-z_][\w.-]*$/i.test(handle)))
      ? "@" + handle.replace(/^@/, "")
      : undefined;
  return (
    <Surface
      as="section"
      variant="card"
      frame="pane"
      radius="card"
      padding="md"
      className="flex min-w-0 flex-col gap-3 wrap-anywhere"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {target.platform ? <PlatformMark platform={target.platform} size="sm" tooltip /> : null}
        <Text size="body" weight="medium">
          {target.accountName || t("Unknown account")}
        </Text>
        <ArrowRight aria-hidden className="icon-sm" />
        <Text size="body" weight="medium">
          {target.recipient || t("Unknown recipient")}
        </Text>
        {username && username !== target.recipient ? (
          <Text size="secondary" tone="secondary">
            {username}
          </Text>
        ) : null}
        {visibility ? (
          <span className="ms-auto">
            <Badge size="sm">{visibility}</Badge>
          </span>
        ) : null}
      </div>
      {destination}
      {quote ? (
        <blockquote {...surfaceAttributes({ frame: "pane", edge: "inline-start" }, "m-0 ps-3")}>
          <Text as="p" size="secondary" tone="muted" className="whitespace-pre-wrap">
            {quote}
          </Text>
        </blockquote>
      ) : null}
      <Surface variant="inset" frame="pane" radius="control" padding="md">
        <Text as="p" size="body" tone="primary" className="whitespace-pre-wrap">
          {text}
        </Text>
      </Surface>
      {link ? (
        <Text size="secondary" tone="accent">
          {link}
        </Text>
      ) : null}
      {media?.map((item, index) =>
        !target.draft || (item.url && item.uploadId) ? (
          <InlineError key={index}>{t("This attachment cannot be verified here.")}</InlineError>
        ) : (
          <ReplyAttachment
            draftId={target.draft.id}
            accountId={target.draft.accountId}
            key={JSON.stringify([item, index])}
            media={item}
            index={index}
            client={client}
            inspect={(ok) => inspect?.(item, index, ok)}
          />
        ),
      )}
    </Surface>
  );
}
