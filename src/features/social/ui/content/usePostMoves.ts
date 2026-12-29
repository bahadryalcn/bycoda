import { useRef, useState } from "react";
import { formatDate, t } from "../../../../shared/i18n";
import { wallClockNow } from "../../../../shared/lib/time/wallClock";
import type { SocialClient } from "../../model/socialClient";
import {
  occurrenceConflict,
  moveKey,
  movePost,
  type MoveResult,
  type MoveSubject,
} from "./postMoves";
import { kitErrorText } from "./useContentKit";

export type MoveNotice =
  | { tone: "success"; text: string; undo?: () => void }
  | { tone: "danger"; text: string; details: string };

export const moveTimeLabel = (at: number) =>
  formatDate(at, {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

/**
 * Moves planned posts to another time. While a move is being saved, `times` holds the new time of
 * its calendar chip; it is dropped after the refreshed posts arrive, or at once when the Host
 * refuses. A result belongs to the `scope` it started in, so it never shows in another project.
 */
export function usePostMoves(client: SocialClient, scope: string, refetch: () => Promise<void>) {
  const [times, setTimes] = useState<Record<string, number>>({});
  const [result, setResult] = useState<{ scope: string; notice: MoveNotice }>();
  const running = useRef(new Set<string>());
  const show = (notice?: MoveNotice) => setResult(notice && { scope, notice });

  const releaseChip = (chipId: string) =>
    setTimes((current) => {
      const { [chipId]: _done, ...rest } = current;
      return rest;
    });

  const undo = (key: string, moved: MoveResult, onMoved?: (at: number) => void) => {
    if (running.current.has(key)) return;
    running.current.add(key);
    show();
    void moved
      .revert()
      .finally(() => running.current.delete(key))
      .then(
        (restoredAt) => {
          onMoved?.(restoredAt);
          show({
            tone: "success",
            text: t("Moved back to {p0}.", { p0: moveTimeLabel(restoredAt) }),
          });
        },
        (cause: unknown) =>
          show({
            tone: "danger",
            text: occurrenceConflict(cause)
              ? t("This post changed. Review its latest time before moving it again.")
              : t("Could not move the post back."),
            details: kitErrorText(cause),
          }),
      )
      // Also after a refusal: one of several targets may already have moved back.
      .then(refetch)
      .catch(() => undefined);
  };

  /** `chipId` is the calendar chip that moves; `onMoved` gets the accepted time, also after an undo. */
  const move = (
    subject: MoveSubject,
    at: number,
    { chipId, onMoved }: { chipId?: string; onMoved?: (at: number) => void } = {},
  ) => {
    const key = moveKey(subject);
    if (running.current.has(key)) return;
    running.current.add(key);
    if (chipId) setTimes((current) => ({ ...current, [chipId]: at }));
    show();
    void movePost(client, subject, at)
      .finally(() => running.current.delete(key))
      .then(
        (moved) => {
          onMoved?.(moved.at);
          const time = moveTimeLabel(moved.at);
          show({
            tone: "success",
            text: moved.needsApproval
              ? t("Moved to {p0}. Approve the new time in the repeating post review.", { p0: time })
              : t("Moved to {p0}.", { p0: time }),
            // The Host refuses a time that has passed, so a late post cannot go back.
            ...(moved.previousAt > wallClockNow() ? { undo: () => undo(key, moved, onMoved) } : {}),
          });
        },
        (cause: unknown) => {
          if (chipId) releaseChip(chipId);
          show({
            tone: "danger",
            text: occurrenceConflict(cause)
              ? t("This post changed. Review its latest time before moving it again.")
              : t("Could not move the post."),
            details: kitErrorText(cause),
          });
        },
      )
      .then(refetch)
      .finally(() => {
        if (chipId) releaseChip(chipId);
      })
      .catch(() => undefined);
  };

  return {
    times,
    notice: result?.scope === scope ? result.notice : undefined,
    move,
    dismiss: () => show(),
  };
}
