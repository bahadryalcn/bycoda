import type { Attachment } from "../../sessions/public/attachments";
import type {
  ModelRoutingItemChoice,
  ModelRoutingTarget,
} from "../../../shared/model/host-contracts/model-routing";
import type { WorkExecutor, WorkHelpers } from "../../../shared/model/host-contracts/work-executor";
import type { Recipe, RecipeInstance } from "./automationRecipe";
import { dateTimeFormat } from "../../../shared/lib/intl";
import { formatDate, getLocale, t } from "../../../shared/i18n/core";
import type { HarnessId, RuntimeMode } from "../../sessions/model/session";
import type { SshRunStatus } from "../../connections/model/sshRunbooks";
import type { AutomationRunReason } from "../../../shared/model/host-contracts/automations";
import type { HostAutomation } from "./hostAutomations";
import { hostEventLabel } from "./hostEvents";
import {
  isScheduleKind,
  latestOverdueOccurrence,
  nextAutomationRunAt,
  parseTime,
  type AutomationScheduleKind,
} from "./automationSchedule";

export {
  isScheduleKind,
  nextAutomationRunAt,
  type AutomationScheduleKind,
} from "./automationSchedule";

export type AutomationWorkspaceMode = "current" | "worktree" | "existing";
export type AutomationTriggerKind =
  | "time"
  | "github"
  | "linear"
  | "jira"
  | "gitlab"
  | "azuredevops"
  | "tasks"
  | "social";

export type AutomationTrigger = {
  id: string;
  kind: AutomationTriggerKind;
  event: string;
  scheduleKind: AutomationScheduleKind;
  minute: number;
  time: string;
  dayOfWeek: number;
  repos: string[];
  repo: string;
  branch: string;
  actor: string;
  /** For label-added events: the label to wait for. Empty means any label. */
  label: string;
};

export type AutomationRunStatus =
  | "pending"
  | "running"
  | "succeeded"
  | "failed"
  | "skipped"
  | "cancelled";

const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

export type Automation = {
  attachments?: Attachment[];
  hostTrigger?: import("./hostAutomations").HostAutomationInput["trigger"];
  hostTemplate?: import("./hostAutomations").HostAutomationInput["template"];
  /** A one-time Host automation's run time; its time trigger is then only a placeholder. */
  hostRunAt?: number;
  /** Absent on legacy agent automations. SSH runbooks require native review. */
  executor?: "agent" | "ssh";
  sshRunbook?: {
    revision: number;
    script: string;
    shell: "posix" | "powershell";
    targetIds: string[];
    limits: { concurrency: number; timeoutSeconds: number };
  };
  id: string;
  name: string;
  prompt: string;
  harness: HarnessId;
  providerAccountId?: string;
  modelChoice?: ModelRoutingItemChoice;
  /** Who runs each background occurrence; absent is one agent. */
  workExecutor?: WorkExecutor;
  /** Subagents and advisor; absent follows Settings > Models. */
  workHelpers?: WorkHelpers;
  /** Ordered steps each background occurrence runs instead of one prompt. */
  workRecipe?: Recipe;
  model: string;
  modelSettings?: Record<string, string>;
  cwd: string;
  workspaceMode?: AutomationWorkspaceMode;
  worktreeCwd?: string;
  sessionFolderId?: string;
  reuseSession: boolean;
  runtimeMode: RuntimeMode;
  triggerKind: AutomationTriggerKind;
  triggerEvent: string;
  scheduleKind: AutomationScheduleKind;
  minute: number;
  time: string;
  dayOfWeek: number;
  triggers?: AutomationTrigger[] | null;
  missedRunGraceMinutes: number;
  /** Zero/missing run time inherits the Host routing default; zero daily runs means no limit. */
  maxRunMinutes?: number;
  maxRunsPerDay?: number;
  enabled: boolean;
  nextRunAt: number;
  lastRunAt?: number;
  lastRunStatus?: AutomationRunStatus;
  lastRunError?: string;
  lastSessionId?: string;
  createdAt: number;
  updatedAt: number;
  /** Set when a machine's host stores and runs this automation on its own
   * schedule, instead of this app. See hostAutomationClient.ts. */
  host?: AutomationHost;
};

export type AutomationHost = {
  machineId: string;
  /** Captured with the guarded Host list response; absent on legacy cache rows. */
  environmentId?: string;
  machineName: string;
  /** The host's ID for the project folder. */
  projectId: string;
  /** A run is going and its session is waiting on an approval or a question. */
  needsInput?: boolean;
  /** The Host's own record as listed, kept exactly so a write that rebuilds the
   * automation can name what it was based on. Absent on legacy cache rows. */
  configuration?: HostAutomation;
  /** The machine did not answer; this is what it last reported. */
  stale?: boolean;
};

export type AutomationUpsert = Omit<
  Automation,
  | "lastRunAt"
  | "lastRunStatus"
  | "lastRunError"
  | "lastSessionId"
  | "createdAt"
  | "updatedAt"
  | "host"
>;

export type AutomationRunTrigger = "scheduled" | "manual" | "event";

export type AutomationRun = {
  taskId?: string;
  /** The epic a plan automation's occurrence created. */
  epicId?: string;
  /** A recipe occurrence: its version, step results and why it stopped. */
  recipe?: RecipeInstance;
  execution?: ModelRoutingTarget;
  maxRunMinutes?: number;
  workspaceId?: string;
  activityId?: string;
  executor?: "agent" | "ssh";
  /** Metadata only; scripts, output and credentials are not run history. */
  sshExecution?: SshRunStatus;
  id: string;
  automationId: string;
  trigger: AutomationRunTrigger;
  scheduledFor: number;
  createdAt: number;
  startedAt?: number;
  completedAt?: number;
  status: AutomationRunStatus;
  sessionId?: string;
  error?: string;
  /** Structured skip/failure reason reported by the Host. */
  reason?: AutomationRunReason;
  /** A background run's session is waiting on an approval or a question. */
  needsInput?: boolean;
  /** Stop was requested for this run and is still settling on the Host. */
  cancellationRequested?: boolean;
  eventKey?: string;
  eventKind?: AutomationTriggerKind;
  event?: string;
  prompt?: string;
};

export type DueAutomationRun = {
  automation: Automation;
  run: AutomationRun;
};

export function formatAutomationRunAt(at: number): string {
  if (!Number.isFinite(at) || at <= 0) return "—";
  const date = new Date(at);
  const month = formatDate(date, { month: "short" });
  const time = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  return `${date.getDate()} ${month}, ${time}`;
}

export function formatAutomationRunDuration(
  run: Pick<AutomationRun, "status" | "createdAt" | "startedAt" | "completedAt">,
  now = Date.now(),
): string {
  const live = run.status === "pending" || run.status === "running";
  const start = run.startedAt ?? (run.status === "pending" ? undefined : run.createdAt);
  const end = run.completedAt ?? (live && start ? now : undefined);
  if (!start || end == null || end < start) return "—";
  const minutes = Math.floor((end - start) / 60_000);
  if (minutes < 1) return "< 1m";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours}h ${rest}m` : `${hours}h`;
}

/**
 * Plain localized explanation of why an automation run was skipped or failed.
 * Supports both structured Host `reason` codes and older Host responses that
 * only recorded the diagnostic `error` string.
 */
export function automationRunReasonText(
  run: Pick<AutomationRun, "reason" | "error">,
): string | undefined {
  switch (run.reason) {
    case "no_eligible_model":
      return t(
        "No eligible model was available. Check your model limits and connected accounts in Settings.",
      );
    case "previous_run_active":
      return t("The previous run was still active.");
    case "previous_run_waiting":
      return t("The previous run was waiting for your answer.");
    case "open_proposal_limit":
      return t("The open proposal limit was reached.");
    case "scan_session_missing":
      return t("The scan session was not found.");
    default:
      if (run.error?.startsWith("Skipped: no eligible automation model")) {
        return t(
          "No eligible model was available. Check your model limits and connected accounts in Settings.",
        );
      }
      return undefined;
  }
}

export type AutomationDraft = {
  attachments?: Attachment[];
  hostTrigger?: import("./hostAutomations").HostAutomationInput["trigger"];
  hostTemplate?: import("./hostAutomations").HostAutomationInput["template"];
  /** A one-time Host automation's run time, saved back as `scheduleKind: "once"`. */
  hostRunAt?: number;
  /** The Host record this edit opened; the save names it, so a newer edit elsewhere is refused. */
  hostConfiguration?: HostAutomation;
  /** A Host automation that plans an epic each run; absent makes a task. */
  hostAction?: "plan";
  /** Whether a Host automation's work is reviewed; absent follows the one work default. */
  hostReview?: boolean;
  hostMachineId?: string;
  /** Identity minted when a new background draft starts; a retried create reuses it. */
  hostCreateId?: string;
  id?: string;
  name: string;
  prompt: string;
  harness: HarnessId;
  providerAccountId?: string;
  modelChoice?: ModelRoutingItemChoice;
  workExecutor?: WorkExecutor;
  workHelpers?: WorkHelpers;
  workRecipe?: Recipe;
  model: string;
  modelSettings: Record<string, string>;
  cwd: string;
  workspaceMode?: AutomationWorkspaceMode;
  worktreeCwd: string;
  sessionFolderId: string;
  reuseSession: boolean;
  runtimeMode: RuntimeMode;
  triggerKind: AutomationTriggerKind;
  triggerEvent: string;
  scheduleKind: AutomationScheduleKind;
  minute: number;
  time: string;
  dayOfWeek: number;
  triggers: AutomationTrigger[];
  missedRunGraceMinutes: number;
  maxRunMinutes: number;
  maxRunsPerDay: number;
  /** Stored and run by the project machine's host, with no desktop open. */
  runInBackground: boolean;
  /** The owner's own background switch on a new draft; it outlasts a trigger that forces it. */
  backgroundChosen?: boolean;
  enabled: boolean;
};

/** Day numbers as stored: 0 is Sunday. */
export const AUTOMATION_WEEKDAYS = [0, 1, 2, 3, 4, 5, 6] as const;

/** The weekday's full name in the app language. 2023-01-01 was a Sunday. */
export function automationWeekdayName(day: number): string {
  return formatDate(new Date(2023, 0, 1 + (((day % 7) + 7) % 7 || 0)), { weekday: "long" });
}

export function createAutomationTrigger(
  kind: AutomationTriggerKind,
  event: string,
  extras: Partial<AutomationTrigger> = {},
): AutomationTrigger {
  return {
    id: extras.id ?? crypto.randomUUID(),
    kind,
    event,
    scheduleKind:
      extras.scheduleKind ?? (kind === "time" && isScheduleKind(event) ? event : "weekdays"),
    minute: extras.minute ?? 0,
    time: extras.time ?? "09:00",
    dayOfWeek: extras.dayOfWeek ?? 1,
    repos: extras.repos ?? [],
    repo: extras.repo ?? "",
    branch: extras.branch ?? "",
    actor: extras.actor ?? "anyone",
    label: extras.label ?? "",
  };
}

export function automationTriggers(
  automation: Pick<
    Automation,
    | "id"
    | "triggers"
    | "triggerKind"
    | "triggerEvent"
    | "scheduleKind"
    | "minute"
    | "time"
    | "dayOfWeek"
  >,
): AutomationTrigger[] {
  if (automation.triggers) return automation.triggers;
  return [
    createAutomationTrigger(
      automation.triggerKind,
      automation.triggerEvent || automation.scheduleKind,
      {
        id: `${automation.id}:legacy`,
        scheduleKind: automation.scheduleKind,
        minute: automation.minute,
        time: automation.time,
        dayOfWeek: automation.dayOfWeek,
      },
    ),
  ];
}

export function applyTriggers(
  draft: AutomationDraft,
  triggers: AutomationTrigger[],
): AutomationDraft {
  const primary = triggers.find((trigger) => trigger.kind === "time") ?? triggers[0];
  return {
    ...draft,
    triggers,
    triggerKind: primary?.kind ?? "time",
    triggerEvent: primary?.event ?? "",
    scheduleKind: primary?.scheduleKind ?? "weekdays",
    minute: primary?.minute ?? 0,
    time: primary?.time ?? "09:00",
    dayOfWeek: primary?.dayOfWeek ?? 1,
  };
}

export function nextTriggersRunAt(
  triggers: readonly AutomationTrigger[],
  after = Date.now(),
): number {
  const times = triggers.filter((trigger) => trigger.kind === "time");
  if (times.length === 0) return after + YEAR_MS;
  return Math.min(...times.map((trigger) => nextAutomationRunAt(trigger, after)));
}

export function overdueTriggerOccurrences(
  triggers: readonly AutomationTrigger[],
  firstRunAt: number,
  now: number,
): Array<{ scheduledFor: number; nextRunAt: number }> {
  const latest = latestOverdueOccurrence(
    (after) => nextTriggersRunAt(triggers, after),
    firstRunAt,
    now,
  );
  return latest ? [latest] : [];
}

export function gmtOffsetLabel(date = new Date()): string {
  const minutes = -date.getTimezoneOffset();
  const sign = minutes >= 0 ? "+" : "-";
  const absolute = Math.abs(minutes);
  const hours = Math.floor(absolute / 60);
  const rest = absolute % 60;
  return rest === 0 ? `GMT${sign}${hours}` : `GMT${sign}${hours}:${String(rest).padStart(2, "0")}`;
}

export function nextRunPreview(at: number): string {
  const date = new Date(at);
  const day = formatDate(date, { weekday: "short", day: "numeric", month: "short" }).replace(
    /,/g,
    "",
  );
  const time = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  const zone =
    dateTimeFormat(getLocale(), { timeZoneName: "short" })
      .formatToParts(date)
      .find((part) => part.type === "timeZoneName")?.value ?? gmtOffsetLabel(date);
  return t("Next run {p0}", { p0: `${day}, ${time} ${zone}` });
}

export function automationScheduleLabel(
  automation: Pick<Automation, "scheduleKind" | "minute" | "time" | "dayOfWeek" | "hostTrigger"> &
    Partial<Pick<Automation, "hostRunAt">>,
): string {
  if (automation.hostRunAt !== undefined)
    return t("Once, {p0}", {
      p0: formatDate(automation.hostRunAt, { dateStyle: "medium", timeStyle: "short" }),
    });
  if (automation.hostTrigger?.kind === "continuous")
    return `${t("Continuous")}, ${t("{p0} min", { p0: automation.hostTrigger.minimumGapMinutes })}`;
  if (automation.hostTrigger?.kind === "event") return hostEventLabel(automation.hostTrigger.event);
  const time = formatClock(automation.time);
  if (automation.scheduleKind === "hourly")
    return t("Hourly at :{p0}", { p0: String(automation.minute).padStart(2, "0") });
  if (automation.scheduleKind === "daily") return t("Daily at {p0}", { p0: time });
  if (automation.scheduleKind === "weekdays") return t("Weekdays at {p0}", { p0: time });
  return t("Weekly on {p0} at {p1}", { p0: automationWeekdayName(automation.dayOfWeek), p1: time });
}

export function newAutomationDraft(
  cwd: string,
  harness: HarnessId,
  model: string,
): AutomationDraft {
  return {
    name: "",
    prompt: "",
    harness,
    model,
    modelSettings: {},
    cwd,
    worktreeCwd: "",
    sessionFolderId: "",
    reuseSession: false,
    runtimeMode: "auto",
    triggerKind: "time",
    triggerEvent: "",
    scheduleKind: "weekdays",
    minute: 0,
    time: "09:00",
    dayOfWeek: 1,
    triggers: [],
    missedRunGraceMinutes: 720,
    maxRunMinutes: 0,
    maxRunsPerDay: 0,
    runInBackground: true,
    enabled: true,
  };
}

export function draftFromTemplate(
  cwd: string,
  harness: HarnessId,
  model: string,
  template: {
    name: string;
    prompt: string;
    trigger: {
      kind: AutomationTriggerKind;
      event: string;
      scheduleKind?: AutomationScheduleKind;
      time?: string;
      dayOfWeek?: number;
      minute?: number;
    };
  },
): AutomationDraft {
  const draft = newAutomationDraft(cwd, harness, model);
  const trigger = createAutomationTrigger(template.trigger.kind, template.trigger.event, {
    scheduleKind: template.trigger.scheduleKind,
    time: template.trigger.time,
    dayOfWeek: template.trigger.dayOfWeek,
    minute: template.trigger.minute,
  });
  return applyTriggers(
    {
      ...draft,
      name: template.name,
      prompt: template.prompt,
    },
    [trigger],
  );
}

export function draftFromAutomation(automation: Automation): AutomationDraft {
  const hostReview = automation.host?.configuration?.review;
  return {
    id: automation.id,
    hostTrigger: automation.hostTrigger,
    hostTemplate: automation.hostTemplate,
    hostRunAt: automation.hostRunAt,
    hostConfiguration: automation.host?.configuration,
    ...(automation.host?.configuration?.action === "plan" ? { hostAction: "plan" as const } : {}),
    ...(hostReview === undefined ? {} : { hostReview }),
    hostMachineId: automation.host?.machineId,
    name: automation.name,
    prompt: automation.prompt,
    ...(automation.attachments ? { attachments: automation.attachments } : {}),
    harness: automation.harness,
    providerAccountId: automation.providerAccountId,
    modelChoice: automation.modelChoice,
    workExecutor: automation.workExecutor,
    workHelpers: automation.workHelpers,
    workRecipe: automation.workRecipe,
    model: automation.model,
    modelSettings: automation.modelSettings ?? {},
    cwd: automation.cwd,
    workspaceMode: automation.workspaceMode,
    worktreeCwd: automation.worktreeCwd ?? "",
    sessionFolderId: automation.sessionFolderId ?? "",
    reuseSession: automation.reuseSession,
    runtimeMode: automation.runtimeMode,
    triggerKind: automation.triggerKind,
    triggerEvent: automation.triggerEvent,
    scheduleKind: automation.scheduleKind,
    minute: automation.minute,
    time: automation.time,
    dayOfWeek: automation.dayOfWeek,
    triggers: automationTriggers(automation),
    missedRunGraceMinutes: automation.missedRunGraceMinutes,
    maxRunMinutes: automation.maxRunMinutes ?? 0,
    maxRunsPerDay: automation.maxRunsPerDay ?? 0,
    runInBackground: true,
    enabled: automation.enabled,
  };
}

function formatClock(value: string): string {
  const [hour, minute] = parseTime(value);
  return formatDate(new Date(2000, 0, 1, hour, minute), { hour: "numeric", minute: "2-digit" });
}
