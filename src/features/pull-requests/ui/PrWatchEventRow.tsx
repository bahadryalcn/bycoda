import { useFormat, useT } from "../../../shared/i18n";
import type { PullRequestWakeNotification } from "../../../shared/model/host-contracts/pull-requests";
import { Button } from "../../../shared/ui/Button";
import { ClampText } from "../../../shared/ui/ClampText";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { Eye, PanelRight } from "../../../shared/ui/icons";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { Timestamp } from "../../../shared/ui/Timestamp";
import { watchSummaryText, watchWakeFailed } from "../model/watchSummary";

/**
 * A pull request watch wake in the transcript: one step row per watched pull request (eye,
 * summary, time) with an action that opens the pull request beside the conversation. The first
 * row folds out the message the agent received.
 */
export function PrWatchEventRow({
  notifications,
  text,
  at,
  onOpen,
}: {
  notifications: readonly PullRequestWakeNotification[];
  /** What the agent received; shown on request. */
  text: string;
  /** When the wake arrived. */
  at?: number;
  onOpen: (notification: PullRequestWakeNotification) => void;
}) {
  const t = useT();
  const { formatNumber } = useFormat();
  const body = text.trim();
  return (
    <div data-pr-watch-event className="flex min-w-0 flex-col font-sans">
      {notifications.map((notification, index) => {
        const summary = watchSummaryText(notification, t, formatNumber);
        const collapsible = index === 0 && !!body;
        return (
          <Disclosure
            key={notification.linkId}
            variant="step"
            chevron="end"
            tone="secondary"
            collapsible={collapsible}
            data-pr-watch-row={notification.ref.number}
            summary={
              <span className="flex min-w-0 flex-1 items-center gap-2">
                <Eye className="icon-sm shrink-0" tone="muted" aria-hidden />
                <Text
                  size="inherit"
                  weight="medium"
                  tone={watchWakeFailed(notification) ? "danger" : "primary"}
                  truncate
                  className="min-w-0"
                  data-pr-watch-summary
                >
                  {summary}
                </Text>
                {at !== undefined && index === 0 ? (
                  <Timestamp
                    value={at}
                    format="time"
                    size="caption"
                    tone="muted"
                    className="ms-auto shrink-0 tabular-nums"
                  />
                ) : null}
              </span>
            }
            summaryActions={
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                label={t("Open pull request #{p1} in {p2}{p3}", {
                  p1: notification.ref.number,
                  p2: notification.ref.repo,
                  p3: "",
                })}
                data-pr-watch-open={notification.ref.number}
                onClick={() => onOpen(notification)}
              >
                <PanelRight className="icon-sm" />
              </Button>
            }
          >
            {collapsible ? (
              <ClampText
                as="div"
                lines={8}
                size="caption"
                tone="secondary"
                {...surfaceAttributes(
                  { frame: "pane", edge: "left" },
                  "ms-1.5 ps-4 whitespace-pre-wrap [overflow-wrap:anywhere]",
                )}
              >
                {body}
              </ClampText>
            ) : null}
          </Disclosure>
        );
      })}
    </div>
  );
}
