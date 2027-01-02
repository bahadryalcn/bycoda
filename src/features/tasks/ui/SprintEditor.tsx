import { useId, useRef, useState } from "react";
import { DatePicker } from "../../../shared/ui/DatePicker";
import { InlineError } from "../../../shared/ui/InlineError";
import { useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { FieldGroup } from "../../../shared/ui/FieldGroup";
import { Modal, ModalActions } from "../../../shared/ui/Modal";
import { NumberField } from "../../../shared/ui/NumberField";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { Select, type SelectChoice } from "../../../shared/ui/Select";
import { Text } from "../../../shared/ui/Text";
import { TextField } from "../../../shared/ui/TextField";
import { WorkflowPrompt, workflowDialogClass } from "../public/WorkflowPrompt";
import type { RemoteMachine } from "../../connections";
import {
  sprintProjectKey,
  type HostSprint,
  type SprintFields,
  type SprintProjectRef,
} from "../model/hostSprints";
import { dateNumber, dateValue, nextCalendarDay } from "../model/sprintDates";
import "./sprints.css";
import { presentRemoteError } from "../../connections/public/remoteFailure";

/** The server a new sprint is saved on; the caller passes it only when the choice is real. */
export type SprintServerField = {
  value: string;
  options: SelectChoice[];
  onChange: (value: string) => void;
};

/** Concurrent-edit conflict reported by the parent while this dialog stays open. */
export type SprintEditorConflict = {
  message: string;
  locked?: boolean;
  onReload?: () => void;
};

/** Create or edit one sprint. The caller owns persistence and revisions; this only collects fields. */
export function SprintEditor({
  sprint,
  projects,
  defaultProjectKey,
  machines = [],
  server,
  conflict,
  onClose,
  onSave,
}: {
  sprint?: HostSprint;
  projects: readonly SprintProjectRef[];
  defaultProjectKey?: string;
  machines?: readonly RemoteMachine[];
  /** "Save on" for a new sprint; an existing sprint stays on the server that holds it. */
  server?: SprintServerField;
  conflict?: SprintEditorConflict;
  onClose: () => void;
  onSave: (fields: SprintFields) => Promise<void>;
}) {
  const t = useT();
  const [name, setName] = useState(sprint?.name ?? "");
  const [goal, setGoal] = useState(sprint?.goal ?? "");
  const [selected, setSelected] = useState(
    sprint?.projects.map(sprintProjectKey) ?? (defaultProjectKey ? [defaultProjectKey] : []),
  );
  const [startsAt, setStartsAt] = useState(dateValue(sprint?.startsAt));
  const [endsAt, setEndsAt] = useState(dateValue(sprint?.endsAt));
  const [capacity, setCapacity] = useState(sprint?.capacityPoints?.toString() ?? "");
  const [budgets, setBudgets] = useState<Record<string, string>>(
    Object.fromEntries(
      Object.entries(sprint?.projectCapacities ?? {}).map(([key, value]) => [key, String(value)]),
    ),
  );
  const [capacityOpen, setCapacityOpen] = useState(
    Boolean(sprint?.capacityPoints != null || Object.keys(sprint?.projectCapacities ?? {}).length),
  );
  const [busy, setBusy] = useState(false);
  // Missing fields are named at the field only after the first save attempt.
  const [attempted, setAttempted] = useState(false);
  const pending = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const formId = useId();
  // A closed dialog puts the planning server back where it was; only a save keeps the change.
  const initialServer = useRef(server?.value);
  const close = () => {
    if (busy) return;
    if (server && initialServer.current !== undefined && server.value !== initialServer.current)
      server.onChange(initialServer.current);
    onClose();
  };
  const projectLabel = (project: SprintProjectRef) =>
    `${project.name} / ${machines.find((machine) => machine.environmentId === project.environmentId)?.name ?? t("Unavailable server")}`;
  const capacityValidationError = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    const value = Number(trimmed);
    if (!Number.isFinite(value) || value < 0 || value > 100_000 || !Number.isInteger(value * 2))
      return t("Enter a whole or half point value up to 100,000.");
    return undefined;
  };
  const nameError = !name.trim() ? t("Enter a sprint name.") : undefined;
  const projectError = !selected.length ? t("Choose at least one project.") : undefined;
  const dateError =
    startsAt && endsAt && endsAt <= startsAt
      ? t("The end date must follow the start date.")
      : undefined;
  const capacityError = capacityValidationError(capacity);
  const budgetErrors = Object.fromEntries(
    selected.map((key) => [key, capacityValidationError(budgets[key] ?? "")]),
  );
  const hasCapacityError =
    Boolean(capacityError) || selected.some((key) => Boolean(budgetErrors[key]));
  const locked = Boolean(conflict?.locked);
  return (
    <Modal
      title={sprint ? t("Edit sprint") : t("New sprint")}
      onClose={close}
      size="lg"
      fitViewport={false}
      className={workflowDialogClass}
      closeDisabled={busy}
      footer={
        <ModalActions>
          <Button variant="ghost" type="button" disabled={busy} onClick={close}>
            {t("Cancel")}
          </Button>
          <Button
            variant="primary"
            type="submit"
            form={formId}
            loading={busy}
            disabled={locked}
            disabledReason={conflict?.message}
          >
            {sprint ? t("Save") : t("Create sprint")}
          </Button>
        </ModalActions>
      }
    >
      <form
        id={formId}
        className="sprint-form"
        noValidate
        onSubmit={async (event) => {
          event.preventDefault();
          if (pending.current || locked) return;
          setAttempted(true);
          if (hasCapacityError) setCapacityOpen(true);
          if (nameError || projectError || dateError || hasCapacityError) return;
          pending.current = true;
          setBusy(true);
          setError(null);
          try {
            const trimmedCapacity = capacity.trim();
            await onSave({
              name: name.trim(),
              goal: goal.trim() || undefined,
              projects: projects.filter((project) => selected.includes(sprintProjectKey(project))),
              startsAt: dateNumber(startsAt),
              endsAt: dateNumber(endsAt),
              capacityPoints: trimmedCapacity ? Number(trimmedCapacity) : null,
              projectCapacities: Object.fromEntries(
                selected
                  .filter((key) => budgets[key]?.trim())
                  .map((key) => [key, Number(budgets[key]!.trim())]),
              ),
            });
          } catch (reason) {
            setError(presentRemoteError(reason, { explicit: true }));
          } finally {
            pending.current = false;
            setBusy(false);
          }
        }}
      >
        <WorkflowPrompt
          label={t("Focus (optional)")}
          placeholder={t("Focus (optional)")}
          value={goal}
          onChange={setGoal}
          maxLength={10_000}
          disabled={busy || locked}
          header={
            <TextField
              hideLabel
              appearance="quiet"
              textSize="title"
              weight="medium"
              placeholder={t("Name")}
              label={t("Name")}
              value={name}
              onChange={(event) => setName(event.currentTarget.value)}
              error={attempted ? nameError : undefined}
              required
              maxLength={160}
              disabled={busy || locked}
              autoFocus
            />
          }
          toolbar={
            <div className="flex min-w-0 w-full flex-wrap items-start gap-3">
              <FieldGroup className="flex-[1_1_13rem]" gap="sm" legend={t("Projects")}>
                <SearchableSelect
                  hideLabel
                  multiple
                  label={t("Projects")}
                  placeholder={t("Choose projects")}
                  value={selected}
                  onChange={setSelected}
                  fieldError={attempted ? projectError : undefined}
                  options={projects.map((project) => ({
                    value: sprintProjectKey(project),
                    label: projectLabel(project),
                    description: project.cwd,
                    keywords: `${project.environmentId} ${project.cwd}`,
                  }))}
                  disabled={busy || locked}
                />
              </FieldGroup>
              <FieldGroup
                legend={t("Dates (optional)")}
                layout="row"
                gap="sm"
                disabled={busy || locked}
                className="flex-[1_1_17rem] [&>div]:items-start"
              >
                <DatePicker
                  label={t("Start date")}
                  hideLabel
                  placeholder={t("Start")}
                  value={startsAt}
                  onChange={setStartsAt}
                  clearable
                />
                <DatePicker
                  label={t("End date")}
                  hideLabel
                  placeholder={t("End")}
                  value={endsAt}
                  min={nextCalendarDay(startsAt)}
                  onChange={setEndsAt}
                  error={dateError}
                  clearable
                />
              </FieldGroup>
              {server && !sprint ? (
                <div className="min-w-0 flex-[1_1_10rem]">
                  <Select
                    label={t("Save on")}
                    value={server.value}
                    options={server.options}
                    onValueChange={server.onChange}
                    disabled={busy}
                  />
                </div>
              ) : null}
            </div>
          }
        />
        <Disclosure
          summary={
            <>
              {t("Capacity")}{" "}
              <Text as="span" size="caption" tone="muted">
                {t("optional")}
              </Text>
            </>
          }
          open={capacityOpen}
          onOpenChange={setCapacityOpen}
        >
          <NumberField
            label={t("Sprint capacity (points)")}
            description={t("Points are not hours and do not limit running tasks.")}
            value={capacity}
            min={0}
            max={100_000}
            step={0.5}
            error={attempted ? capacityError : undefined}
            onChange={(event) => setCapacity(event.currentTarget.value)}
            disabled={busy || locked}
          />
          {projects
            .filter((project) => selected.includes(sprintProjectKey(project)))
            .map((project) => {
              const key = sprintProjectKey(project);
              return (
                <div className="sprint-project-budget" key={key}>
                  <Text as="span" size="inherit" tone="secondary">
                    {projectLabel(project)}
                  </Text>
                  <NumberField
                    label={t("Capacity for {p0}", { p0: project.name })}
                    hideLabel
                    min={0}
                    max={100_000}
                    step={0.5}
                    error={attempted ? budgetErrors[key] : undefined}
                    value={budgets[key] ?? ""}
                    onChange={(event) =>
                      setBudgets((value) => ({ ...value, [key]: event.currentTarget.value }))
                    }
                    disabled={busy || locked}
                  />
                </div>
              );
            })}
        </Disclosure>
        {conflict ? (
          <InlineError
            details={conflict.message}
            action={
              conflict.onReload
                ? { label: t("Reload latest"), onClick: conflict.onReload }
                : undefined
            }
          />
        ) : null}
        {error ? <InlineError details={error} /> : null}
      </form>
    </Modal>
  );
}
