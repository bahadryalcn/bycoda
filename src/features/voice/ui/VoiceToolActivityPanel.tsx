import { Spinner } from "../../../shared/ui/Spinner";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text, type TextTone } from "../../../shared/ui/Text";
import { useEffect, useState, type MouseEvent, type Ref } from "react";
import { Button } from "../../../shared/ui/Button";
import { Popover } from "../../../shared/ui/Popover";
import { StatusDot } from "../../../shared/ui/StatusDot";
import { Wrench } from "../../../shared/ui/icons";
import { t } from "../../../shared/i18n";
import { formatDuration } from "../../../shared/i18n/format";
import { elapsedSince } from "../../../shared/lib/time/timestamps";
import { subscribeVoiceSecond } from "../model/voicePresentationTimers";
import { hostFailureSentence } from "../model/voiceHostFailure";
import { voiceActivityKey, type VoiceToolActivityEntry } from "../model/voiceToolActivity";
import styles from "./VoiceToolActivityPanel.module.css";

const statusLabels = (): Record<VoiceToolActivityEntry["state"], string> => ({
  running: t("Running"),
  "waiting-owner": t("Waiting for you"),
  returned: t("Done"),
  failed: t("Failed"),
  uncertain: t("Result unknown. Check before retrying."),
});

const STATUS_TONE: Record<VoiceToolActivityEntry["state"], TextTone> = {
  running: "secondary",
  "waiting-owner": "secondary",
  returned: "secondary",
  failed: "danger",
  uncertain: "warning",
};

/** "workspace.sessions.list" and "app_tools_list" read as "sessions list" and "tools list". */
export function voiceActionLabel(name: string) {
  return name.replace(/^(?:workspace|app|conversation)[._]/, "").replace(/[._]+/g, " ");
}

const isLive = (entry: VoiceToolActivityEntry) =>
  entry.state === "running" || entry.state === "waiting-owner";

/**
 * The rows of the action list: live actions first, then finished ones with the newest first.
 * Finished calls with the same action, target, result and reason are one row with a count. Live
 * actions are never merged, because each has its own Stop waiting.
 */
function actionRows(entries: readonly VoiceToolActivityEntry[]) {
  const rows = entries.filter(isLive).map((entry) => ({ entry, count: 1 }));
  const finished = new Map<string, { entry: VoiceToolActivityEntry; count: number }>();
  for (const entry of entries.filter((item) => !isLive(item)).reverse()) {
    const key = voiceActivityKey(entry);
    const row = finished.get(key);
    if (row) row.count++;
    else finished.set(key, { entry, count: 1 });
  }
  return [...rows, ...finished.values()];
}

/** Icon button with the number of actions, if any; it opens the list of them. */
export function VoiceActionsButton({
  entries,
  touchTarget,
  ...button
}: {
  entries: readonly VoiceToolActivityEntry[];
  touchTarget?: "control";
  ref?: Ref<HTMLButtonElement>;
  "aria-haspopup"?: "dialog";
  "aria-expanded": boolean;
  "aria-controls"?: string;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const running = entries.some(isLive);
  const count = entries.length;
  const label = running ? t("Taking action…") : t("Voice actions");
  return (
    <Button
      {...button}
      touchTarget={touchTarget}
      iconOnly
      variant="ghost"
      className={styles.trigger}
      data-running={running || undefined}
      label={count ? `${label} (${count})` : label}
    >
      {running ? <Spinner size="sm" /> : <Wrench className="icon-sm" />}
      {count ? (
        <Text
          as="span"
          size="caption"
          leading="tight"
          tone="inherit"
          {...surfaceAttributes(
            running
              ? { radius: "pill", tone: "info", toneFill: "solid" }
              : { radius: "pill", tone: "neutral", toneFill: "solid" },
            styles.count,
          )}
          aria-hidden="true"
        >
          {count > 99 ? "99+" : count}
        </Text>
      ) : null}
    </Button>
  );
}

/** The voice actions. Status and duration have their own slots so long tool names and uncertain
 * outcomes stay readable. A target that every action shares is shown once, above the rows. */
export function VoiceToolActivityList({
  entries,
  onStopWaiting,
  touchTarget,
}: {
  entries: readonly VoiceToolActivityEntry[];
  touchTarget?: "control";
  onStopWaiting: (id: string) => void;
}) {
  const [, refresh] = useState(0);
  const running = entries.some(isLive);
  // Keep elapsed time current while an action is running or awaiting its owner.
  useEffect(() => {
    if (!running) return;
    return subscribeVoiceSecond(() => refresh((value) => value + 1));
  }, [running]);
  if (!entries.length) return null;
  const rows = actionRows(entries);
  const target = entries[0]!.target;
  const shared = rows.length > 1 && target && entries.every((entry) => entry.target === target);
  return (
    <div className={styles.actions}>
      {shared ? (
        <Text as="div" size="caption" tone="muted" wrap="anywhere">
          {target}
        </Text>
      ) : null}
      <ul className={styles.list}>
        {rows.map(({ entry, count }) => {
          // Technical ids stay out of the row; the stop button's name keeps them so each action stays unique.
          const details = [entry.name, entry.target, entry.requestId].filter(Boolean).join(" · ");
          return (
            <li className={styles.row} data-state={entry.state} key={entry.id}>
              <div className={styles.marker}>
                {entry.state === "running" ? (
                  <Spinner size="sm" />
                ) : (
                  <StatusDot
                    tone={
                      entry.state === "returned"
                        ? "muted"
                        : entry.state === "failed"
                          ? "danger"
                          : "warning"
                    }
                  />
                )}
              </div>
              <div className={styles.details}>
                <Text as="div" size="secondary" weight="medium" tone="primary" wrap="anywhere">
                  {voiceActionLabel(entry.name)}
                </Text>
                <Text
                  as="div"
                  size="caption"
                  leading="normal"
                  tone={STATUS_TONE[entry.state]}
                  wrap="anywhere"
                >
                  {statusLabels()[entry.state]}
                </Text>
                {entry.state === "failed" && entry.reason ? (
                  <Text
                    as="div"
                    size="caption"
                    tone="secondary"
                    leading="normal"
                    wrap="anywhere"
                    className="select-text"
                  >
                    {hostFailureSentence(entry.reason) ?? entry.reason}
                  </Text>
                ) : null}
                {entry.target && !shared ? (
                  <Text as="div" size="caption" tone="muted" wrap="anywhere">
                    {entry.target}
                  </Text>
                ) : null}
              </div>
              <Text size="caption" tone="muted" className="tabular-nums">
                {count > 1
                  ? t("{p1} times", { p1: count })
                  : formatDuration(entry.elapsedMs ?? elapsedSince(entry.startedAt))}
              </Text>
              {isLive(entry) && (
                <Button
                  size="sm"
                  variant="ghost"
                  touchTarget={touchTarget}
                  className={styles.stop}
                  label={t("Stop waiting for {p0}", { p0: details })}
                  onClick={() => onStopWaiting(entry.id)}
                >
                  {t("Stop waiting")}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** The action list behind its button, for the voice window outside the app. */
export function VoiceToolActivityPanel({
  entries,
  onStopWaiting,
  touchTarget,
}: {
  entries: readonly VoiceToolActivityEntry[];
  touchTarget?: "control";
  onStopWaiting: (id: string) => void;
}) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  if (!entries.length) return null;
  return (
    <>
      <VoiceActionsButton
        entries={entries}
        touchTarget={touchTarget}
        aria-haspopup="dialog"
        aria-expanded={Boolean(anchor)}
        onClick={(event) => setAnchor(anchor ? null : event.currentTarget)}
      />
      {anchor && (
        <Popover
          anchor={anchor}
          kind="dialog"
          aria-label={t("Voice actions")}
          variant="panel"
          size="lg"
          flow="scroll"
          tabIndex={0}
          onDismiss={() => setAnchor(null)}
        >
          <VoiceToolActivityList
            entries={entries}
            touchTarget={touchTarget}
            onStopWaiting={onStopWaiting}
          />
        </Popover>
      )}
    </>
  );
}
