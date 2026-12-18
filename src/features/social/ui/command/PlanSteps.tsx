import { redactDiagnosticText } from "@bycoda/account-contracts";
import { Code } from "../../../../shared/ui/Code";
import { Text } from "../../../../shared/ui/Text";
import { t } from "../../../../shared/i18n";
import { ErrorDetails } from "../../../../shared/ui/ErrorDetails";
import { Button } from "../../../../shared/ui/Button";
import { Surface } from "../../../../shared/ui/Surface";
import { TechnicalDetails } from "../common/TechnicalDetails";
import type { AiPlan } from "../../model/socialActions";
import { pendingApprovalIds, stepStatusLabel, type StepResult } from "./commandModel";

export type PlanStepsProps = {
  plan: AiPlan;
  results: Record<string, StepResult>;
  approved: string[];
  busy: boolean;
  disabled?: boolean;
  onApprove: (ids: string[]) => void;
  onRun: () => void;
};

/** The planned steps in order, each with what the Host will do with it, and the plan's run action. */
export function PlanSteps({
  plan,
  results,
  approved,
  busy,
  disabled,
  onApprove,
  onRun,
}: PlanStepsProps) {
  const pending = pendingApprovalIds(plan.steps, results).filter((id) => !approved.includes(id));
  const approvalDisabled = busy || disabled;
  const waitReason = approvalDisabled ? t("Wait for the current action to finish.") : undefined;
  return (
    <Surface
      as="section"
      variant="card"
      frame="card"
      radius="card"
      className="command-plan"
      aria-label={t("Plan")}
    >
      <ol className="command-steps">
        {plan.steps.map((step) => {
          const result = results[step.id];
          const failed = result?.status === "failed" || result?.status === "blocked";
          const isApproved = approved.includes(step.id);
          return (
            <li key={step.id} className="command-step">
              <div className="command-step-head">
                <Text size="secondary" tone="primary" leading="inherit">
                  {step.summary}
                </Text>
                <Text size="caption" tone="secondary" leading="inherit">
                  {stepStatusLabel(step, result, isApproved)}
                </Text>
              </div>
              {result?.message && !failed ? (
                <Text
                  size="caption"
                  tone="secondary"
                  leading="inherit"
                  className="command-step-reason"
                >
                  {result.message}
                </Text>
              ) : null}
              {!result && step.reason ? (
                <Text
                  size="caption"
                  tone="secondary"
                  leading="inherit"
                  className="command-step-reason"
                >
                  {step.reason}
                </Text>
              ) : null}
              {pending.includes(step.id) ? (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={approvalDisabled}
                  disabledReason={waitReason}
                  onClick={() => onApprove([step.id])}
                >
                  {t("Approve")}
                </Button>
              ) : null}
              {failed && result.message ? (
                <ErrorDetails
                  title={step.summary}
                  detail={redactDiagnosticText(`${step.action}\n${result.message}`)}
                />
              ) : (
                <TechnicalDetails>
                  <Code>{step.action}</Code>
                </TechnicalDetails>
              )}
            </li>
          );
        })}
      </ol>
      <div className="command-plan-actions">
        {pending.length > 0 ? (
          <Button
            variant="secondary"
            size="sm"
            disabled={approvalDisabled}
            disabledReason={waitReason}
            onClick={() => onApprove(pending)}
          >
            {t("Approve all")}
          </Button>
        ) : null}
        <Button
          variant="primary"
          size="sm"
          loading={busy}
          disabled={disabled}
          disabledReason={disabled ? waitReason : undefined}
          onClick={onRun}
        >
          {t("Run plan")}
        </Button>
      </div>
    </Surface>
  );
}
