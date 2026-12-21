import { Text } from "../../../shared/ui/Text";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { useState } from "react";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { t } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { InlineError } from "../../../shared/ui/InlineError";
import { Timeline } from "../../../shared/ui/Timeline";
import { Star } from "../../../shared/ui/icons";
import { Switch } from "../../../shared/ui/Switch";
import { bookmarkServerActivity, type ServerRecord } from "../model/serverInventory";

/** Metadata only. Never receives or stores terminal command/output contents. */
export function ServerActivity({
  server,
  expanded = false,
}: {
  server: ServerRecord;
  expanded?: boolean;
}) {
  const [pending, setPending] = useState<string>();
  const [failed, setFailed] = useState(false);
  const activity = server.metadata.activity ?? [];
  const [bookmarkedOnly, setBookmarkedOnly] = useState(false);
  const visibleActivity = activity.filter((event) => !bookmarkedOnly || event.bookmarked);
  const title = (
    <>
      {t("Connection activity")} ({activity.length})
    </>
  );
  const content = (
    <>
      {activity.some((event) => event.bookmarked) || bookmarkedOnly ? (
        <div className="my-3">
          <Switch
            label={t("Bookmarked only")}
            checked={bookmarkedOnly}
            onCheckedChange={setBookmarkedOnly}
          />
        </div>
      ) : null}
      <Text as="p" size="inherit" tone="muted" className="mbs-2">
        {t("Launch metadata only. Terminal contents are not recorded.")}
      </Text>
      {failed ? (
        <InlineError className="mbs-2">{t("Couldn’t update activity bookmark.")}</InlineError>
      ) : null}
      {!visibleActivity.length ? (
        <EmptyState
          size="inline"
          kind={bookmarkedOnly ? "filtered" : undefined}
          description={
            bookmarkedOnly ? t("No bookmarked activity.") : t("No connection activity yet.")
          }
          onReset={bookmarkedOnly ? () => setBookmarkedOnly(false) : undefined}
        />
      ) : (
        <Timeline
          label={t("Connection activity")}
          maxHeight="20rem"
          events={visibleActivity.map((event) => ({
            id: event.id,
            at: event.at,
            title: t("Terminal opened"),
            actions: (
              <Button
                variant="ghost"
                iconOnly
                pressed={event.bookmarked}
                label={event.bookmarked ? t("Remove bookmark") : t("Bookmark")}
                disabled={pending != null}
                disabledReason={
                  pending != null && pending !== event.id
                    ? t("Wait for the current action to finish.")
                    : undefined
                }
                loading={pending === event.id}
                onClick={async () => {
                  if (pending != null) return;
                  setPending(event.id);
                  setFailed(false);
                  try {
                    await bookmarkServerActivity(server.id, event.id, !event.bookmarked);
                  } catch {
                    setFailed(true);
                  } finally {
                    setPending(undefined);
                  }
                }}
              >
                <Star className="icon-sm" />
              </Button>
            ),
          }))}
        />
      )}
    </>
  );
  return expanded ? (
    <Text as="section" size="caption" tone="inherit">
      <SectionLabel as="h3">{title}</SectionLabel>
      {content}
    </Text>
  ) : (
    <Disclosure size="sm" textSize="caption" summary={title}>
      <Text as="div" size="caption" tone="inherit">
        {content}
      </Text>
    </Disclosure>
  );
}
