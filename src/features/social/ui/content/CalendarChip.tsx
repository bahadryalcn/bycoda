import type { DragEvent } from "react";
import { formatDate, t } from "../../../../shared/i18n";
import {
  ActionHost,
  actionDragAttributes,
  InlineMoreAction,
} from "../../../../shared/ui/ActionHost";
import { Badge, type BadgeTone } from "../../../../shared/ui/Badge";
import { Button } from "../../../../shared/ui/Button";
import { ClampText } from "../../../../shared/ui/ClampText";
import { usePointContextMenu, type ContextMenuItem } from "../../../../shared/ui/ContextMenu";
import { Clock, Copy, Eye } from "../../../../shared/ui/icons";
import { surfaceAttributes } from "../../../../shared/ui/Surface";
import { Text } from "../../../../shared/ui/Text";
import type { CalendarOccurrence } from "../../model/publishingKit";
import { PlatformIcon } from "../common/PlatformIcon";
import { isMovable, type CalendarEntry } from "./calendarModel";
import { sentCount, ContentStateDot, contentStateLabel, contentStateTone } from "./ContentStatus";
import { fixedTimeReason } from "./postMoves";

export type CalendarChipActions = {
  onOpen: (entry: CalendarEntry) => void;
  onChangeTime?: (entry: CalendarEntry) => void;
  onDuplicate?: (campaignId: string) => void;
};

function occurrenceState(status: CalendarOccurrence["status"]): {
  label: string;
  tone: BadgeTone;
} {
  switch (status) {
    case "planned":
      return { label: t("Planned"), tone: "info" };
    case "generating":
      return { label: t("Generating…"), tone: "accent" };
    case "review":
      return { label: t("Needs review"), tone: "warning" };
    case "ready":
      return { label: t("Ready"), tone: "success" };
    case "paused":
      return { label: t("Paused"), tone: "warning" };
    case "failed":
      return { label: t("Failed"), tone: "danger" };
  }
}

/** Posts with jobs are filled; a draft is dashed and a program post is outlined, each with its word. */
function look(entry: CalendarEntry) {
  if (entry.kind === "post") return { ground: "var(--ui-fill-subtle)", frame: {} };
  return {
    ground: undefined,
    frame:
      entry.kind === "draft"
        ? ({ frame: "card", borderStyle: "dashed" } as const)
        : ({ frame: "card" } as const),
  };
}

/** One post on the calendar with its menu. Dragging is a shortcut for "Change time" in that menu. */
export function CalendarChip({
  entry,
  view,
  dragging,
  onDragStart,
  onDragEnd,
  onOpen,
  onChangeTime,
  onDuplicate,
}: CalendarChipActions & {
  entry: CalendarEntry;
  view: "week" | "month";
  dragging: boolean;
  onDragStart: () => void;
  onDragEnd: () => void;
}) {
  const movable = !!onChangeTime && isMovable(entry);
  const fixedReason = onChangeTime && entry.fixed && fixedTimeReason(entry.fixed);
  const text = entry.text.trim() || t("Media post");
  const title = entry.title?.trim();
  const sent =
    entry.kind === "post" ? sentCount(entry.sent ?? 0, entry.accountIds.length) : undefined;
  const items: ContextMenuItem[] = [
    {
      kind: "item",
      id: "open",
      label: entry.kind === "occurrence" ? t("Review repeating post") : t("Open"),
      icon: <Eye className="icon-sm" aria-hidden />,
    },
    ...(movable || fixedReason
      ? [
          {
            kind: "item" as const,
            id: "time",
            label: t("Change time"),
            icon: <Clock className="icon-sm" aria-hidden />,
            ...(fixedReason ? { disabled: true, description: fixedReason } : {}),
          },
        ]
      : []),
    ...(onDuplicate && entry.kind !== "occurrence"
      ? [
          {
            kind: "item" as const,
            id: "duplicate",
            label: t("Duplicate"),
            icon: <Copy className="icon-sm" aria-hidden />,
          },
        ]
      : []),
  ];
  const label = t("Actions for {p0}", { p0: text });
  const menu = usePointContextMenu({
    items,
    ariaLabel: label,
    onPick: (id) => {
      if (id === "open") onOpen(entry);
      else if (id === "time") onChangeTime?.(entry);
      else if (id === "duplicate" && entry.kind !== "occurrence") onDuplicate?.(entry.campaignId);
    },
  });
  const drag = movable ? actionDragAttributes({ dragging }, "content-chip-host") : undefined;
  const { ground, frame } = look(entry);
  const badge =
    entry.kind === "occurrence"
      ? occurrenceState(entry.status)
      : entry.kind === "draft"
        ? { label: contentStateLabel(entry.status), tone: contentStateTone(entry.status) }
        : undefined;
  return (
    <ActionHost
      ground={ground}
      interactionOpen={!!menu.menu}
      {...drag}
      {...surfaceAttributes(
        { radius: "control", ...frame },
        drag?.className ?? "content-chip-host",
      )}
      {...menu.trigger}
      data-kind={entry.kind}
      aria-busy={entry.pending || undefined}
      draggable={movable || undefined}
      onDragStart={
        movable
          ? (event: DragEvent) => {
              onDragStart();
              event.dataTransfer?.setData("text/plain", entry.id);
              if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
            }
          : undefined
      }
      onDragEnd={movable ? onDragEnd : undefined}
    >
      <Button
        variant="item"
        layout="stacked"
        fullWidth
        align="start"
        size="sm"
        className="content-entry"
        data-action-primary=""
        data-post-id={entry.id}
        onClick={() => onOpen(entry)}
      >
        <span className="content-chip">
          <Text size="inherit" tone="secondary" className="content-chip-head">
            {entry.platforms.length ? (
              <span className="content-chip-platforms">
                {entry.platforms.map((platform) => (
                  <PlatformIcon key={platform} platform={platform} className="icon-xs" />
                ))}
              </span>
            ) : null}
            <Text size="caption" tone="secondary" leading="inherit" className="content-entry-time">
              {formatDate(entry.at, { hour: "2-digit", minute: "2-digit" })}
            </Text>
            {entry.kind === "post" && entry.late ? (
              <Badge size="xs" tone="warning">
                {t("Late")}
              </Badge>
            ) : entry.kind === "post" ? (
              <ContentStateDot state={sent ? "partial" : entry.status} late={entry.late} />
            ) : badge ? (
              <Badge size="xs" tone={badge.tone} truncate>
                {badge.label}
              </Badge>
            ) : null}
          </Text>
          {entry.kind === "post" &&
          (sent || entry.status === "review" || entry.status === "failed") ? (
            <Text size="caption" tone={entry.status === "failed" ? "danger" : "secondary"}>
              {[
                sent,
                entry.status === "failed" || entry.status === "review"
                  ? contentStateLabel(entry.status)
                  : undefined,
              ]
                .filter(Boolean)
                .join(" · ")}
            </Text>
          ) : null}
          {title && title !== text ? (
            <Text size="caption" weight="medium" truncate>
              {title}
            </Text>
          ) : null}
          {entry.thumbnailUrl ? (
            <span
              {...surfaceAttributes({ radius: "sm", variant: "inset" }, "content-entry-thumb-wrap")}
            >
              <img src={entry.thumbnailUrl} alt="" className="content-entry-thumb" loading="lazy" />
            </span>
          ) : null}
          <ClampText
            as="span"
            dir="auto"
            lines={view === "month" || title ? 1 : 2}
            expandable={false}
            size="caption"
            tone={title ? "secondary" : "primary"}
            leading="inherit"
            className="content-entry-text"
          >
            {text}
          </ClampText>
        </span>
      </Button>
      <InlineMoreAction
        className="content-chip-menu"
        label={label}
        expanded={!!menu.menu}
        onOpen={menu.openAt}
      />
      {menu.menu}
    </ActionHost>
  );
}
