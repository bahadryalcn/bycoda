import { MetaLine } from "../../../shared/ui/MetaLine";
import { ActionHost, InlineMoreAction, InlineTextAction } from "../../../shared/ui/ActionHost";
import { Heading } from "../../../shared/ui/Heading";
import { ErrorDetails } from "../../../shared/ui/ErrorDetails";
import { InlineError, InlineMessage } from "../../../shared/ui/InlineError";
import { Spinner } from "../../../shared/ui/Spinner";
import { Switch } from "../../../shared/ui/Switch";
import { t, useLocale } from "../../../shared/i18n";
import { automationScheduleLabel, nextRunPreview } from "../../automations/public/automations";
import { projectDisplayName } from "../../projects/public/projectNames";
import { type BoardSteward, stewardProjectName } from "../model/stewardClient";
import { formatTaskSpan } from "../model/taskClient";
import { StewardRunBadge } from "./StewardRunBadge";
import "./task-ops.css";

/** A project steward with a schedule and two direct actions. */
export function StewardRow({
  steward,
  acting,
  now,
  menuOpen,
  onToggle,
  onRunNow,
  onBrowseSuggestions,
  onOpenMenu,
}: {
  steward: BoardSteward;
  acting: string | null;
  now: number;
  menuOpen: boolean;
  onToggle: (steward: BoardSteward) => void;
  onRunNow: (steward: BoardSteward) => void;
  onBrowseSuggestions: (steward: BoardSteward) => void;
  onOpenMenu: (steward: BoardSteward, anchor: HTMLButtonElement) => void;
}) {
  useLocale();
  const busy = acting != null;
  const unavailable = busy || steward.stale;
  const pending = acting === `steward:${steward.machineId}:${steward.id}`;
  const project = stewardProjectName(steward);
  const name = projectDisplayName(steward.cwd);
  const status = steward.lastRunStatus;
  const lastRunError =
    status === "failed" || status === "skipped" ? steward.lastRunError : undefined;
  const machine =
    steward.stale && !steward.pendingRefresh
      ? t("on {p0} (offline, last known)", { p0: steward.machineName })
      : steward.machineName !== t("this computer") && t("on {p0}", { p0: steward.machineName });

  return (
    <ActionHost
      as="article"
      aria-label={t("Steward for {p0}", { p0: project })}
      data-steward-status={status}
      aria-busy={pending || undefined}
      className="task-ops-row"
    >
      <div className="task-ops-row-text">
        <Heading size="item" level={3} leading="inherit" className="break-words">
          {name}
        </Heading>
        <MetaLine
          items={[
            name !== project && project,
            automationScheduleLabel(steward),
            machine,
            steward.enabled &&
              !steward.stale &&
              status !== "running" &&
              steward.nextRunAt > 0 &&
              nextRunPreview(steward.nextRunAt),
          ]}
        />
        {status ? (
          <div className="task-ops-run">
            <StewardRunBadge status={status} />
            {status !== "running" ? (
              <MetaLine
                items={[
                  steward.lastRunAt
                    ? t("{p0} ago", { p0: formatTaskSpan(now - steward.lastRunAt) })
                    : null,
                  status === "succeeded" && !!steward.lastProposed
                    ? steward.lastProposed === 1
                      ? t("{p0} new suggestion", { p0: steward.lastProposed })
                      : t("{p0} new suggestions", { p0: steward.lastProposed })
                    : null,
                ]}
              />
            ) : null}
          </div>
        ) : null}
        {lastRunError &&
          (status === "failed" ? (
            <InlineError live="off" details={lastRunError} />
          ) : (
            <InlineMessage
              live="off"
              extra={<ErrorDetails title={t("This run was skipped.")} detail={lastRunError} />}
            >
              {t("This run was skipped.")}
            </InlineMessage>
          ))}
      </div>
      <div className="task-ops-actions">
        <span className="inline-grid size-3 shrink-0 place-items-center">
          {pending ? <Spinner size="xs" tone="secondary" delay /> : null}
        </span>
        <InlineTextAction onClick={() => onBrowseSuggestions(steward)}>
          {t("Suggestions")}
        </InlineTextAction>
        <Switch
          aria-label={
            steward.enabled ? t("Pause {p0}", { p0: name }) : t("Enable {p0}", { p0: name })
          }
          checked={steward.enabled}
          disabled={unavailable}
          onCheckedChange={() => onToggle(steward)}
        />
        <InlineTextAction
          disabled={unavailable || status === "running"}
          disabledReason={status === "running" ? t("A run is already in progress.") : undefined}
          onClick={() => onRunNow(steward)}
        >
          {t("Run now")}
        </InlineTextAction>
        <InlineMoreAction
          reveal="always"
          label={t("More actions")}
          disabled={unavailable}
          expanded={menuOpen}
          onOpen={(anchor) => onOpenMenu(steward, anchor)}
        />
      </div>
    </ActionHost>
  );
}
