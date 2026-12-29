import { useLayoutEffect } from "react";
import { create } from "zustand";
import { t, useFormat, useLocale } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { ErrorDetails } from "../../../shared/ui/ErrorDetails";
import { Download, TriangleAlert } from "../../../shared/ui/icons";
import { Progress } from "../../../shared/ui/Progress";
import { Surface } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { OverflowTooltip } from "../../../shared/ui/Tooltip";
import {
  cancelProjectClone,
  dismissProjectClone,
  retryProjectClone,
  useProjectCloneFor,
  useProjectClones,
  type ProjectClone,
} from "../model/projectClones";

function failureMessage(code?: string) {
  switch (code) {
    case "access":
      return t(
        "The selected computer cannot sign in to the repository. Switch between SSH and HTTPS or sign in there.",
      );
    case "exists":
      return t(
        "The destination folder already exists. Dismiss this row and add the project again to choose another folder or use Locate folder.",
      );
    case "git-missing":
      return t("Git is missing on the selected computer. Install Git there and retry.");
    case "host-key":
      return t(
        "The repository server’s SSH key could not be verified. Verify the key on the selected computer or use HTTPS.",
      );
    case "not-found":
      return t("The repository was not found. Check its address and your access.");
    case "network":
      return t(
        "The repository server could not be reached. Check the selected computer’s connection and retry.",
      );
    case "timeout":
      return t("The clone timed out. Check the connection and retry.");
    case "unsupported":
      return t("This Host cannot clone in the background. Update it and retry.");
    case "missing":
      return t("The Host lost track of this clone. Check the destination folder before retrying.");
    case "open":
      return t("The project was cloned but could not be opened. Retry to open the copy.");
    default:
      return t(
        "The clone failed. Check the repository address and destination folder, then retry.",
      );
  }
}

function phaseLabel(phase: string) {
  switch (phase) {
    case "Starting":
      return t("Starting…");
    case "Counting objects":
      return t("Counting objects");
    case "Compressing objects":
      return t("Compressing objects");
    case "Receiving objects":
      return t("Receiving objects");
    case "Resolving deltas":
      return t("Resolving deltas");
    case "Updating files":
      return t("Updating files");
    case "Opening offline":
    case "Reconnecting":
      return t("Reconnecting…");
    case "Cancelling":
      return t("Cancelling…");
    case "Copying":
      return t("Copying ignored files…");
    case "Opening":
      return t("Opening project…");
    default:
      return t("Cloning…");
  }
}

export function ProjectCloneRow({
  clone,
  compact = false,
  onReturnFocus,
}: {
  clone: ProjectClone;
  /** The rail is too narrow for "Cloning"; the name and the computer matter more there. */
  compact?: boolean;
  onReturnFocus?: () => void;
}) {
  useLocale();
  const format = useFormat();
  const { id, phase, percent, receivedBytes, bytesPerSecond, error } = clone;
  const failed = clone.state === "failed";
  const title =
    failed || compact
      ? t("{p0} on {p1}", { p0: clone.name, p1: clone.target.label })
      : t("Cloning {p0} on {p1}", { p0: clone.name, p1: clone.target.label });
  const metrics = [
    percent !== null && format.formatNumber(percent / 100, { style: "percent" }),
    receivedBytes !== null && format.formatBytes(receivedBytes),
    bytesPerSecond !== null && t("{p0}/s", { p0: format.formatBytes(bytesPerSecond) }),
  ]
    .filter(Boolean)
    .join(" · ");
  const cancelling = phase === "Cancelling";
  const finishing = phase === "Opening" || phase === "Copying";
  const act = (action: (id: string) => void) => {
    onReturnFocus?.();
    action(id);
  };
  const showMetrics = !finishing && metrics !== "";
  return (
    <Surface
      variant="floating"
      material="glass"
      frame="card"
      padding="sm"
      className="@container flex min-w-0 shrink-0 flex-col gap-1.5"
    >
      {/* One line when it fits. A narrow pane or the rail gives the status its own full line, and
          the rail drops the phase so the numbers stay readable. */}
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 @md:flex-nowrap">
        {failed ? (
          <TriangleAlert aria-hidden tone="danger" className="icon-sm shrink-0" strokeWidth={1.5} />
        ) : (
          <Download aria-hidden className="icon-sm shrink-0" strokeWidth={1.5} />
        )}
        <OverflowTooltip label={title}>
          <Text
            size="secondary"
            tone="primary"
            weight="medium"
            truncate
            className="min-w-0 flex-1 @md:flex-initial"
          >
            {title}
          </Text>
        </OverflowTooltip>
        {failed ? null : (
          <Text
            size="secondary"
            tone="secondary"
            truncate
            className="order-last min-w-0 basis-full tabular-nums @md:order-none @md:flex-1 @md:basis-0"
          >
            <span className={showMetrics ? "hidden @2xs:inline" : undefined}>
              {phaseLabel(phase)}
              {showMetrics ? " · " : null}
            </span>
            {showMetrics ? metrics : null}
          </Text>
        )}
        {!failed && !finishing ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="shrink-0"
            disabled={cancelling}
            disabledReason={cancelling ? t("Wait for the current action to finish.") : undefined}
            onClick={() =>
              act((key) => {
                void cancelProjectClone(key).catch(console.error);
              })
            }
          >
            {t("Cancel")}
          </Button>
        ) : null}
      </div>
      {failed ? (
        <>
          <Text size="secondary" tone="danger" wrap="anywhere">
            {failureMessage(error?.code)}
          </Text>
          <div className="flex flex-wrap items-center gap-1">
            <Button type="button" size="xs" onClick={() => act(retryProjectClone)}>
              {t("Retry")}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => act(dismissProjectClone)}
            >
              {t("Dismiss")}
            </Button>
            {error?.message ? (
              <Text as="span" size="caption" className="ms-auto">
                <ErrorDetails title={title} detail={error.message} />
              </Text>
            ) : null}
          </div>
        </>
      ) : (
        <Progress
          compact
          aria-label={title}
          value={finishing ? undefined : (percent ?? undefined)}
        />
      )}
    </Surface>
  );
}

// A split may have several visible drafts. A hidden tab or closed pane leaves its job in the rail.
const useVisibleStrips = create<ReadonlySet<string>>(() => new Set());

export function ProjectCloneStrip({
  sessionId,
  onReturnFocus,
}: {
  sessionId: string;
  onReturnFocus: () => void;
}) {
  const clone = useProjectCloneFor(sessionId);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- transfer the row between visible composer and rail before paint
  useLayoutEffect(() => {
    useVisibleStrips.setState((ids) => new Set(ids).add(sessionId), true);
    return () => {
      const ids = new Set(useVisibleStrips.getState());
      ids.delete(sessionId);
      useVisibleStrips.setState(ids, true);
    };
  }, [sessionId]);
  if (!clone) return null;
  return (
    <div className="pt-1.5">
      <ProjectCloneRow clone={clone} onReturnFocus={onReturnFocus} />
    </div>
  );
}

export function ProjectCloneRail() {
  const visible = useVisibleStrips();
  const clones = useProjectClones().filter(
    (clone) => !clone.sessionId || !visible.has(clone.sessionId),
  );
  if (!clones.length) return null;
  return (
    <div className="flex max-h-48 min-w-0 flex-col gap-1 overflow-y-auto px-2 pb-1">
      {clones.map((clone) => (
        <ProjectCloneRow key={clone.id} clone={clone} compact />
      ))}
    </div>
  );
}
