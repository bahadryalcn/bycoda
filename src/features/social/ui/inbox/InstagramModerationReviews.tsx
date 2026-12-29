import { useState } from "react";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { useConfirm } from "../../../../shared/ui/ConfirmDialog";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { Text } from "../../../../shared/ui/Text";
import type {
  InstagramModerationAction,
  InstagramModerationRequest,
  InstagramModerationReview,
} from "../../model/instagramModeration";
import type { SocialClient } from "../../model/socialClient";
import { useAccountWrite } from "../accounts/useAccountWrite";

const actionLabel = (action: InstagramModerationAction) => {
  switch (action) {
    case "hide":
      return t("Hide Instagram comment");
    case "unhide":
      return t("Unhide Instagram comment");
    case "delete":
      return t("Delete Instagram comment");
  }
};

type Page = { requests: InstagramModerationReview[]; next?: string; revision?: number };

export function readInstagramDecisions(
  client: SocialClient,
  target: string | { accountId: string },
  before?: string,
) {
  return client.request<Page>("instagram.comments.requests.list", {
    ...(typeof target === "string" ? { threadId: target } : target),
    ...(before ? { before } : {}),
  });
}

export function InstagramModerationReviews({
  client,
  threadId,
  selected,
  onDone,
}: {
  client: SocialClient;
  threadId: string;
  selected?: InstagramModerationReview;
  onDone?: () => void;
}) {
  const [page, setPage] = useState<Page | undefined>(
    selected ? { requests: [selected] } : undefined,
  );
  const confirmation = useConfirm();
  const { write, is, failureTitle, details } = useAccountWrite(
    t("Instagram could not complete this action."),
  );
  const load = async (before?: string) => {
    const current = await readInstagramDecisions(client, threadId, before);
    setPage((previous) =>
      before && previous
        ? { ...current, requests: [...previous.requests, ...current.requests] }
        : current,
    );
  };
  const read = (before?: string) => {
    void write(before ? "read:more" : "read", () => load(before)).catch(() => undefined);
  };
  const decide = (review: InstagramModerationReview, decision: "approve" | "dismiss") => {
    const { commentText, ...request } = review;
    if (decision === "approve" && commentText === undefined) return;
    const approved =
      decision === "approve" && request.action === "delete"
        ? confirmation.confirm({
            title: actionLabel(request.action),
            message: commentText,
            confirmLabel: t("Approve"),
            danger: true,
          })
        : Promise.resolve(true);
    void approved
      .then((ok) => {
        if (!ok) return;
        return write(request.id, async () => {
          const result = await client.request<InstagramModerationRequest>(
            "instagram.comments.requests.decide",
            {
              id: request.id,
              reviewed: request,
              decision,
            },
          );
          if (result.status === "uncertain") {
            setPage(
              (current) =>
                current && {
                  ...current,
                  requests: current.requests.map((item) =>
                    item.id === result.id ? { ...item, status: result.status } : item,
                  ),
                },
            );
          }
          if (selected) {
            if (result.status !== "uncertain") onDone?.();
            return;
          }
          await load();
        });
      })
      .catch(() => undefined);
  };
  return (
    <>
      {!selected ? (
        <Button
          variant="secondary"
          size="sm"
          disabled={is("read:more")}
          disabledReason={t("Wait for the current operation to finish")}
          loading={is("read")}
          onClick={() => read()}
        >
          {t("Review Instagram moderation requests")}
        </Button>
      ) : null}
      {page?.requests.length === 0 ? (
        <Text size="caption" tone="muted">
          {t("No Instagram moderation requests.")}
        </Text>
      ) : null}
      {page?.requests.length ? (
        <ul>
          {page.requests.map((request) => (
            <li key={request.id}>
              <Text as="p">{actionLabel(request.action)}</Text>
              {request.commentText !== undefined ? (
                <Text as="p" tone="secondary" className="whitespace-pre-wrap wrap-anywhere">
                  {request.commentText}
                </Text>
              ) : null}
              {request.status === "pending" ? (
                <div className="social-tag-line">
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={is(request.id)}
                    disabled={request.commentText === undefined}
                    disabledReason={t("The comment is unavailable, so it cannot be approved.")}
                    onClick={() => decide(request, "approve")}
                  >
                    {t("Approve")}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={is(request.id)}
                    disabledReason={t("Wait for the current action to finish.")}
                    onClick={() => decide(request, "dismiss")}
                  >
                    {t("Dismiss")}
                  </Button>
                </div>
              ) : (
                <InlineMessage tone="warning">
                  {request.status === "attempting"
                    ? t("Instagram moderation is awaiting a result.")
                    : t(
                        "Instagram moderation outcome is uncertain. Check the comment in Instagram.",
                      )}
                </InlineMessage>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {page?.next ? (
        <Button
          variant="ghost"
          size="sm"
          disabled={is("read")}
          disabledReason={t("Wait for the current operation to finish")}
          loading={is("read:more")}
          onClick={() => read(page.next)}
        >
          {t("Load more")}
        </Button>
      ) : null}
      {failureTitle ? <InlineError details={details}>{failureTitle}</InlineError> : null}
      {confirmation.dialog}
    </>
  );
}
