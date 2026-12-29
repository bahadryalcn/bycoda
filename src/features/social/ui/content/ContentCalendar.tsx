import { useLayoutEffect, useRef, useState } from "react";
import { surfaceAttributes } from "../../../../shared/ui/Surface";
import { SkeletonBar } from "../../../../shared/ui/Skeleton";
import { Text } from "../../../../shared/ui/Text";
import { formatDate, t } from "../../../../shared/i18n";
import { useMinuteNow } from "../../../../shared/hooks/useMinuteNow";
import { actionDragAttributes } from "../../../../shared/ui/ActionHost";
import { Button } from "../../../../shared/ui/Button";
import { Plus } from "../../../../shared/ui/icons";
import { CalendarChip, type CalendarChipActions } from "./CalendarChip";
import {
  dayKey,
  entriesByDay,
  isMovable,
  isToday,
  monthCells,
  splitMonthEntries,
  startOfDay,
  weekDays,
  type CalendarEntry,
} from "./calendarModel";

export type ContentCalendarProps = {
  view: "week" | "month";
  anchor: number;
} & (
  | ({
      loading: true;
      entries?: never;
      onPickDay?: never;
      onMoveToDay?: never;
    } & Partial<Record<keyof CalendarChipActions, never>>)
  | ({
      loading?: false;
      entries: CalendarEntry[];
      onPickDay: (day: number) => void;
      onMoveToDay?: (entry: CalendarEntry, day: number) => void;
    } & CalendarChipActions)
);

const MAX_MONTH_ENTRIES = 3;

function toggleDay(current: Set<string>, key: string): Set<string> {
  const next = new Set(current);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

/** Week or month grid of planned, sent and failed posts. A day opens the editor on that day. */
export function ContentCalendar({
  view,
  anchor,
  loading,
  entries,
  onPickDay,
  onOpen,
  onChangeTime,
  onDuplicate,
  onMoveToDay,
}: ContentCalendarProps) {
  const [expandedDays, setExpandedDays] = useState<Set<string>>(() => new Set());
  const [draggingId, setDraggingId] = useState<string>();
  const [dropDayKey, setDropDayKey] = useState<string>();
  const days = view === "week" ? weekDays(anchor) : monthCells(anchor);
  const shownEntries = entries ?? [];
  const byDay = entriesByDay(shownEntries);
  // Minute-floored clock: "today" moves to the new day at local midnight while the calendar stays open.
  const now = useMinuteNow();
  const month = new Date(anchor).getMonth();
  const grid = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Sync the stacked calendar scroll position with the selected date without moving the workbench.
  useLayoutEffect(
    function revealSelectedDay() {
      const list = grid.current;
      const day = list?.querySelector<HTMLElement>("[data-anchor]");
      if (!list || !day || loading || list.scrollHeight <= list.clientHeight) return;
      list.scrollTop =
        day.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
    },
    [anchor, view, loading],
  );
  return (
    <div
      {...surfaceAttributes(
        { variant: "card", frame: "pane", edge: "all", radius: "card" },
        "content-calendar",
      )}
      data-view={view}
    >
      {view === "month" ? (
        <Text
          as="div"
          size="caption"
          tone="muted"
          leading="inherit"
          weight="medium"
          {...surfaceAttributes({ frame: "pane", edge: "block-end" }, "content-calendar-weekdays")}
          aria-hidden="true"
        >
          {days.slice(0, 7).map((day) => (
            <span key={day}>{formatDate(day, { weekday: "short" })}</span>
          ))}
        </Text>
      ) : null}
      <div ref={grid} className="content-calendar-grid" role="list">
        {days.map((day, index) => {
          const key = dayKey(day);
          const dayEntries = byDay.get(key) ?? [];
          const expanded = expandedDays.has(key);
          const overflow = view === "month" && dayEntries.length > MAX_MONTH_ENTRIES;
          const { shown, more } =
            view === "month" && !expanded
              ? splitMonthEntries(dayEntries, MAX_MONTH_ENTRIES)
              : { shown: dayEntries, more: 0 };
          const outside = view === "month" && new Date(day).getMonth() !== month;
          const today = isToday(day, now);
          const isPastDay =
            startOfDay(day) < startOfDay(now) || (today && dayKey(now + 60_000) !== dayKey(day));
          const canDrop = Boolean(onMoveToDay) && !loading && !isPastDay;
          const isDropTarget = canDrop && dropDayKey === key;
          const dayDrag = canDrop
            ? actionDragAttributes({ target: isDropTarget }, "content-day")
            : undefined;
          const daySurface = surfaceAttributes(
            {
              frame: index ? "pane" : undefined,
              edge: index >= 7 ? (index % 7 ? "start" : "block-start") : "responsive-start",
              variant: today ? "inset" : undefined,
            },
            dayDrag?.className ?? "content-day",
          );
          return (
            // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Day listitem accepts HTML5 drag-and-drop rescheduling; keyboard and touch users reschedule with "Change time" in the chip menu.
            <div
              key={key}
              role="listitem"
              {...dayDrag}
              {...daySurface}
              data-anchor={key === dayKey(anchor) || undefined}
              data-today={today || undefined}
              data-outside={outside || undefined}
              data-drop-target={isDropTarget || undefined}
              aria-current={today ? "date" : undefined}
              onDragOver={
                canDrop
                  ? (event) => {
                      event.preventDefault();
                      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
                      if (dropDayKey !== key) setDropDayKey(key);
                    }
                  : undefined
              }
              onDragLeave={
                canDrop
                  ? (event) => {
                      if (
                        !event.currentTarget.contains(event.relatedTarget as Node | null) &&
                        dropDayKey === key
                      ) {
                        setDropDayKey(undefined);
                      }
                    }
                  : undefined
              }
              onDrop={
                canDrop
                  ? (event) => {
                      event.preventDefault();
                      const id = event.dataTransfer?.getData("text/plain") || draggingId;
                      setDraggingId(undefined);
                      setDropDayKey(undefined);
                      // Anything can be dropped here; only a chip that may move counts.
                      const entry = shownEntries.find((item) => item.id === id);
                      if (entry && isMovable(entry) && dayKey(entry.at) !== key)
                        onMoveToDay?.(entry, startOfDay(day));
                    }
                  : undefined
              }
            >
              <div className="content-day-head">
                {/* The full date is the day's accessible name; the visible number and weekday are decoration. */}
                <span className="sr-only">
                  {formatDate(day, { weekday: "long", day: "numeric", month: "long" })}
                </span>
                <span className="content-day-title" aria-hidden="true">
                  <Text
                    size="caption"
                    tone={view === "month" && today ? "accent-on-solid" : "muted"}
                    leading="inherit"
                    {...surfaceAttributes(
                      view === "month" && today
                        ? { radius: "pill", tone: "accent", toneFill: "solid" }
                        : {},
                      "content-day-weekday",
                    )}
                  >
                    {formatDate(
                      day,
                      view === "month"
                        ? { weekday: "short", day: "numeric", month: "short" }
                        : { weekday: "short" },
                    )}
                  </Text>
                  <Text
                    as="span"
                    size={view === "month" ? "secondary" : "title"}
                    tone={today ? "accent-on-solid" : outside ? "muted" : "inherit"}
                    leading="none"
                    {...surfaceAttributes(
                      {
                        radius: "pill",
                        tone: today ? "accent" : undefined,
                        toneFill: today ? "solid" : undefined,
                      },
                      "content-day-number",
                    )}
                  >
                    {formatDate(day, { day: "numeric" })}
                  </Text>
                </span>
                {loading ? null : (
                  <Button
                    variant="ghost"
                    size="xs"
                    iconOnly
                    className="content-day-add"
                    label={t("New post on {p0}", {
                      p0: formatDate(day, { day: "numeric", month: "short" }),
                    })}
                    disabled={isPastDay}
                    disabledReason={isPastDay ? t("Pick a time in the future.") : undefined}
                    onClick={() => onPickDay(startOfDay(day))}
                  >
                    <Plus className="icon-xs" aria-hidden />
                  </Button>
                )}
              </div>
              {loading ? (
                <SkeletonBar width="min(75%, 8rem)" height="0.625rem" />
              ) : (
                shown.map((entry) => (
                  <CalendarChip
                    key={entry.id}
                    entry={entry}
                    view={view}
                    dragging={draggingId === entry.id}
                    onDragStart={() => setDraggingId(entry.id)}
                    onDragEnd={() => {
                      setDraggingId(undefined);
                      setDropDayKey(undefined);
                    }}
                    onOpen={onOpen}
                    onChangeTime={onChangeTime}
                    onDuplicate={onDuplicate}
                  />
                ))
              )}
              {overflow ? (
                <Button
                  variant="link"
                  layout="text"
                  textSize="caption"
                  className="content-day-more"
                  aria-expanded={expanded}
                  label={
                    expanded
                      ? t("Show fewer posts on {p0}", {
                          p0: formatDate(day, { day: "numeric", month: "long" }),
                        })
                      : t("Show all posts on {p0}", {
                          p0: formatDate(day, { day: "numeric", month: "long" }),
                        })
                  }
                  onClick={() => setExpandedDays((current) => toggleDay(current, key))}
                >
                  {expanded ? t("Show less") : t("{p0} more", { p0: more })}
                </Button>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
