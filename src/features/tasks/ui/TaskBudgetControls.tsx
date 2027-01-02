import { useState } from "react";
import { Text } from "../../../shared/ui/Text";
import "./task-form.css";
import { InlineMessage } from "../../../shared/ui/InlineError";
import { t, useFormat, useLocale } from "../../../shared/i18n";
import { DescriptionItem, DescriptionList } from "../../../shared/ui/DescriptionList";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { InfoPopover } from "../../../shared/ui/InfoPopover";
import { NumberField } from "../../../shared/ui/NumberField";
import {
  parseTaskRunBudget,
  type TaskRunBudget,
  type TaskRunBudgetUsage,
} from "../model/taskBudget";
import { TaskFormRow } from "./TaskFormFields";

type BudgetKey = "maxAgentMinutes" | "maxAttempts" | "maxTokens";
const BUDGET_KEYS: readonly BudgetKey[] = ["maxAgentMinutes", "maxAttempts", "maxTokens"];
const MAX_AGENT_MINUTES = 52_560_000;

function draftsFrom(budget: TaskRunBudget | undefined): Record<BudgetKey, string> {
  return {
    maxAgentMinutes: budget?.maxAgentMinutes === undefined ? "" : String(budget.maxAgentMinutes),
    maxAttempts: budget?.maxAttempts === undefined ? "" : String(budget.maxAttempts),
    maxTokens: budget?.maxTokens === undefined ? "" : String(budget.maxTokens),
  };
}

function parseBudgetField(
  key: BudgetKey,
  text: string,
): { valid: boolean; value: number | undefined } {
  const trimmed = text.trim();
  if (trimmed === "") return { valid: true, value: undefined };
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < 0) return { valid: false, value: undefined };
  if (key === "maxAgentMinutes") {
    if (value > MAX_AGENT_MINUTES) return { valid: false, value: undefined };
  } else if (!Number.isSafeInteger(value)) {
    return { valid: false, value: undefined };
  }
  return { valid: true, value: value > 0 ? value : undefined };
}

/** Whether a persisted or edited budget satisfies Host `parseTaskRunBudget` limits. */
export function isTaskBudgetValid(budget: TaskRunBudget | undefined): boolean {
  try {
    parseTaskRunBudget(budget);
    return true;
  } catch {
    return false;
  }
}

export function TaskBudgetControls({
  budget,
  onChange,
  onValidityChange,
  compact = false,
}: {
  budget?: TaskRunBudget;
  onChange: (budget: TaskRunBudget | undefined) => void;
  onValidityChange?: (valid: boolean) => void;
  compact?: boolean;
}) {
  useLocale();
  const [drafts, setDrafts] = useState<Record<BudgetKey, string>>(() => draftsFrom(budget));
  const [seenBudget, setSeenBudget] = useState(budget);
  const [emittedBudget, setEmittedBudget] = useState(budget);
  if (seenBudget !== budget) {
    setSeenBudget(budget);
    if (budget !== emittedBudget) {
      setEmittedBudget(budget);
      setDrafts(draftsFrom(budget));
    }
  }
  const parsed = {
    maxAgentMinutes: parseBudgetField("maxAgentMinutes", drafts.maxAgentMinutes),
    maxAttempts: parseBudgetField("maxAttempts", drafts.maxAttempts),
    maxTokens: parseBudgetField("maxTokens", drafts.maxTokens),
  };
  const update = (key: BudgetKey, text: string) => {
    const nextDrafts = { ...drafts, [key]: text };
    setDrafts(nextDrafts);
    const nextParsed = {
      maxAgentMinutes: parseBudgetField("maxAgentMinutes", nextDrafts.maxAgentMinutes),
      maxAttempts: parseBudgetField("maxAttempts", nextDrafts.maxAttempts),
      maxTokens: parseBudgetField("maxTokens", nextDrafts.maxTokens),
    };
    const allValid = BUDGET_KEYS.every((entry) => nextParsed[entry].valid);
    onValidityChange?.(allValid);
    if (!allValid) return;
    const next: TaskRunBudget = {};
    for (const entry of BUDGET_KEYS) {
      const value = nextParsed[entry].value;
      if (value !== undefined) next[entry] = value;
    }
    const emitted = Object.keys(next).length
      ? {
          ...next,
          ...(budget?.warningPercent === undefined
            ? {}
            : { warningPercent: budget.warningPercent }),
        }
      : undefined;
    setEmittedBudget(emitted);
    onChange(emitted);
  };
  const help = t(
    "Includes planning, workers, reviewers and correction runs. Empty or zero means unlimited. Token limits depend on provider reporting.",
  );
  const fields = (
    <div className={compact ? "task-budget-compact" : "task-form-grid"}>
      <NumberField
        label={t("Agent minutes")}
        hideLabel={compact}
        placeholder={compact ? t("Minutes") : undefined}
        fieldVariant={compact ? "compact" : undefined}
        steppers={!compact}
        min={0}
        step={0.1}
        aria-invalid={!parsed.maxAgentMinutes.valid || undefined}
        value={drafts.maxAgentMinutes}
        onChange={(event) => update("maxAgentMinutes", event.target.value)}
      />
      <NumberField
        label={t("Maximum agent runs")}
        hideLabel={compact}
        placeholder={compact ? t("Runs") : undefined}
        fieldVariant={compact ? "compact" : undefined}
        steppers={!compact}
        min={0}
        step={1}
        aria-invalid={!parsed.maxAttempts.valid || undefined}
        value={drafts.maxAttempts}
        onChange={(event) => update("maxAttempts", event.target.value)}
      />
      <NumberField
        label={t("Reported token limit")}
        hideLabel={compact}
        placeholder={compact ? t("Tokens") : undefined}
        fieldVariant={compact ? "compact" : undefined}
        steppers={!compact}
        min={0}
        step={1}
        aria-invalid={!parsed.maxTokens.valid || undefined}
        value={drafts.maxTokens}
        onChange={(event) => update("maxTokens", event.target.value)}
      />
    </div>
  );
  if (compact)
    return (
      <TaskFormRow
        label={
          <span className="inline-flex items-center gap-1">
            {t("Run budget")} <InfoPopover>{help}</InfoPopover>
          </span>
        }
      >
        {fields}
      </TaskFormRow>
    );
  return (
    <Disclosure variant="row" summary={t("Total run budget")}>
      <div className="task-form-section-body">
        {fields}
        <InfoPopover>{help}</InfoPopover>
      </div>
    </Disclosure>
  );
}

export function TaskBudgetUsage({
  usage,
  stop,
  budget,
}: {
  usage?: TaskRunBudgetUsage;
  stop?: string;
  budget?: TaskRunBudget;
}) {
  const format = useFormat();
  if (!usage && !stop) return null;
  const threshold = (budget?.warningPercent ?? 80) / 100;
  const nearing = Boolean(
    usage &&
    budget &&
    ((budget.maxAgentMinutes && usage.agentMinutes >= budget.maxAgentMinutes * threshold) ||
      (budget.maxAttempts && usage.attempts >= budget.maxAttempts * threshold) ||
      (budget.maxTokens && usage.reportedTokens >= budget.maxTokens * threshold)),
  );
  return (
    <Text as="div" size="caption" tone="inherit" className="min-w-0 space-y-1">
      <Text as="p" tone="muted" size="inherit">
        {t("Run usage")}
        {nearing ? (
          <Text tone="warning" size="inherit" className="ms-2">
            {t("Run budget is nearing its limit.")}
          </Text>
        ) : null}
      </Text>
      {usage ? (
        <DescriptionList size="sm">
          <DescriptionItem term={t("Agent minutes")}>
            {format.formatNumber(usage.agentMinutes, {
              minimumFractionDigits: 1,
              maximumFractionDigits: 1,
            })}
          </DescriptionItem>
          <DescriptionItem term={t("Agent runs")}>
            {format.formatNumber(usage.attempts)}
          </DescriptionItem>
          <DescriptionItem term={t("Reported tokens")}>
            {usage.tokensComplete
              ? usage.tokens === null
                ? null
                : format.formatNumber(usage.tokens)
              : t("Unknown total ({p0} reported)", {
                  p0: format.formatNumber(usage.reportedTokens),
                })}
          </DescriptionItem>
        </DescriptionList>
      ) : null}
      {stop ? <InlineMessage tone="warning">{stop}</InlineMessage> : null}
    </Text>
  );
}
