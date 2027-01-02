import { t } from "../../../shared/i18n/core";
import {
  AUTOMATION_POST_EVENTS_CAPABILITY,
  LEGACY_AUTOMATION_EVENTS,
  POST_AUTOMATION_EVENTS,
} from "../../../shared/model/host-contracts/automations";
import type { AutomationTemplate } from "./automationTemplates";
import type { AutomationTriggerKind } from "./automations";
import { HOST_AUTOMATION_PROJECT_SCAN, type HostAutomationEvent } from "./hostAutomations";

export const HOST_TRIGGERS_CAPABILITY = "automations.triggers.v1";
/** Task creation and review, social and GitHub events. */
export const HOST_EVENTS_CAPABILITY = "automations.events.v1";

/** The events a Host runs automations on, with the template trigger (`kind:from`) each one serves. */
export const HOST_EVENTS: readonly {
  value: HostAutomationEvent;
  kind: AutomationTriggerKind;
  from?: string;
  label: () => string;
}[] = [
  { value: "task.created", kind: "tasks", from: "task_created", label: () => t("Task created") },
  {
    value: "task.finished",
    kind: "tasks",
    from: "task_completed",
    label: () => t("Task finished"),
  },
  { value: "task.blocked", kind: "tasks", from: "task_blocked", label: () => t("Task blocked") },
  {
    value: "task.review",
    kind: "tasks",
    from: "task_review",
    label: () => t("Task ready for review"),
  },
  { value: "session.waiting", kind: "tasks", label: () => t("Session waiting") },
  { value: "automation.failed", kind: "tasks", label: () => t("Automation failed") },
  {
    value: "social.message_received",
    kind: "social",
    from: "message_received",
    label: () => t("Message received"),
  },
  {
    value: "social.comment_received",
    kind: "social",
    from: "comment_received",
    label: () => t("Comment received"),
  },
  {
    value: "social.post_published",
    kind: "social",
    from: "post_published",
    label: () => t("Post published"),
  },
  {
    value: "social.post_failed",
    kind: "social",
    from: "post_failed",
    label: () => t("Post failed"),
  },
  {
    value: "github.pull_request_opened",
    kind: "github",
    from: "pull_request_opened",
    label: () => t("Pull request opened"),
  },
  {
    value: "github.draft_opened",
    kind: "github",
    from: "draft_opened",
    label: () => t("Draft opened"),
  },
  {
    value: "github.issue_opened",
    kind: "github",
    from: "issue_opened",
    label: () => t("Issue opened"),
  },
];

export const hostEvent = (value: HostAutomationEvent) =>
  HOST_EVENTS.find((event) => event.value === value)!;
export const hostEventLabel = (value: HostAutomationEvent) => hostEvent(value).label();

/** The Host event a template's trigger means; none for a schedule or an event no Host reports. */
export function templateHostEvent(
  trigger: AutomationTemplate["trigger"],
): HostAutomationEvent | undefined {
  return HOST_EVENTS.find((event) => event.kind === trigger.kind && event.from === trigger.event)
    ?.value;
}

export function hostRunsEvent(event: HostAutomationEvent, capabilities: readonly string[]) {
  if (POST_AUTOMATION_EVENTS.some((added) => added === event))
    return capabilities.includes(AUTOMATION_POST_EVENTS_CAPABILITY);
  return capabilities.includes(
    LEGACY_AUTOMATION_EVENTS.some((known) => known === event)
      ? HOST_TRIGGERS_CAPABILITY
      : HOST_EVENTS_CAPABILITY,
  );
}

/** Whether the Host can run the template; an event or Project scan also needs a project. */
export function templateOffered(
  template: Pick<AutomationTemplate, "id" | "trigger">,
  capabilities: readonly string[],
  hasProject: boolean,
): boolean {
  if (template.trigger.kind === "time") {
    if (template.id === "project-scan")
      return hasProject && capabilities.includes(HOST_AUTOMATION_PROJECT_SCAN);
    return true;
  }
  const event = templateHostEvent(template.trigger);
  return hasProject && event !== undefined && hostRunsEvent(event, capabilities);
}
