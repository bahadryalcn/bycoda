import { redactDiagnosticText } from "@bycoda/account-contracts";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { t } from "../../../../shared/i18n";
import { InlineError } from "../../../../shared/ui/InlineError";
import { SectionLabel } from "../../../../shared/ui/SectionLabel";
import { Surface } from "../../../../shared/ui/Surface";
import { Text } from "../../../../shared/ui/Text";
import type { SocialJob } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { socialQueryScope } from "../../model/socialQuery";
import { useSocialPending } from "../../hooks/useSocialPending";
import { DeliveryState } from "./DeliveryState";
import { firstCommentJob } from "./postDelivery";
import { kitErrorText } from "./useContentKit";

const REFRESH_MS = 30_000;

function waitingText(parent: SocialJob | undefined, loading: boolean, failed: boolean): string {
  if (parent?.status === "failed" || parent?.status === "cancelled")
    return t("Not sent, because the post was not published.");
  if (parent?.status !== "succeeded") return t("Added after the post is published.");
  if (loading) return t("Loading…");
  return failed ? t("Could not load its delivery state.") : t("Not sent.");
}

/**
 * The comment the account adds under its own post, and whether it went out. The comment's job is
 * not a post, so the calendar does not load it: it is read by its post once that one is out.
 */
export function InspectorFirstComment({
  client,
  text,
  parent,
  jobs,
  offline,
  onChanged,
}: {
  client: SocialClient;
  text: string;
  /** The job that publishes the post. */
  parent?: SocialJob;
  /** Loaded jobs, which may already hold the comment's job. */
  jobs: SocialJob[];
  offline: boolean;
  onChanged: () => void;
}) {
  const pending = useSocialPending();
  const [retryError, setRetryError] = useState<string>();
  const loaded = firstCommentJob(jobs, parent);
  const read = useQuery({
    queryKey: [...socialQueryScope(client), "content", "first-comment", parent?.id],
    queryFn: async () => {
      const { snapshot } = await client.sectionSnapshot({
        section: "campaigns",
        limit: 1,
        filters: { jobs: { firstCommentOf: parent!.id } },
      });
      return firstCommentJob(snapshot?.jobs ?? [], parent) ?? null;
    },
    enabled: !loaded && parent?.status === "succeeded",
    refetchInterval: REFRESH_MS,
  });
  const job = loaded ?? read.data ?? undefined;
  const retry = (id: string) =>
    void pending
      .run("first-comment.retry", async () => {
        setRetryError(undefined);
        await client.request("jobs.retry", { id });
        onChanged();
        if (!loaded) await read.refetch();
      })
      .catch((cause: unknown) => setRetryError(kitErrorText(cause)));
  return (
    <Surface variant="card" padding="md" as="section" className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <SectionLabel as="h3">{t("First comment")}</SectionLabel>
        <span className="inline-flex min-w-0 items-center gap-1.5">
          {job ? (
            <DeliveryState
              size="caption"
              state={
                job.status === "review" && job.reviewReason === "needs_human"
                  ? "needs_human"
                  : job.status
              }
            />
          ) : (
            <Text size="caption" tone="secondary">
              {waitingText(parent, read.isLoading, read.isError)}
            </Text>
          )}
        </span>
      </div>
      <Text as="p" size="secondary" className="content-preview-text">
        {text}
      </Text>
      {job && (job.error || job.status === "failed") ? (
        <InlineError
          live="off"
          details={job.error ? redactDiagnosticText(job.error) : undefined}
          retry={
            // Only a definite failure: a comment that may have gone out must not be sent twice.
            job.status === "failed" && !offline
              ? {
                  label: t("Retry comment"),
                  onRetry: () => retry(job.id),
                  pending: pending.any,
                }
              : undefined
          }
        >
          {t("The first comment was not sent.")}
        </InlineError>
      ) : null}
      {retryError ? (
        <InlineError details={retryError}>{t("Could not retry the first comment.")}</InlineError>
      ) : null}
    </Surface>
  );
}
