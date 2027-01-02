import { useEffect, useEffectEvent, useId, useState, type FormEvent } from "react";
import { formatDate, t, useFormat, useLocale } from "../../../shared/i18n";
import { projectKey } from "../../../shared/lib/paths";
import { Button } from "../../../shared/ui/Button";
import { FieldGroup } from "../../../shared/ui/FieldGroup";
import { InlineError, InlineMessage } from "../../../shared/ui/InlineError";
import { ModalActions, ModalFooter } from "../../../shared/ui/Modal";
import { NumberField } from "../../../shared/ui/NumberField";
import { Select } from "../../../shared/ui/Select";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { WorkflowPrompt } from "../public/WorkflowPrompt";
import { TimePicker } from "../../../shared/ui/TimePicker";
import {
  AUTOMATION_WEEKDAYS,
  automationWeekdayName,
  previewHostAutomation,
  type HostSchedulePreview,
} from "../../automations/public/automations";
import { isLocalSyncMachine } from "../../connections/public/localSync";
import type { RemoteMachine } from "../../connections/public/protocol";
import { projectDisplayNameFrom, useProjectLabels } from "../../projects/public/projectNames";
import { looksLikeProject, type RecentProject } from "../../projects/public/recents";
import { SearchableProjectPicker } from "../../projects/public/SearchableProjectPicker";
import {
  defaultProviderAccountId,
  supportsProviderAccounts,
} from "../../providers/public/providerAccounts";
import { AccessPicker } from "../../sessions/public/AccessPicker";
import { ModelLabel } from "../../sessions/public/ModelLabel";
import { ModelPicker } from "../../sessions/public/ModelPicker";
import { defaultModelSettings, resolveModel } from "../../sessions/public/models";
import {
  DEFAULT_MAX_OPEN,
  DEFAULT_MAX_PROPOSALS,
  FOCUS_LIMIT,
  MAX_OPEN_LIMIT,
  MAX_PROPOSALS_LIMIT,
} from "../model/hostStewards";
import type { StewardDraft } from "../model/stewardClient";
import { taskClientErrors } from "../model/taskClientErrors";
import { TaskMoreOptions } from "./EpicFormParts";
import { TaskAccountPicker } from "./TaskAccountPicker";
import { TaskFormRow, TaskFormSwitch } from "./TaskFormFields";
import { TaskModelChoiceField, useTaskModelRouting } from "./TaskModelChoiceField";
import { TargetChips } from "../../../shared/ui/TargetChips";

const SCHEDULE_OPTIONS = [
  {
    value: "hourly",
    get label() {
      return t("Hourly");
    },
  },
  {
    value: "daily",
    get label() {
      return t("Daily");
    },
  },
  {
    value: "weekdays",
    get label() {
      return t("Weekdays");
    },
  },
  {
    value: "weekly",
    get label() {
      return t("Weekly");
    },
  },
];

function parseWholeInRange(text: string, min: number, max: number): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) && value >= min && value <= max ? value : null;
}

/** Creates or edits a scheduled steward while keeping its project and save identity. */
export function StewardForm({
  draft: inputDraft,
  recents,
  existingProjectKeys,
  machine,
  target,
  saving,
  error,
  onChange,
  onCancel,
  onSubmit,
}: {
  draft: StewardDraft;
  recents: RecentProject[];
  /** Project keys that already have a steward; prevents creating a duplicate. */
  existingProjectKeys?: ReadonlySet<string>;
  machine?: string;
  target?: RemoteMachine;
  saving: boolean;
  error: string | null;
  onChange: (draft: StewardDraft) => void;
  onCancel: () => void;
  onSubmit: (event: FormEvent, draft: StewardDraft) => void;
}) {
  useLocale();
  const projectLabels = useProjectLabels();
  const format = useFormat();
  const formId = useId();
  const { supported: routingSupported, choice } = useTaskModelRouting(
    target,
    !inputDraft.id,
    inputDraft.modelChoice,
  );
  const draft =
    choice === inputDraft.modelChoice ? inputDraft : { ...inputDraft, modelChoice: choice };
  const update = <K extends keyof StewardDraft>(key: K, value: StewardDraft[K]) =>
    onChange({ ...draft, [key]: value });
  const localAccounts = Boolean(target && isLocalSyncMachine(target));
  const title = draft.id ? t("Edit steward") : t("New steward");
  const [readingFiles, setReadingFiles] = useState(false);
  // Keep raw text for numeric fields so Backspace and typing are never coerced mid-edit.
  const [numberText, setNumberText] = useState(() => ({
    minute: String(draft.minute),
    maxProposals: String(draft.maxProposals),
    maxOpen: String(draft.maxOpen),
  }));
  const minuteParsed = parseWholeInRange(numberText.minute, 0, 59);
  const maxProposalsParsed = parseWholeInRange(numberText.maxProposals, 1, MAX_PROPOSALS_LIMIT);
  const maxOpenParsed = parseWholeInRange(numberText.maxOpen, 1, MAX_OPEN_LIMIT);
  const minuteError =
    draft.scheduleKind === "hourly" && minuteParsed === null
      ? t("Enter a whole number from {p0} to {p1}.", {
          p0: format.formatNumber(0),
          p1: format.formatNumber(59),
        })
      : undefined;
  const maxProposalsError =
    maxProposalsParsed === null
      ? t("Enter a whole number from {p0} to {p1}.", {
          p0: format.formatNumber(1),
          p1: format.formatNumber(MAX_PROPOSALS_LIMIT),
        })
      : undefined;
  const maxOpenError =
    maxOpenParsed === null
      ? t("Enter a whole number from {p0} to {p1}.", {
          p0: format.formatNumber(1),
          p1: format.formatNumber(MAX_OPEN_LIMIT),
        })
      : undefined;
  const duplicateProject =
    !draft.id &&
    looksLikeProject(draft.cwd) &&
    Boolean(existingProjectKeys?.has(projectKey(draft.cwd)));
  const focusTooLong = draft.focus.length > FOCUS_LIMIT;
  const targetId = target?.id;
  const previewKey = `${targetId ?? ""}:${draft.scheduleKind}:${draft.time}:${draft.minute}:${draft.dayOfWeek}`;
  const readPreview = useEffectEvent((host: string) =>
    previewHostAutomation(host, {
      scheduleKind: draft.scheduleKind,
      minute: draft.minute,
      time: draft.time,
      dayOfWeek: draft.dayOfWeek,
    }),
  );
  const [preview, setPreview] = useState<{ key: string; value: HostSchedulePreview | null } | null>(
    null,
  );
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Sync next run and Host timezone with the target machine when schedule inputs change.
  useEffect(() => {
    if (!targetId || minuteError) return;
    let cancelled = false;
    void readPreview(targetId).then(
      (value) => {
        if (!cancelled) setPreview({ key: previewKey, value });
      },
      () => {
        if (!cancelled) setPreview({ key: previewKey, value: null });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [targetId, previewKey, minuteError]);
  const hostPreview = preview?.key === previewKey ? preview.value : undefined;
  const previewLoading = Boolean(targetId && !minuteError && hostPreview === undefined);
  const reason = readingFiles
    ? t("Reading…")
    : !looksLikeProject(draft.cwd)
      ? t("Choose project")
      : duplicateProject
        ? t("This project already has a steward.")
        : !machine
          ? taskClientErrors.machine()
          : !draft.model.length
            ? taskClientErrors.agent()
            : focusTooLong
              ? t("Focus must be {p0} characters or fewer.", {
                  p0: format.formatNumber(FOCUS_LIMIT),
                })
              : (minuteError ?? maxProposalsError ?? maxOpenError);
  const number = (
    label: string,
    key: "maxProposals" | "maxOpen" | "minute",
    max: number,
    min = 1,
    fieldError?: string,
  ) => (
    <NumberField
      hideLabel
      label={label}
      fieldVariant="compact"
      fieldClassName="w-24"
      min={min}
      max={max}
      value={numberText[key]}
      error={fieldError}
      onChange={(event) => {
        const raw = event.currentTarget.value;
        setNumberText((current) => ({ ...current, [key]: raw }));
        const next = parseWholeInRange(raw, min, max);
        if (next !== null) update(key, next);
      }}
    />
  );

  return (
    <form
      id={formId}
      aria-label={title}
      aria-busy={saving}
      className="task-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!reason && !saving) onSubmit(event, draft);
      }}
    >
      <div className="task-form-body">
        <FieldGroup variant="bare" disabled={saving} inert={saving}>
          <div className="task-form-fields">
            <WorkflowPrompt
              files={{
                value: draft.attachments,
                onChange: (attachments) => update("attachments", attachments),
                reading: readingFiles,
                onReading: setReadingFiles,
              }}
              harness={draft.harness}
              cwd={draft.cwd}
              autoFocus
              disabled={saving}
              maxLength={FOCUS_LIMIT}
              label={t("Focus")}
              value={draft.focus}
              onChange={(value) => update("focus", value)}
              placeholder={t(
                "What should it look for? e.g. follow docs/ROADMAP.md, or find bugs and missing tests",
              )}
              toolbar={
                <div className="task-target-chips">
                  {!draft.id ? (
                    <SearchableProjectPicker
                      appearance="ghost"
                      disabled={saving}
                      cwd={draft.cwd}
                      recents={recents}
                      onSelectProject={(cwd) => {
                        if (cwd === draft.cwd) return;
                        onChange({
                          ...draft,
                          cwd,
                          // Another project is another create intent.
                          creationId: crypto.randomUUID(),
                          modelChoice: undefined,
                          providerAccountId: undefined,
                        });
                      }}
                    />
                  ) : null}
                  <TargetChips
                    project={
                      draft.id
                        ? {
                            value: draft.cwd,
                            options: [],
                            currentLabel: projectDisplayNameFrom(draft.cwd, projectLabels),
                          }
                        : undefined
                    }
                    model={
                      <TaskModelChoiceField
                        machine={target}
                        routingRole="steward"
                        value={draft.modelChoice}
                        supported={routingSupported}
                        onChange={(choice) => update("modelChoice", choice)}
                        fixedLabel={<ModelLabel harness={draft.harness} model={draft.model} />}
                        fixed={
                          <ModelPicker
                            presentation="chip"
                            harness={draft.harness}
                            model={draft.model}
                            values={draft.modelSettings}
                            project={draft.cwd}
                            accountChoices={localAccounts}
                            accountId={draft.providerAccountId}
                            onChange={(harness, model, providerAccountId) =>
                              onChange({
                                ...draft,
                                harness,
                                model,
                                providerAccountId:
                                  localAccounts && supportsProviderAccounts(harness)
                                    ? (providerAccountId ?? defaultProviderAccountId(harness))
                                    : harness === draft.harness
                                      ? draft.providerAccountId
                                      : undefined,
                                modelChoice: routingSupported
                                  ? (draft.modelChoice ?? { kind: "fixed" })
                                  : undefined,
                                modelSettings:
                                  harness === draft.harness && model === draft.model
                                    ? draft.modelSettings
                                    : defaultModelSettings(resolveModel(harness, model)),
                              })
                            }
                            onSettingsChange={(modelSettings) =>
                              update("modelSettings", modelSettings)
                            }
                          />
                        }
                      />
                    }
                    access={
                      draft.harness !== "fx" ? (
                        <AccessPicker
                          toolbar="labeled"
                          value={draft.runtimeMode}
                          onChange={(runtimeMode) => update("runtimeMode", runtimeMode)}
                        />
                      ) : null
                    }
                  />
                  {!routingSupported || !draft.modelChoice || draft.modelChoice.kind === "fixed" ? (
                    <TaskAccountPicker
                      harness={draft.harness}
                      accountId={draft.providerAccountId}
                      local={localAccounts}
                    />
                  ) : null}
                </div>
              }
            />
            <div {...surfaceAttributes({ dividers: "pane" }, "task-form-rows")}>
              <TaskFormRow label={t("Schedule")}>
                <div className="flex flex-col items-end gap-1">
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <Select
                      hideLabel
                      controlWidth="compact"
                      label={t("Frequency")}
                      value={draft.scheduleKind}
                      options={SCHEDULE_OPTIONS}
                      onValueChange={(value) =>
                        update("scheduleKind", value as StewardDraft["scheduleKind"])
                      }
                    />
                    {draft.scheduleKind === "weekly" ? (
                      <Select
                        hideLabel
                        controlWidth="compact"
                        label={t("Day of week")}
                        value={String(draft.dayOfWeek)}
                        options={AUTOMATION_WEEKDAYS.map((day) => ({
                          value: String(day),
                          label: automationWeekdayName(day),
                        }))}
                        onValueChange={(value) => update("dayOfWeek", Number(value))}
                      />
                    ) : null}
                    {draft.scheduleKind === "hourly" ? (
                      <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
                        <Text size="secondary" tone="secondary">
                          {t("Minute")}
                        </Text>
                        {number(t("Minute"), "minute", 59, 0, minuteError)}
                      </div>
                    ) : (
                      <TimePicker
                        hideLabel
                        label={t("Time")}
                        value={draft.time}
                        onChange={(value) => {
                          if (value) update("time", value);
                        }}
                      />
                    )}
                    {!previewLoading && hostPreview?.timeZone ? (
                      <Text size="caption" tone="muted">
                        {hostPreview.timeZone}
                      </Text>
                    ) : null}
                  </div>
                  {targetId && !minuteError ? (
                    <Text size="caption" tone="muted">
                      {previewLoading
                        ? t("Loading…")
                        : hostPreview
                          ? t("Next run {p0}", {
                              p0: formatDate(hostPreview.nextRunAt, {
                                timeZone: hostPreview.timeZone,
                                month: "short",
                                day: "numeric",
                                year: "numeric",
                                hour: "numeric",
                                minute: "2-digit",
                                timeZoneName: "short",
                              }),
                            })
                          : t("Host schedule preview unavailable")}
                    </Text>
                  ) : null}
                </div>
              </TaskFormRow>
              <TaskFormSwitch
                label={t("Start suggestions automatically")}
                checked={draft.autoStart}
                onChange={(checked) => update("autoStart", checked)}
              />
            </div>
            {draft.autoStart ? (
              <InlineMessage tone="warning">
                {t(
                  "Suggestions will run without you reviewing the idea first. Each still waits for your review before it is merged.",
                )}
              </InlineMessage>
            ) : null}
            <TaskMoreOptions
              summary={[
                draft.maxProposals !== DEFAULT_MAX_PROPOSALS &&
                  (draft.maxProposals === 1
                    ? t("{p0} suggestion per run", { p0: format.formatNumber(draft.maxProposals) })
                    : t("{p0} suggestions per run", {
                        p0: format.formatNumber(draft.maxProposals),
                      })),
                draft.maxOpen !== DEFAULT_MAX_OPEN &&
                  (draft.maxOpen === 1
                    ? t("Pause at {p0} open suggestion", { p0: format.formatNumber(draft.maxOpen) })
                    : t("Pause at {p0} open suggestions", {
                        p0: format.formatNumber(draft.maxOpen),
                      })),
              ]}
            >
              <div {...surfaceAttributes({ dividers: "pane" }, "task-form-rows")}>
                <TaskFormRow label={t("Max suggestions per run")}>
                  {number(
                    t("Max suggestions per run"),
                    "maxProposals",
                    MAX_PROPOSALS_LIMIT,
                    1,
                    maxProposalsError,
                  )}
                </TaskFormRow>
                <TaskFormRow label={t("Pause at open suggestions")}>
                  {number(
                    t("Pause at open suggestions"),
                    "maxOpen",
                    MAX_OPEN_LIMIT,
                    1,
                    maxOpenError,
                  )}
                </TaskFormRow>
              </div>
            </TaskMoreOptions>
          </div>
        </FieldGroup>
        {error ? <InlineError className="mt-3" details={error} /> : null}
      </div>
      <ModalFooter>
        <ModalActions reason={!saving ? reason : undefined}>
          <Button variant="ghost" type="button" disabled={saving} onClick={onCancel}>
            {t("Cancel")}
          </Button>
          <Button
            variant="primary"
            type="submit"
            form={formId}
            loading={saving}
            disabled={Boolean(reason) || saving}
          >
            {t("Save")}
          </Button>
        </ModalActions>
      </ModalFooter>
    </form>
  );
}
