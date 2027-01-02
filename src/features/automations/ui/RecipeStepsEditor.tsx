import { useRef, useState } from "react";
import { useAnimatedReorder } from "../../../shared/hooks/useAnimatedReorder";
import { t, useLocale } from "../../../shared/i18n";
import type { ModelRoutingItemChoice } from "../../../shared/model/host-contracts/model-routing";
import { Divider } from "../../../shared/ui/Divider";
import {
  crewIncompatibility,
  type WorkExecutor,
} from "../../../shared/model/host-contracts/work-executor";
import { Button } from "../../../shared/ui/Button";
import { Disclosure } from "../../../shared/ui/Disclosure";
import {
  Bot,
  CircleAlert,
  File,
  GripVertical,
  Plus,
  Trash2,
  Undo2,
  UserRound,
} from "../../../shared/ui/icons";
import { Text } from "../../../shared/ui/Text";
import { WorkflowPrompt } from "../../tasks/public/WorkflowPrompt";
import { useWorkPromptFiles, type WorkFileControl } from "../../tasks/public/WorkPromptFiles";
import { TextField } from "../../../shared/ui/TextField";
import { WorkExecutorFields } from "../../tasks/public/workExecutor";
import { newRecipeStepId, recipeStepTitle, type RecipeStep } from "../model/automationRecipe";

const MAX_STEPS = 20;

/** The recipe's own choices, which a task step follows until it sets its own. */
export type RecipeStepDefaults = {
  sharedFiles?: WorkFileControl;
  machine?: { id: string };
  routingSupported: boolean;
  cwd: string;
  harness: Parameters<typeof WorkExecutorFields>[0]["harness"];
  modelSettings: Record<string, string>;
  modelChoice: ModelRoutingItemChoice | undefined;
  /** Recipe-level executor; task steps inherit it unless they override `step.executor`. */
  executor?: WorkExecutor;
  /** Whether each step's task runs isolated; a crew step cannot. */
  isolate?: boolean;
};

/** Why no step can be added, once the recipe holds the most it may. */
function fullReason(count: number, disabled: boolean | undefined): string | undefined {
  return !disabled && count >= MAX_STEPS
    ? t("You can add up to {p0} steps.", { p0: MAX_STEPS })
    : undefined;
}

function filled(step: RecipeStep) {
  return !!(step.kind === "task" ? step.request : step.question).trim();
}

export function recipeStepsValid(steps: readonly RecipeStep[]): boolean {
  return steps.length > 0 && steps.every(filled);
}

/** First crew incompatibility across any task step, matching the Host's recipe save check. */
export function recipeStepsCrewIssue(
  steps: readonly RecipeStep[],
  defaults: Pick<RecipeStepDefaults, "executor" | "isolate" | "modelChoice">,
): string | undefined {
  for (const step of steps) {
    if (step.kind !== "task") continue;
    if ((step.executor ?? defaults.executor)?.kind !== "crew") continue;
    const conflict = crewIncompatibility({
      isolate: defaults.isolate,
      modelChoice: step.modelChoice ?? defaults.modelChoice,
    });
    if (conflict) return conflict.reason;
  }
  return undefined;
}

function TaskStepOverrides({
  step,
  defaults,
  disabled,
  onChange,
}: {
  step: Extract<RecipeStep, { kind: "task" }>;
  defaults: RecipeStepDefaults;
  disabled: boolean;
  onChange: (step: RecipeStep) => void;
}) {
  return (
    <Disclosure summary={t("Run with")}>
      <WorkExecutorFields
        machine={defaults.machine}
        cwd={defaults.cwd}
        harness={defaults.harness}
        modelSettings={defaults.modelSettings}
        executor={step.executor}
        onExecutorChange={(executor) => onChange({ ...step, executor })}
        // The same check the Host applies when the recipe is saved.
        executorIssue={
          (step.executor ?? defaults.executor)?.kind === "crew"
            ? crewIncompatibility({
                isolate: defaults.isolate,
                modelChoice: step.modelChoice ?? defaults.modelChoice,
              })?.reason
            : undefined
        }
        model={{
          routingRole: "automation",
          supported: defaults.routingSupported,
          value: step.modelChoice ?? defaults.modelChoice,
          onChange: (modelChoice) => onChange({ ...step, modelChoice }),
          fixed: (
            <Text size="caption" tone="secondary">
              {t("The recipe's model")}
            </Text>
          ),
        }}
        helpers={step.helpers}
        onHelpersChange={(helpers) => onChange({ ...step, helpers })}
        disabled={disabled}
      />
    </Disclosure>
  );
}

function StepDetails({
  step,
  defaults,
  disabled,
  onChange,
  onRemove,
  last,
  focus,
}: {
  step: RecipeStep;
  defaults: RecipeStepDefaults;
  disabled: boolean;
  onChange: (step: RecipeStep) => void;
  onRemove: () => void;
  last: boolean;
  focus: boolean;
}) {
  const decision = step.kind === "decision";
  const Kind = decision ? UserRound : Bot;
  return (
    <div className="grid min-w-0 content-start gap-2 @min-[34rem]:col-start-2 @min-[34rem]:row-start-1 @min-[34rem]:row-span-2">
      <div className="flex min-w-0 items-center gap-1">
        <Kind className="icon-sm" />
        <TextField
          label={decision ? t("Decision title") : t("Step title")}
          hideLabel
          appearance="quiet"
          value={step.title}
          disabled={disabled}
          maxLength={200}
          placeholder={recipeStepTitle(step) || (decision ? t("Decision title") : t("Step title"))}
          fieldClassName="min-w-0 flex-1"
          onChange={(event) => onChange({ ...step, title: event.target.value })}
        />
        <Button
          iconOnly
          variant="ghost"
          tone="danger"
          type="button"
          label={t("Remove step")}
          disabled={disabled || last || defaults.sharedFiles?.reading}
          disabledReason={!disabled && last ? t("A recipe needs at least one step.") : undefined}
          onClick={onRemove}
        >
          <Trash2 className="icon-xs" />
        </Button>
      </div>
      <WorkflowPrompt
        files={
          step.kind === "task" && defaults.sharedFiles
            ? {
                ...defaults.sharedFiles,
                value: step.attachments,
                onChange: (attachments) => onChange({ ...step, attachments }),
              }
            : undefined
        }
        autoFocus={focus}
        label={decision ? t("Question for the owner") : t("Instructions")}
        value={step.kind === "task" ? step.request : step.question}
        disabled={disabled}
        minRows={3}
        maxLength={step.kind === "task" ? 32_000 : 2_000}
        placeholder={decision ? t("What should the owner decide?") : t("What should this step do?")}
        onChange={(value) =>
          onChange(
            step.kind === "task" ? { ...step, request: value } : { ...step, question: value },
          )
        }
      />
      {step.kind === "task" ? (
        <TaskStepOverrides
          step={step}
          defaults={defaults}
          disabled={disabled}
          onChange={onChange}
        />
      ) : null}
    </div>
  );
}

/** Ordered steps of a recipe: tasks that follow the recipe's run choices unless a step sets its own, and owner decisions. */
export function RecipeStepsEditor({
  steps,
  defaults,
  disabled = false,
  onChange,
}: {
  steps: readonly RecipeStep[];
  defaults: RecipeStepDefaults;
  disabled?: boolean;
  onChange: (steps: RecipeStep[]) => void;
}) {
  useLocale();
  const [selected, select] = useState(steps[0]?.id);
  const [removed, setRemoved] = useState<{ step: RecipeStep; index: number }>();
  const [focusNew, setFocusNew] = useState(false);
  const list = useRef<HTMLOListElement>(null);
  const active = steps.find((step) => step.id === selected) ?? steps[0];
  const locked = disabled || !!defaults.sharedFiles?.reading;
  const pendingReason = locked ? t("Wait for the current action to finish.") : undefined;
  const shared = useWorkPromptFiles(defaults.sharedFiles, disabled, t("Files for all steps"));
  const full = pendingReason ?? fullReason(steps.length, locked);
  const order = useAnimatedReorder(
    steps.map((step) => step.id),
    (ids) => {
      if (!locked) onChange(ids.map((id) => steps.find((step) => step.id === id)!));
    },
    "y",
  );

  function insert(step: RecipeStep, index: number, focus: boolean) {
    const next = [...steps];
    next.splice(index, 0, step);
    onChange(next);
    select(step.id);
    setFocusNew(focus);
    requestAnimationFrame(() => {
      const element = list.current?.children[index];
      if (element) element.scrollIntoView({ block: "nearest" });
    });
  }

  function add(kind: RecipeStep["kind"]) {
    const id = newRecipeStepId();
    insert(
      kind === "task"
        ? { id, kind, title: "", request: "" }
        : { id, kind, title: "", question: "" },
      steps.length,
      true,
    );
  }

  function remove(step: RecipeStep) {
    const index = steps.indexOf(step);
    setRemoved({ step, index });
    const next = steps.filter((item) => item.id !== step.id);
    select((next[index] ?? next[index - 1])?.id);
    setFocusNew(false);
    onChange(next);
  }

  return (
    <div className="@container grid min-w-0 gap-2">
      <div className="grid min-w-0 items-start gap-x-4 gap-y-2 @min-[34rem]:grid-rows-[auto_minmax(0,1fr)] @min-[34rem]:grid-cols-[minmax(12rem,34%)_minmax(0,1fr)]">
        <div className="grid min-w-0 gap-1">
          <ol
            ref={list}
            aria-label={t("Steps")}
            className="grid max-h-36 min-w-0 gap-1 overflow-y-auto overscroll-contain @min-[34rem]:max-h-64"
          >
            {steps.map((step, index) => {
              const title =
                recipeStepTitle(step) ||
                (step.kind === "decision" ? t("Ask the owner") : t("New task"));
              const label = t("{p0}, {p1}", { p0: t("Step {p0}", { p0: index + 1 }), p1: title });
              const activeRow = active?.id === step.id;
              const Kind = step.kind === "task" ? Bot : UserRound;
              return (
                <li
                  key={step.id}
                  ref={(node) => order.setItemRef(step.id, node)}
                  data-dragging={order.draggingId === step.id ? "" : undefined}
                  className="reorder-item flex min-w-0 items-center gap-1"
                >
                  {steps.length > 1 && (
                    <Button
                      type="button"
                      iconOnly
                      variant="ghost"
                      size="sm"
                      disabled={locked}
                      disabledReason={pendingReason}
                      label={t("Reorder in {p0}", { p0: label })}
                      tooltip={t("Drag to reorder")}
                      shortcut="Alt+↑ / Alt+↓"
                      onPointerDown={(event) => order.onItemPointerDown(step.id, event)}
                      onKeyDown={(event) => order.onItemKeyDown(step.id, event)}
                    >
                      <GripVertical className="icon-sm" />
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="item"
                    selected={activeRow}
                    selectionIndicator="accent-inset"
                    pressed={activeRow}
                    fullWidth
                    align="start"
                    disabled={locked}
                    disabledReason={pendingReason}
                    label={
                      filled(step) ? label : t("{p0}, {p1}", { p0: label, p1: t("Needs input") })
                    }
                    tooltip={filled(step) ? title : t("Needs input")}
                    onClick={() => {
                      select(step.id);
                      setFocusNew(false);
                    }}
                    trailing={
                      !filled(step) && !activeRow ? (
                        <Text tone="warning">
                          <CircleAlert className="icon-xs" />
                        </Text>
                      ) : step.kind === "task" && step.attachments?.length ? (
                        <File className="icon-xs" />
                      ) : undefined
                    }
                  >
                    <Text
                      size="caption"
                      tone={activeRow ? "accent" : "muted"}
                      className="tabular-nums"
                    >
                      {index + 1}
                    </Text>
                    <Kind className="icon-sm" />
                    <Text truncate size="inherit">
                      {title}
                    </Text>
                  </Button>
                </li>
              );
            })}
          </ol>
          <div className="flex min-w-0 flex-wrap gap-1">
            <Button
              variant="ghost"
              type="button"
              size="sm"
              disabled={locked || !!full}
              disabledReason={full}
              onClick={() => add("task")}
            >
              <Plus className="icon-xs" />
              {t("Add step")}
            </Button>
            <Button
              variant="ghost"
              type="button"
              size="sm"
              disabled={locked || !!full}
              disabledReason={full}
              onClick={() => add("decision")}
            >
              <UserRound className="icon-xs" />
              {t("Add decision")}
            </Button>
            {removed && (
              <Button
                variant="ghost"
                type="button"
                size="sm"
                disabled={locked || !!full}
                disabledReason={full}
                tooltip={recipeStepTitle(removed.step)}
                onClick={() => {
                  insert(removed.step, Math.min(removed.index, steps.length), false);
                  setRemoved(undefined);
                }}
              >
                <Undo2 className="icon-xs" />
                {t("Undo")}
              </Button>
            )}
          </div>
        </div>
        {active && (
          <StepDetails
            key={active.id}
            step={active}
            defaults={defaults}
            disabled={disabled}
            last={steps.length === 1}
            focus={focusNew}
            onChange={(next) =>
              onChange(steps.map((item) => (item.id === active.id ? next : item)))
            }
            onRemove={() => remove(active)}
          />
        )}
        {shared && (
          <div {...shared.frameProps} className="grid min-w-0 justify-items-start gap-1">
            <Divider decorative />
            {shared.button}
            {shared.header}
          </div>
        )}
      </div>
      <Divider decorative />
    </div>
  );
}
