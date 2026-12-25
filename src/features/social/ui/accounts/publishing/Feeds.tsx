import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { formatNumber, t } from "../../../../../shared/i18n";
import { Button } from "../../../../../shared/ui/Button";
import { useConfirm } from "../../../../../shared/ui/ConfirmDialog";
import { InlineError, InlineMessage } from "../../../../../shared/ui/InlineError";
import { RefreshCw } from "../../../../../shared/ui/icons";
import { Row } from "../../../../../shared/ui/settings";
import { StatusDot } from "../../../../../shared/ui/StatusDot";
import { Timestamp } from "../../../../../shared/ui/Timestamp";
import type { FeedCheckResult, SocialFeed } from "../../../model/publishingKit";
import { invalidateKit } from "../../common/kitCache";
import { RecordActions } from "../../common/RecordControls";
import { kitKey } from "../../content/useContentKit";
import { useAccountWrite } from "../useAccountWrite";
import type { KitSettingsProps } from "./AccountSets";
import { FeedDialog } from "./FeedDialog";
import { KitGroup } from "./KitGroup";

function checkedText(created: number): string {
  return created === 0
    ? t("No new items.")
    : created === 1
      ? t("{p0} new draft.", { p0: formatNumber(created) })
      : t("{p0} new drafts.", { p0: formatNumber(created) });
}

/** RSS and Atom feeds whose new items become drafts for review. A feed never publishes. */
export function Feeds({
  id,
  client,
  accounts,
  projects,
  projectId,
  disabledReason,
}: KitSettingsProps & { id: string }) {
  const cache = useQueryClient();
  const feeds = useQuery({
    queryKey: kitKey(client, "feeds.list", projectId),
    queryFn: () => client.request<SocialFeed[]>("feeds.list", projectId ? { projectId } : {}),
  });
  const [editing, setEditing] = useState<SocialFeed | "new">();
  const [checked, setChecked] = useState<{ id: string; created: number }>();
  const { failureTitle, details, is, write } = useAccountWrite(t("The feed could not be checked."));
  const [checkId, setCheckId] = useState<string>();
  const confirmation = useConfirm();
  const checking = !!checkId && is(checkId);
  const lockedReason =
    disabledReason ?? (checking ? t("Wait for the current change to finish.") : undefined);

  const check = (feed: SocialFeed) => {
    setCheckId(feed.id);
    setChecked(undefined);
    void write(feed.id, () => client.request<FeedCheckResult>("feeds.check", { id: feed.id }))
      .then((result) => {
        if (!result) return;
        // A failed read is stored on the feed and shows in its row.
        if (!result.feed.lastError) setChecked({ id: feed.id, created: result.created });
        invalidateKit(cache, client);
      })
      .catch(() => undefined);
  };
  const remove = (feed: SocialFeed) =>
    void confirmation
      .confirm({
        title: t("Delete the feed {p0}?", { p0: feed.name }),
        message: t("It is no longer checked. Drafts it already created stay."),
        confirmLabel: t("Delete"),
        onConfirm: async () => {
          await client.request("feeds.delete", { id: feed.id });
          invalidateKit(cache, client);
        },
      })
      .catch(() => undefined);

  return (
    <>
      <KitGroup
        id={id}
        title={t("Feeds")}
        description={t("New items become drafts. They are never published automatically.")}
        descriptionVisible
        info={t(
          "A feed is checked about every 30 minutes. Items that are already in it when you turn it on do not become drafts.",
        )}
        addLabel={t("Add feed")}
        onAdd={() => setEditing("new")}
        disabledReason={disabledReason}
        query={feeds}
        failureTitle={t("Could not load the feeds.")}
        empty={t("No feeds yet.")}
      >
        {(feed) => (
          <Row
            key={feed.id}
            label={feed.name}
            description={feed.url}
            scope={
              <span className="inline-flex min-w-0 flex-wrap items-center gap-(--space-2)">
                <span className="inline-flex items-center gap-(--space-1)">
                  <StatusDot
                    tone={feed.lastError ? "warning" : feed.enabled ? "success" : "muted"}
                  />
                  {feed.enabled ? t("On") : t("Off")}
                </span>
                {feed.lastCheckedAt ? (
                  <Timestamp
                    value={feed.lastCheckedAt}
                    format="relative"
                    prefix={t("Last checked")}
                  />
                ) : (
                  <span>{t("Not checked yet")}</span>
                )}
                <span>{t("Drafts: {p0}", { p0: formatNumber(feed.createdDrafts) })}</span>
              </span>
            }
            feedback={
              checkId === feed.id && failureTitle ? (
                <InlineError details={details}>{failureTitle}</InlineError>
              ) : feed.lastError ? (
                <InlineError live="off" details={feed.lastError}>
                  {t("The last check failed.")}
                </InlineError>
              ) : checked?.id === feed.id ? (
                <InlineMessage tone="success">{checkedText(checked.created)}</InlineMessage>
              ) : null
            }
          >
            <Button
              variant="ghost"
              size="sm"
              startIcon={<RefreshCw className="icon-sm" aria-hidden />}
              aria-label={t("Check {p0} now", { p0: feed.name })}
              loading={is(feed.id)}
              disabled={!!lockedReason}
              disabledReason={lockedReason}
              onClick={() => check(feed)}
            >
              {t("Check now")}
            </Button>
            <RecordActions
              name={feed.name}
              disabledReason={lockedReason}
              onEdit={() => setEditing(feed)}
              onDelete={() => remove(feed)}
            />
          </Row>
        )}
      </KitGroup>
      {editing ? (
        <FeedDialog
          client={client}
          accounts={accounts}
          projects={projects}
          projectId={projectId}
          disabledReason={disabledReason}
          feed={editing === "new" ? undefined : editing}
          onClose={() => setEditing(undefined)}
        />
      ) : null}
      {confirmation.dialog}
    </>
  );
}
