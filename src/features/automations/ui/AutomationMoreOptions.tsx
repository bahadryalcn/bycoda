import { useState } from "react";
import { t, useFormat, useLocale } from "../../../shared/i18n";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { InlineError } from "../../../shared/ui/InlineError";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { MetaLine } from "../../../shared/ui/MetaLine";
import { Row } from "../../../shared/ui/settings";
import { canOrganizeSessions } from "../../sessions/public/sessionOrganizationOperations";
import { DEFAULT_MISSED_RUN_GRACE_MINUTES } from "../model/automationDraftRules";
import {
  GRACE_OPTIONS,
  RUN_TIME_LIMIT_OPTIONS,
  optionLabel,
  runsPerDayOptions,
} from "../model/automationLimitOptions";
import type { AutomationDraft } from "../model/automations";
import { useAutomationFolderOptions } from "../hooks/useAutomationFolderOptions";

const CONVERSATION_OPTIONS = [
  {
    value: "fresh",
    get label() {
      return t("Start fresh");
    },
  },
  {
    value: "reuse",
    get label() {
      return t("Continue last");
    },
  },
] as const;

/**
 * The rare settings in one closed disclosure whose summary lists only the values that differ from
 * the defaults: session, session folder, missed-run grace, run time limit and runs per day.
 * The session rows belong to app runs; a Host starts its own sessions.
 */
export function AutomationMoreOptions({
  draft,
  background,
  onChange,
}: {
  draft: AutomationDraft;
  /** Offers the choice to keep running when the app is closed, with the machine's name. */
  background?: { machineName: string };
  onChange: (draft: AutomationDraft) => void;
}) {
  useLocale();
  const format = useFormat();
  const [open, setOpen] = useState(false);
  const folders = useAutomationFolderOptions(draft.cwd, draft.sessionFolderId);
  const foldersUnavailable = !canOrganizeSessions(draft.cwd);
  const update = <K extends keyof AutomationDraft>(key: K, value: AutomationDraft[K]) =>
    onChange({ ...draft, [key]: value });
  const formatCustomMinutes = (minutes: number): string =>
    minutes >= 60 && minutes % 60 === 0
      ? format.formatNumber(minutes / 60, { style: "unit", unit: "hour", unitDisplay: "long" })
      : format.formatNumber(minutes, { style: "unit", unit: "minute", unitDisplay: "long" });
  const withCustom = (
    options: readonly { value: string; label: string }[],
    value: number,
    labelOf: (entry: number) => string,
  ) =>
    options.some((option) => option.value === String(value))
      ? options
      : [...options, { value: String(value), label: labelOf(value) }];
  const graceOptions = withCustom(GRACE_OPTIONS, draft.missedRunGraceMinutes, formatCustomMinutes);
  const timeLimitOptions = withCustom(
    RUN_TIME_LIMIT_OPTIONS,
    draft.maxRunMinutes,
    formatCustomMinutes,
  );
  const dailyOptions = withCustom(runsPerDayOptions(draft), draft.maxRunsPerDay, (value) =>
    format.formatNumber(value),
  );
  const folder = draft.sessionFolderId
    ? (folders.options.find((option) => option.value === draft.sessionFolderId)?.label ??
      draft.sessionFolderId)
    : undefined;
  const summary = [
    background && draft.runInBackground
      ? t("In the background on {p0}", { p0: background.machineName })
      : undefined,
    !draft.runInBackground && draft.reuseSession ? t("Continue last") : undefined,
    !draft.runInBackground ? folder : undefined,
    draft.missedRunGraceMinutes !== DEFAULT_MISSED_RUN_GRACE_MINUTES
      ? `${t("Missed-run grace")}: ${optionLabel(graceOptions, draft.missedRunGraceMinutes)}`
      : undefined,
    draft.maxRunMinutes !== 0
      ? `${t("Run time limit")}: ${optionLabel(timeLimitOptions, draft.maxRunMinutes)}`
      : undefined,
    draft.maxRunsPerDay !== 0
      ? `${t("Runs per day")}: ${optionLabel(dailyOptions, draft.maxRunsPerDay)}`
      : undefined,
  ];
  return (
    <Disclosure
      variant="compact"
      open={open}
      onOpenChange={setOpen}
      summary={
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          {t("More options")}
          {!open && <MetaLine items={summary} />}
        </span>
      }
    >
      <div>
        {draft.runInBackground ? null : (
          <>
            <Row
              label={t("Session")}
              description={
                draft.workspaceMode === "worktree"
                  ? t("Worktrees always start a fresh session.")
                  : undefined
              }
              descriptionVisible
            >
              <PillSelect
                label={t("Session")}
                value={draft.reuseSession ? "reuse" : "fresh"}
                disabled={draft.workspaceMode === "worktree"}
                options={CONVERSATION_OPTIONS}
                onChange={(value) => update("reuseSession", value === "reuse")}
              />
            </Row>
            <Row
              label={t("Session folder")}
              description={
                foldersUnavailable
                  ? t("Open a project to use folders")
                  : folders.loading
                    ? t("Loading folders…")
                    : undefined
              }
              descriptionVisible
            >
              <SearchableSelect
                hideLabel
                variant="pill"
                searchable
                align="end"
                label={t("Session folder")}
                value={draft.sessionFolderId}
                options={folders.options}
                disabled={foldersUnavailable || folders.loading || !!folders.error}
                onChange={(value) => update("sessionFolderId", value)}
              />
            </Row>
            {folders.error ? (
              <InlineError inset="row" details={folders.error}>
                {t("Could not load session folders.")}
              </InlineError>
            ) : null}
          </>
        )}
        <Row label={t("Missed-run grace")}>
          <PillSelect
            label={t("Missed-run grace")}
            value={String(draft.missedRunGraceMinutes)}
            options={graceOptions}
            onChange={(value) => update("missedRunGraceMinutes", Number(value))}
          />
        </Row>
        <Row label={t("Run time limit")}>
          <PillSelect
            label={t("Run time limit")}
            value={String(draft.maxRunMinutes)}
            options={timeLimitOptions}
            onChange={(value) => update("maxRunMinutes", Number(value))}
          />
        </Row>
        <Row label={t("Runs per day")}>
          <PillSelect
            label={t("Runs per day")}
            value={String(draft.maxRunsPerDay)}
            options={dailyOptions}
            onChange={(value) => update("maxRunsPerDay", Number(value))}
          />
        </Row>
      </div>
    </Disclosure>
  );
}

function PillSelect({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  value: string;
  options: readonly { value: string; label: string }[];
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <SearchableSelect
      hideLabel
      variant="pill"
      searchable={false}
      align="end"
      label={label}
      value={value}
      options={options}
      onChange={onChange}
      disabled={disabled}
    />
  );
}
