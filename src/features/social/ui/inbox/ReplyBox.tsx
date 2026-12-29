import { redactDiagnosticText } from "@bycoda/account-contracts";
import { useRef, useState, useSyncExternalStore } from "react";
import { FACEBOOK_PRIVATE_REPLY_WINDOW_MS } from "../../../../integrations/social/adapters/facebook-engagement";
import { t } from "../../../../shared/i18n";
import { useConfirm } from "../../../../shared/ui/ConfirmDialog";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { useReplyReview } from "./ReplyReview";
import { Button, type ButtonProps } from "../../../../shared/ui/Button";
import { Checkbox } from "../../../../shared/ui/Checkbox";
import { FileField } from "../../../../shared/ui/FileField";
import { WandSparkles } from "../../../../shared/ui/icons";
import { PromptField } from "../../../../shared/ui/PromptField";
import { Disclosure } from "../../../../shared/ui/Disclosure";
import { Text } from "../../../../shared/ui/Text";
import type { SocialScreenProps } from "../shell/screens";
import { Select } from "../../../../shared/ui/Select";
import { TextField } from "../../../../shared/ui/TextField";
import {
  INSTAGRAM_DIRECT_FILE_ACCEPT,
  isInstagramDirectMediaKind,
} from "../../../../integrations/social/adapters/instagram-direct-media";
import type { SocialDraft, SocialMedia, SocialPlatform, SocialThread } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { socialQueryScope } from "../../model/socialQuery";
import { inboxApi } from "./inboxApi";
import { canEditAfterReceipt, createInboxReplyOperation } from "./inboxReplyOperation";
import { inboxReplyState, type ReplyDraft } from "./inboxReplyState";
import { replyBlockedText } from "./inboxModel";
import { FacebookCommentActions } from "./FacebookCommentActions";
import {
  useInboxAccounts,
  useInboxInvalidate,
  useInboxProjectFacts,
  useInboxReplyOptions,
} from "./useInboxData";
import "./inbox.css";

/** Host limit for one AI reply: 1 to 20 verified facts. */
const MAX_FACTS = 20;

/**
 * Reply editor for one conversation. The Host decides whether a reply is allowed (replyOptions);
 * a blocked reply shows its reason next to the disabled Send button. AI text lands in the editor.
 */
type ReplyBoxProps = {
  client: SocialClient;
  thread: SocialThread;
  pendingDraft?: SocialDraft;
  onDismiss?: (id: string) => void;
  onNavigate?: SocialScreenProps["onNavigate"];
  accountName?: string;
  recipient?: string;
  platform?: SocialPlatform;
};

export function ReplyBox(props: ReplyBoxProps) {
  return (
    <ThreadReplyBox
      key={socialQueryScope(props.client).join(":") + ":" + props.thread.id}
      {...props}
    />
  );
}

function ThreadReplyBox({
  client,
  thread,
  pendingDraft,
  onDismiss,
  onNavigate,
  accountName,
  recipient,
  platform,
}: ReplyBoxProps) {
  const editor = useRef<HTMLTextAreaElement>(null);
  const api = inboxApi(client);
  const options = useInboxReplyOptions(client, thread.id);
  const projectFacts = useInboxProjectFacts(client, thread.projectId);
  const invalidate = useInboxInvalidate(client);
  const state = inboxReplyState(client, thread.id);
  // `summary` is the stored translated sentence; the Host text stays in `errorDetail`.
  const {
    draft: local,
    busy,
    error: summary,
    errorDetail,
    queued,
    operation,
  } = useSyncExternalStore(state.subscribe, state.snapshot);
  const review = useReplyReview(
    client,
    operation
      ? t("This reply was already started. Edit or retry it first.")
      : busy
        ? t("Working…")
        : options.data?.canReply
          ? undefined
          : ((options.data && replyBlockedText(options.data)) ??
            t("Checking whether this conversation can take a reply.")),
    (sent, job) => {
      onDismiss?.(sent.id);
      state.update({
        queued:
          job?.status === "queued" || job?.status === "running" || job?.status === "succeeded",
      });
      if (job?.status === "review" || job?.status === "failed" || job?.status === "cancelled")
        onNavigate?.("overview", {
          view: "activity",
          jobId: job.id,
          projectId: thread.projectId,
        });
      void invalidate().catch(() => undefined);
    },
    { surface: "thread", threadId: thread.id, projectId: thread.projectId, onNavigate },
  );
  const receipt = operation?.job;
  const terminalReceipt = canEditAfterReceipt(receipt?.status);
  const ready =
    pendingDraft &&
    pendingDraft.threadId === thread.id &&
    pendingDraft.accountId === thread.accountId &&
    pendingDraft.projectId === thread.projectId &&
    pendingDraft.contactId === thread.contactId &&
    (!pendingDraft.inboundEventId ||
      thread.events.filter((event) => event.direction === "inbound").pop()?.id ===
        pendingDraft.inboundEventId) &&
    !local.text &&
    !local.instagramAttachment &&
    !local.instagramPrivateReply &&
    !local.facebookPrivateReply &&
    !operation
      ? pendingDraft
      : undefined;
  const draft: ReplyDraft = ready ? { text: ready.text, factIds: ready.factIds } : local;
  const { text } = draft;
  const attachment = draft.instagramAttachment;
  const hasAttachment = !!attachment?.url.trim() || !!attachment?.file;
  const hasContent = !!text.trim() || hasAttachment;
  const uploading = !!attachment?.file && busy === "send" && !operation;
  const changeDraft = (next: ReplyDraft) => {
    if (ready) onDismiss?.(ready.id);
    state.update({ draft: next, queued: false });
  };
  const setBusy = (busy: "" | "suggest" | "send") => state.update({ busy });
  const setError = (error: string, errorDetail = "") => state.update({ error, errorDetail });
  const setQueued = (queued: boolean) => state.update({ queued });
  const confirmation = useConfirm();
  const [openedAt] = useState(Date.now);
  const accounts = useInboxAccounts(client, false);
  const facebookCapabilities =
    thread.kind === "comment" &&
    accounts.data?.accounts.some(
      (account) => account.id === thread.accountId && account.platform === "facebook",
    )
      ? (accounts.data.capabilities[thread.accountId] ?? [])
      : [];
  const canPrivateReply =
    openedAt - thread.lastInboundAt < FACEBOOK_PRIVATE_REPLY_WINDOW_MS &&
    facebookCapabilities.some(
      ({ operation, status }) => operation === "comment.privateReply" && status === "available",
    );
  const canModerate = facebookCapabilities.some(
    ({ operation, status }) => operation === "comment.moderate" && status === "available",
  );

  const blocked = options.data ? replyBlockedText(options.data) : undefined;
  // Until the Host answers, Send says why it is off instead of guessing that a reply is allowed.
  const unknownReason =
    options.isError || options.data
      ? undefined
      : t("Checking whether this conversation can take a reply.");
  const resuming = operation?.sendAttempted || Boolean(operation?.facebookDraft);
  const replyOptionsUnavailable = options.isError && !resuming;
  const blockedReason =
    resuming || replyOptionsUnavailable ? undefined : (unknownReason ?? blocked);
  const facts = projectFacts.data ?? [];

  const aiPrerequisite = !thread.projectId
    ? t("Choose the conversation's project first.")
    : facts.length === 0
      ? t("Add verified facts for this project first.")
      : undefined;
  const suggestGate: Pick<ButtonProps, "disabled" | "disabledReason"> = operation
    ? { disabled: true, disabledReason: t("Resolve the pending reply before changing its draft.") }
    : aiPrerequisite
      ? { disabled: true, disabledReason: aiPrerequisite }
      : busy
        ? { disabled: true, disabledReason: t("Working…") }
        : { disabled: false };

  const privateReply = !!draft.facebookPrivateReply;
  const privateBlocked = privateReply && !canPrivateReply && !resuming;
  const sendGate: Pick<ButtonProps, "disabled" | "disabledReason"> =
    operation?.conflict || replyOptionsUnavailable || privateBlocked || !!ready?.reviewReason
      ? { disabled: true }
      : blockedReason && !privateReply
        ? { disabled: true }
        : busy
          ? { disabled: true, disabledReason: busy === "send" ? t("Sending…") : t("Working…") }
          : !hasContent
            ? { disabled: true, disabledReason: t("Write a reply first.") }
            : text.trim() && hasAttachment
              ? {
                  disabled: true,
                  disabledReason: t("Send Instagram attachments separately from text."),
                }
              : { disabled: false };

  const suggest = async () => {
    if (state.snapshot().busy || state.snapshot().operation) return;
    setBusy("suggest");
    setError("");
    setQueued(false);
    try {
      const result = await api.suggest(
        thread.id,
        facts.slice(0, MAX_FACTS).map((fact) => fact.id),
      );
      changeDraft({ ...state.snapshot().draft, text: result.text, factIds: result.factIds });
    } catch {
      setError(t("Could not prepare a suggestion. Try again."));
    } finally {
      setBusy("");
    }
  };

  /** AI text replaces whatever the owner wrote, so a non-empty draft needs an explicit yes. */
  const requestSuggestion = () => {
    if (!text.trim()) {
      void suggest().catch(() => undefined);
      return;
    }
    void confirmation
      .confirm({
        title: t("Replace your draft with an AI suggestion?"),
        message: t("The text in the editor will be replaced."),
        confirmLabel: t("Replace draft"),
        danger: false,
      })
      .then((ok) => {
        if (ok) void suggest().catch(() => undefined);
      })
      .catch(() => undefined);
  };

  const send = async () => {
    const current = state.snapshot();
    if (
      current.busy ||
      !hasContent ||
      (sendGate.disabled && !current.operation?.sendAttempted) ||
      (blockedReason &&
        !privateReply &&
        !current.operation?.facebookDraft &&
        !current.operation?.sendAttempted)
    )
      return;
    setBusy("send");
    setError("");
    setQueued(false);
    let attempt = current.operation;
    try {
      if (!attempt) {
        const selected = draft.instagramAttachment;
        let media: SocialMedia[] | undefined;
        if (selected?.file) {
          const result = await client.uploadInstagramAttachment(
            thread.id,
            selected.kind,
            selected.file,
          );
          media = [{ kind: selected.kind, uploadId: result.uploadId }];
        } else if (selected?.url.trim()) {
          media = [{ kind: selected.kind, url: selected.url.trim() }];
        }
        const input = {
          threadId: thread.id,
          text: draft.text.trim(),
          factIds: draft.factIds,
          ...(draft.instagramPrivateReply ? { instagramPrivateReply: true as const } : {}),
          ...(media ? { media } : {}),
        };
        attempt = createInboxReplyOperation(
          input,
          privateReply ? { action: "facebook.privateReplyDraft", input } : undefined,
        );

        state.update({ operation: attempt, draft });
      }
      await api.sendReply(attempt);
      if (canEditAfterReceipt(attempt.job?.status) || attempt.job?.status === "review") {
        return;
      }
      state.update({ draft: { text: "", factIds: [] }, operation: undefined });
      setQueued(true);
      await invalidate().catch(() => {
        setError(
          t(
            "Reply queued, but the conversation could not refresh. Reload it before sending again.",
          ),
        );
      });
    } catch (cause) {
      if (attempt?.conflict) return;
      setError(
        attempt?.sendAttempted
          ? t(
              "Reply result is unconfirmed. Retry the same reply to check its status; do not send a separate copy.",
            )
          : t("Reply preparation could not finish. Retry the same reply or edit its draft."),
        cause instanceof Error ? redactDiagnosticText(cause.message) : "",
      );
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="inbox-reply">
      {canModerate && <FacebookCommentActions key={thread.id} client={client} thread={thread} />}
      {accountName && (
        <Text size="caption" tone="secondary">
          {thread.kind === "comment" && !privateReply && !draft.instagramPrivateReply
            ? t("Public reply as {p0}", { p0: accountName })
            : t("Private reply from {p0}", { p0: accountName })}
        </Text>
      )}
      {ready && (
        <div className="social-tag-line">
          <Text size="secondary">
            {ready.reviewReason ? redactDiagnosticText(ready.reviewReason) : t("Draft ready")}
          </Text>
          <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => onDismiss?.(ready.id)}>
            {t("Dismiss")}
          </Button>
        </div>
      )}
      {(canPrivateReply || privateReply) && (
        <Checkbox
          label={t("Send private reply")}
          size="secondary"
          checked={privateReply}
          disabled={!!busy || !!operation}
          disabledReason={
            operation
              ? t("This reply was already started. Edit or retry it first.")
              : t("Wait for the current action to finish.")
          }
          onChange={(event) =>
            changeDraft({ ...draft, facebookPrivateReply: event.target.checked })
          }
        />
      )}
      {options.data?.instagram?.privateReply || draft.instagramPrivateReply ? (
        <Checkbox
          size="secondary"
          label={t("Send privately on Instagram")}
          checked={!!draft.instagramPrivateReply}
          disabled={!!busy || !!operation}
          disabledReason={
            operation
              ? t("This reply was already started. Edit or retry it first.")
              : t("Wait for the current action to finish.")
          }
          onChange={(event) =>
            changeDraft({
              ...draft,
              instagramPrivateReply: event.target.checked ? true : undefined,
            })
          }
        />
      ) : null}
      {options.data?.instagram?.attachment || attachment ? (
        <Disclosure
          variant="plain"
          summary={attachment?.file?.name || attachment?.url || t("Instagram attachment")}
        >
          <div className="social-tag-line">
            <Select
              label={t("Instagram attachment")}
              disabled={!!busy || !!operation}
              value={attachment?.kind ?? ""}
              options={[
                { value: "", label: t("None") },
                { value: "image", label: t("Image") },
                { value: "video", label: t("Video") },
                { value: "audio", label: t("Audio") },
                { value: "document", label: t("PDF") },
              ]}
              onValueChange={(kind) =>
                changeDraft({
                  ...draft,
                  instagramAttachment: isInstagramDirectMediaKind(kind)
                    ? { kind, url: attachment?.url ?? "" }
                    : undefined,
                })
              }
            />
            {attachment ? (
              <TextField
                label={t("Instagram attachment URL")}
                type="url"
                value={attachment.url}
                disabled={!!busy || !!operation}
                onChange={(event) =>
                  changeDraft({
                    ...draft,
                    instagramAttachment: { kind: attachment.kind, url: event.target.value },
                  })
                }
              />
            ) : null}
            {attachment && (options.data?.instagram?.localAttachment || attachment.file) ? (
              <FileField
                label={t("Local file")}
                accept={INSTAGRAM_DIRECT_FILE_ACCEPT[attachment.kind]}
                disabled={!!busy || !!operation}
                hint={attachment.file?.name}
                onFiles={([file]) =>
                  changeDraft({
                    ...draft,
                    instagramAttachment: { kind: attachment.kind, url: "", file },
                  })
                }
              />
            ) : null}
            {attachment && !options.data?.instagram?.localAttachment && !attachment.file ? (
              <InlineMessage tone="info" live="off">
                {t("Local files require a public HTTPS media origin on this Host.")}
              </InlineMessage>
            ) : null}
          </div>
        </Disclosure>
      ) : null}
      {privateBlocked && (
        <InlineMessage tone="warning">
          {t("Private replies are no longer available.")}
        </InlineMessage>
      )}
      {blockedReason && !privateReply && <InlineMessage tone="info">{blockedReason}</InlineMessage>}
      <PromptField
        ref={editor}
        label={t("Reply")}
        minRows={3}
        maxRows={10}
        value={text}
        disabled={
          (!!blocked && !canPrivateReply && !ready?.reviewReason && !text) ||
          busy !== "" ||
          !!operation
        }
        placeholder={t("Write a reply")}
        onChange={(event) => {
          changeDraft({ ...draft, text: event.target.value, factIds: [] });
        }}
        toolbarTrailing={
          <>
            <Button
              variant="ghost"
              size="sm"
              startIcon={<WandSparkles className="icon-sm" strokeWidth={1.5} />}
              onClick={requestSuggestion}
              loading={busy === "suggest"}
              loadingLabel={t("Generating…")}
              {...suggestGate}
            >
              {t("Fill with AI")}
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() =>
                ready
                  ? void review.open({
                      draft: ready,
                      recipient,
                      platform,
                      onEdit: () => requestAnimationFrame(() => editor.current?.focus()),
                      accountName: accountName ?? t("Unknown account"),
                    })
                  : void send().catch(() => undefined)
              }
              aria-label={
                ready && !ready.reviewReason
                  ? t("Review · {p0}", {
                      p0: [
                        accountName ?? t("Unknown account"),
                        recipient ?? t("Unknown recipient"),
                      ].join(" · "),
                    })
                  : undefined
              }
              loading={busy === "send"}
              loadingLabel={uploading ? t("Uploading…") : t("Sending…")}
              {...sendGate}
            >
              {ready && !ready.reviewReason
                ? t("Review")
                : operation && !busy
                  ? receipt?.status === "review"
                    ? t("Check reply status")
                    : t("Retry same reply")
                  : privateReply || draft.instagramPrivateReply
                    ? t("Send privately")
                    : t("Send")}
            </Button>
          </>
        }
      />
      {replyOptionsUnavailable ? (
        <InlineError
          retry={{
            pending: options.isFetching,
            onRetry: () => {
              void options.refetch().catch(() => undefined);
            },
          }}
        >
          {t("Could not load reply options.")}
        </InlineError>
      ) : null}
      {operation?.conflict ? (
        <InlineError
          action={
            onNavigate
              ? {
                  label:
                    operation.conflict.status === "cancelled" ||
                    operation.conflict.status === "failed"
                      ? t("Activity history")
                      : t("View other reply"),
                  onClick: () =>
                    onNavigate("overview", {
                      view: "activity",
                      jobId: operation.conflict?.id,
                      projectId: thread.projectId,
                    }),
                }
              : undefined
          }
        >
          {operation.conflict.status === "cancelled"
            ? t("Reply cancelled.")
            : operation.conflict.status === "failed"
              ? t("Reply failed.")
              : t("Another reply was sent for this message. Your text was kept.")}
        </InlineError>
      ) : null}
      {summary ? <InlineError details={errorDetail || undefined}>{summary}</InlineError> : null}
      {!summary && (terminalReceipt || receipt?.status === "review") ? (
        <InlineError
          details={receipt?.error ? redactDiagnosticText(receipt.error) : undefined}
          action={
            onNavigate
              ? {
                  label: t("Activity history"),
                  onClick: () =>
                    onNavigate("overview", {
                      view: "activity",
                      jobId: receipt?.id,
                      projectId: thread.projectId,
                    }),
                }
              : undefined
          }
        >
          {receipt?.status === "failed"
            ? t("Reply failed.")
            : receipt?.status === "cancelled"
              ? t("Reply cancelled.")
              : t("Reply requires review in Activity. Its original draft has been kept.")}
        </InlineError>
      ) : null}
      {operation && (!operation.sendAttempted || terminalReceipt || operation.conflict) && !busy ? (
        <Button
          variant="link"
          layout="text"
          onClick={() => {
            const current = state.snapshot();
            if (current.busy || current.operation !== operation) return;
            if (!operation.sendAttempted || operation.conflict) {
              state.update({ operation: undefined, error: "", errorDetail: "" });
              return;
            }
            setBusy("send");
            void api
              .sendReply(operation)
              .then(() => {
                if (canEditAfterReceipt(operation.job?.status)) {
                  state.update({ operation: undefined, error: "", errorDetail: "" });
                } else if (operation.queued) {
                  state.update({
                    draft: { text: "", factIds: [] },
                    operation: undefined,
                    queued: true,
                  });
                  return invalidate();
                }
              })
              .catch((cause: unknown) => {
                setError(
                  t("The activity could not be read. Try again."),
                  cause instanceof Error ? redactDiagnosticText(cause.message) : "",
                );
              })
              .finally(() => setBusy(""));
          }}
        >
          {t("Edit reply")}
        </Button>
      ) : null}
      {queued ? <InlineMessage tone="success">{t("Reply queued.")}</InlineMessage> : null}
      {review.dialog}
      {confirmation.dialog}
    </div>
  );
}
