import { actionContentAttributes } from "../../../shared/ui/ActionHost";
import { Text, type TextTone } from "../../../shared/ui/Text";
import type { ReactNode } from "react";
import { useT } from "../../../shared/i18n";
import { Spinner } from "../../../shared/ui/Spinner";
import { StatusDot } from "../../../shared/ui/StatusDot";
import { Check, CircleAlert, Pause, PenLine } from "../../../shared/ui/icons";
import type { SessionTurnStatus } from "../model/sessionIssue";
import { waitStillWorking, type SessionWait } from "../model/sessionWait";
import { SessionWorkingStatus } from "./SessionWorkingStatus";

export type SessionRowStatusKind =
  | SessionTurnStatus
  | "interrupted"
  | "input"
  | "working"
  | "waiting"
  | "opening"
  | "done"
  | "draft"
  | "idle";

export type SessionRowStatusInput = {
  issue?: SessionTurnStatus;
  interrupted?: boolean;
  needsApproval: boolean;
  busy: boolean;
  wait?: SessionWait | null;
  opening: boolean;
  done: boolean;
  draft: boolean;
};

/**
 * One status per row: failed/retrying > interrupted > needs input > working (busy, no
 * wait, or the turn's own background work) > waiting > opening > done > draft > idle.
 */
export function sessionRowStatusKind(input: SessionRowStatusInput): SessionRowStatusKind {
  if (
    input.issue &&
    (input.issue !== "stopped" ||
      (!input.busy && !input.wait && !input.needsApproval && !input.opening))
  )
    return input.issue;
  if (input.interrupted && !input.busy && !input.needsApproval && !input.opening)
    return "interrupted";
  if (input.needsApproval) return "input";
  if (input.busy && !input.wait) return "working";
  // Subagents or commands the turn started still run: that is work, not a wait.
  if (input.wait) return waitStillWorking(input.wait) ? "working" : "waiting";
  if (input.opening) return "opening";
  if (input.done) return "done";
  if (input.draft) return "draft";
  return "idle";
}

const TONES: Record<SessionRowStatusKind, TextTone> = {
  failed: "danger",
  retrying: "warning",
  stopped: "neutral",
  "usage-limited": "warning",
  interrupted: "warning",
  input: "warning",
  working: "accent",
  waiting: "neutral",
  opening: "neutral",
  done: "success",
  draft: "warning",
  idle: "neutral",
};

/** States that keep their live mark even when a section header names them. */
const LIVE_KINDS: ReadonlySet<SessionRowStatusKind> = new Set(["working", "waiting", "opening"]);

/** The status mark at the end of a session row; the idle row shows only its time. */
export function SessionRowStatus({
  kind,
  startedAt,
  wait,
  needsInputLabel,
  time,
  named = false,
  doneAsDot = false,
}: {
  kind: SessionRowStatusKind;
  startedAt?: number;
  wait?: SessionWait | null;
  /** Already translated: the label depends on the input kind and orchestration. */
  needsInputLabel: string;
  /** Relative last-activity time, supplied by the shell. */
  time: ReactNode;
  /** The section header already names this state: show only when, not what. */
  named?: boolean;
  /** Grouped by date: a finished, unseen row keeps its time and gets a dot instead of a word. */
  doneAsDot?: boolean;
}) {
  const t = useT();
  if (kind === "idle" || (named && !LIVE_KINDS.has(kind))) {
    return (
      <Text size="caption" tone="muted" className="shrink-0 tabular-nums">
        {time}
      </Text>
    );
  }
  if (kind === "done" && doneAsDot) {
    return (
      <Text
        size="caption"
        tone="muted"
        className="inline-flex shrink-0 items-center gap-1.5 tabular-nums"
      >
        <StatusDot tone="success" label={t("Done")} />
        {time}
      </Text>
    );
  }
  // A status is toned text on the row, never a filled chip: the tone alone carries the state.
  const layout = "inline-flex shrink-0 items-center gap-1 whitespace-nowrap tabular-nums";
  if (kind === "working" || kind === "waiting") {
    return (
      <Text
        tone={TONES[kind]}
        data-session-working-badge
        data-session-waiting-badge={kind === "waiting" ? "" : undefined}
        className={layout}
      >
        <SessionWorkingStatus startedAt={startedAt} wait={wait ?? undefined} labelled={!named} />
      </Text>
    );
  }
  const labels: Record<Exclude<SessionRowStatusKind, "working" | "waiting" | "idle">, string> = {
    failed: t("Failed"),
    retrying: t("Retrying"),
    stopped: t("Stopped"),
    "usage-limited": t("Limit reached"),
    interrupted: t("Interrupted"),
    input: needsInputLabel,
    opening: t("Opening…"),
    done: t("Done"),
    draft: t("Draft"),
  };
  return (
    <Text tone={TONES[kind]} className={layout}>
      {kind === "stopped" ? (
        <Pause className="icon-xs" aria-hidden />
      ) : kind === "opening" ? (
        <Spinner size="xs" className="shrink-0" />
      ) : kind === "done" ? (
        <Check className="icon-xs" />
      ) : kind === "draft" ? (
        <PenLine className="icon-xs" strokeWidth={1.5} />
      ) : (
        <CircleAlert className="icon-xs" strokeWidth={1.5} />
      )}
      <span
        {...actionContentAttributes(
          { phase: "rest", hide: "screen-reader" },
          "session-row-status-label",
        )}
      >
        {labels[kind]}
      </span>
    </Text>
  );
}
