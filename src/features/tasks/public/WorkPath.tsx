import { useT } from "../../../shared/i18n";
import { Text } from "../../../shared/ui/Text";
import {
  ArrowRight,
  Bot,
  CheckCircle,
  CheckList,
  Clock,
  GitBranch,
  WandSparkles,
  UsersRound,
} from "../../../shared/ui/icons";

/** An ordered explanation, never a claim that a step has run. */
export function WorkPath({
  steps,
}: {
  steps: readonly (
    | "task"
    | "tasks"
    | "agent"
    | "auto"
    | "automation"
    | "crew"
    | "plan"
    | "approval"
    | "review"
    | "final"
    | "later"
  )[];
}) {
  const t = useT();
  const nodes = {
    task: [CheckList, t("Task")],
    tasks: [CheckList, t("Tasks")],
    agent: [Bot, t("Agent")],
    auto: [WandSparkles, t("Auto")],
    automation: [Clock, t("Automation")],
    crew: [UsersRound, t("Crew")],
    plan: [GitBranch, t("Plan")],
    approval: [CheckCircle, t("Plan approval")],
    review: [CheckCircle, t("Review")],
    final: [CheckCircle, t("Final review")],
    later: [Clock, t("Later")],
  } as const;
  return (
    <ol
      aria-label={t("How it works")}
      className="flex min-w-0 basis-full flex-wrap items-center justify-center gap-x-2 gap-y-1 py-1"
    >
      {steps.map((step, index) => {
        const [Icon, label] = nodes[step];
        return (
          <li key={step} className="flex min-w-0 items-center gap-2">
            {index > 0 ? (
              <Text tone="muted">
                <ArrowRight aria-hidden className="icon-xs rtl:rotate-180" />
              </Text>
            ) : null}
            <Text size="secondary" tone="secondary" className="flex min-w-0 items-center gap-1.5">
              <Icon aria-hidden className="icon-sm shrink-0" />
              {label}
            </Text>
          </li>
        );
      })}
    </ol>
  );
}
