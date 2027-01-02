import { recipeStepTitle } from "./automationRecipe";
import { automationName } from "./automationDraftRules";
import { automationTitleHints } from "../../../shared/model/automationTitles";
import { dateTimeFormat } from "../../../shared/i18n";
import { workFileRefs } from "../../tasks/public/workFileRefs";
import { withWorkFiles } from "../../tasks/public/workFiles";
import { invoke } from "@tauri-apps/api/core";
import { remoteRequest } from "../../connections/model/connections";
import { isLocalSyncMachine, thisComputerFirst } from "../../connections/model/localSync";
import {
  isRemoteProvider,
  type HostProject,
  type RemoteAttachment,
  type RemoteMachine,
} from "../../connections/model/protocol";
import { parseRemotePath, remotePath } from "../../connections/model/remoteProjects";
import { pathKey } from "../../../shared/lib/paths";
import type { AutomationSchedule } from "./automationSchedule";
import {
  collectMachineResults,
  machineDisplayName,
  type LastGoodLists,
  type MachineResult,
} from "./machineResults";
import { sharedMachineListReads } from "./machineListReads";
import { invalidateMachineSnapshot, machineCapabilities, machineProjects } from "./machineSnapshot";
import {
  createAutomationTrigger,
  type Automation,
  type AutomationDraft,
  type AutomationRun,
} from "./automations";
import {
  HOST_AUTOMATIONS,
  HOST_AUTOMATION_ROOM,
  HOST_AUTOMATION_PROJECT_TASKS,
  HOST_AUTOMATION_PROJECT_SCAN,
  HOST_AUTOMATION_RECIPES,
  type HostAutomation,
  type HostAutomationInput,
  type HostAutomationRun,
} from "./hostAutomations";
import { hostRunsEvent } from "./hostEvents";
import { describeRemoteError } from "../../connections/public/remoteFailure";

export const BACKGROUND_TRIGGER_ERROR =
  "A background automation runs on one schedule. Remove the other triggers.";
export const BACKGROUND_MACHINE_ERROR =
  "This project’s machine isn’t connected, or its bycoda Host needs an update.";

export type HostSchedulePreview = { timeZone: string; nextRunAt: number };

export async function previewHostAutomation(machineId: string, schedule: AutomationSchedule) {
  const preview = await remoteRequest<HostSchedulePreview>(machineId, "automations.preview", {
    schedule: {
      scheduleKind: schedule.scheduleKind,
      minute: schedule.minute,
      time: schedule.time,
      dayOfWeek: schedule.dayOfWeek,
    },
  });
  if (!preview || typeof preview.timeZone !== "string" || !Number.isFinite(preview.nextRunAt))
    throw new Error("Host schedule preview unavailable");
  // Validate the host's IANA zone before the render path formats its instant.
  dateTimeFormat(undefined, { timeZone: preview.timeZone }).format(preview.nextRunAt);
  return preview;
}

/** Machines whose host does background work on its own, this computer's
 * included. `capability` is what the host must advertise: automations unless
 * another kind of background work is asked for. */
/** What each saved machine answered: whether its host does this kind of
 * background work, is too old for it, or could not be reached. Names use
 * "this computer" for the local host. */
export type MachineReach = {
  capable: RemoteMachine[];
  outdated: string[];
  unreachable: string[];
  /** The machines behind `unreachable`, for keeping their last-known cards. */
  unreachableMachines: RemoteMachine[];
  /** Actual probe failures, retained for the board retry notice. */
  unreachableErrors?: Record<string, string>;
  /** Raw probe failure values per machine ID, for structured connection classification. */
  unreachableFailures?: Record<string, unknown>;
};

export async function probeMachines(
  capability: string = HOST_AUTOMATIONS,
  fresh = false,
): Promise<MachineReach> {
  const machines = await invoke<RemoteMachine[]>("remote_machines");
  const reach: MachineReach = {
    capable: [],
    outdated: [],
    unreachable: [],
    unreachableMachines: [],
    unreachableErrors: {},
    unreachableFailures: {},
  };
  const answers = await Promise.all(
    thisComputerFirst(Array.isArray(machines) ? machines : []).map(async (machine) => {
      try {
        // Shared with every other board and notification round in flight.
        const advertised = await machineCapabilities(machine, fresh);
        return { machine, capable: advertised.includes(capability) };
      } catch (error) {
        const described = describeRemoteError(error);
        const message =
          described.details && described.details !== described.message
            ? `${described.message} (${described.details})`
            : described.message;
        return {
          machine,
          capable: null,
          error: message,
          failure: error,
        };
      }
    }),
  );
  for (const { machine, capable, error, failure } of answers) {
    const name = machineDisplayName(machine);
    if (capable) reach.capable.push(machine);
    else if (capable === false) reach.outdated.push(name);
    else {
      reach.unreachable.push(name);
      reach.unreachableMachines.push(machine);
      reach.unreachableErrors![machine.id] = error ?? "The machine is not reachable.";
      if (failure !== undefined) reach.unreachableFailures![machine.id] = failure;
    }
  }
  return reach;
}

export async function backgroundMachines(
  capability: string = HOST_AUTOMATIONS,
  fresh = false,
): Promise<RemoteMachine[]> {
  return (await probeMachines(capability, fresh)).capable;
}

/** The machine that would run a background automation for the project at
 * `cwd`: the project's own machine, or this computer's host for a local one. */
export function backgroundMachineFor(
  machines: readonly RemoteMachine[],
  cwd: string,
): RemoteMachine | undefined {
  const remote = parseRemotePath(cwd);
  return remote
    ? machines.find((machine) => machine.environmentId === remote.environmentId)
    : machines.find(isLocalSyncMachine);
}

/** How this desktop addresses a host project: a plain path when the host is
 * this computer, a `remote://` path otherwise. */
export function hostProjectCwd(machine: RemoteMachine, project: HostProject): string {
  return isLocalSyncMachine(machine) ? project.cwd : remotePath(machine.environmentId, project.cwd);
}

/** The host's record of the project at `cwd`, registered there if it is new
 * to that host. */
export async function hostProjectFor(machine: RemoteMachine, cwd: string): Promise<HostProject> {
  const hostPath = parseRemotePath(cwd)?.hostPath ?? cwd;
  const projects = await machineProjects(machine);
  const known = projects.find((entry) => pathKey(entry.cwd) === pathKey(hostPath));
  if (known) return known;
  const opened = await remoteRequest<HostProject>(machine.id, "projects.open", {
    cwd: hostPath,
  });
  invalidateMachineSnapshot(machine.id);
  return opened;
}

export function automationFromHost(
  machine: RemoteMachine,
  cwd: string,
  host: HostAutomation,
): Automation {
  // The local draft has no one-time kind; `hostRunAt` carries it and the time trigger only
  // shows the run's local time.
  const scheduleKind = host.scheduleKind === "once" ? "daily" : host.scheduleKind;
  return {
    id: host.id,
    hostTrigger: host.trigger,
    hostTemplate: host.template,
    ...(host.scheduleKind === "once" ? { hostRunAt: host.runAt } : {}),
    name: host.name,
    prompt: host.prompt,
    ...workFileRefs(host.attachments),
    harness: host.harness,
    providerAccountId: host.providerAccountId,
    modelChoice: host.modelChoice,
    workExecutor: host.executor,
    workHelpers: host.helpers,
    workRecipe: host.recipe,
    model: host.model,
    modelSettings: host.modelSettings,
    cwd,
    ...(typeof host.isolate === "boolean"
      ? { workspaceMode: host.isolate ? ("worktree" as const) : ("current" as const) }
      : {}),
    reuseSession: false,
    runtimeMode: host.runtimeMode,
    triggerKind: "time",
    triggerEvent: "",
    scheduleKind,
    minute: host.minute,
    time: host.time,
    dayOfWeek: host.dayOfWeek,
    triggers: [
      createAutomationTrigger("time", scheduleKind, {
        id: `${host.id}:time`,
        scheduleKind,
        minute: host.minute,
        time: host.time,
        dayOfWeek: host.dayOfWeek,
      }),
    ],
    missedRunGraceMinutes: host.missedRunGraceMinutes ?? 720,
    maxRunMinutes: host.maxRunMinutes,
    maxRunsPerDay: host.maxRunsPerDay,
    enabled: host.enabled,
    nextRunAt: host.nextRunAt,
    lastRunAt: host.lastRunAt,
    lastRunStatus: host.lastRunStatus,
    lastRunError: host.lastRunError,
    lastSessionId: host.lastSessionId,
    createdAt: host.createdAt,
    updatedAt: host.updatedAt,
    host: {
      machineId: machine.id,
      environmentId: machine.environmentId,
      machineName: machineDisplayName(machine),
      projectId: host.projectId,
      configuration: structuredClone(host),
      ...(host.needsInput ? { needsInput: true } : {}),
    },
  };
}

/** What the host stores for a draft. Throws when the draft uses something a
 * background automation cannot do. */
export function hostAutomationFromDraft(
  draft: AutomationDraft,
  id: string,
  projectId: string,
): HostAutomationInput {
  const [trigger, ...others] = draft.triggers;
  if (!draft.hostTrigger && (!trigger || trigger.kind !== "time" || others.length > 0))
    throw new Error(BACKGROUND_TRIGGER_ERROR);
  if (!isRemoteProvider(draft.harness)) throw new Error("This agent cannot run in the background.");
  return {
    id,
    ...(draft.hostTrigger ? { trigger: draft.hostTrigger } : {}),
    ...(draft.hostTemplate ? { template: draft.hostTemplate } : {}),
    missedRunGraceMinutes: draft.missedRunGraceMinutes,
    name: automationName(draft),
    prompt: draft.prompt,
    ...workFileRefs(draft.attachments),
    projectId,
    harness: draft.harness,
    providerAccountId: draft.providerAccountId,
    modelChoice: draft.modelChoice,
    // Who runs it, helpers and the worktree need a project; a General automation has none.
    ...(projectId && draft.workExecutor && draft.workExecutor.kind !== "agent"
      ? { executor: draft.workExecutor }
      : {}),
    ...(projectId && draft.workHelpers && draft.workHelpers.mode !== "settings"
      ? { helpers: draft.workHelpers }
      : {}),
    ...(draft.workRecipe
      ? {
          recipe: {
            ...draft.workRecipe,
            steps: draft.workRecipe.steps.map((step) => ({
              ...step,
              title: recipeStepTitle(step),
              ...(step.kind === "task" ? workFileRefs(step.attachments) : {}),
            })),
          },
        }
      : {}),
    // An edit keeps what each run makes and whether it is reviewed.
    ...(draft.hostAction ? { action: draft.hostAction } : {}),
    ...(draft.hostReview === undefined ? {} : { review: draft.hostReview }),
    model: draft.model,
    modelSettings: draft.modelSettings,
    runtimeMode: draft.runtimeMode,
    ...(draft.hostRunAt !== undefined
      ? { scheduleKind: "once" as const, runAt: draft.hostRunAt }
      : { scheduleKind: trigger?.scheduleKind ?? draft.scheduleKind }),
    minute: trigger?.minute ?? draft.minute,
    time: trigger?.time ?? draft.time,
    dayOfWeek: trigger?.dayOfWeek ?? draft.dayOfWeek,
    ...(!projectId
      ? {}
      : draft.workspaceMode === "worktree"
        ? { isolate: true }
        : draft.workspaceMode === "current"
          ? { isolate: false }
          : {}),
    maxRunMinutes: draft.maxRunMinutes,
    maxRunsPerDay: draft.maxRunsPerDay,
    enabled: draft.enabled,
  };
}

const lastHostAutomations: LastGoodLists<Automation> = new Map();
const hostAutomationReads = sharedMachineListReads<Automation>();

/** Forgets the shared automation reads of a machine whose list this desktop
 * changed (or may have changed), so the next read asks the Host again. */
export function invalidateHostAutomationReads(machineId: string) {
  hostAutomationReads.invalidate(machineId);
}

/** Each machine's background automations. A machine that does not answer keeps
 * its last successful list, flagged stale; `down` machines are not asked.
 * Concurrent reads of one machine share a request; `maxAgeMs` lets a background
 * reader reuse an answer that recent, where a view reads fresh. */
export function listHostAutomationResults(
  machines: readonly RemoteMachine[],
  down: readonly RemoteMachine[] = [],
  options: { maxAgeMs?: number } = {},
): Promise<MachineResult<Automation>[]> {
  return collectMachineResults(
    lastHostAutomations,
    machines,
    (machine) => hostAutomationReads.read(machine, readHostAutomations, options.maxAgeMs),
    (automation) =>
      automation.host ? { ...automation, host: { ...automation.host, stale: true } } : automation,
    down,
  );
}

/** Every machine's background automations, last-known ones included. */
export async function listHostAutomations(
  machines: readonly RemoteMachine[],
  options: { maxAgeMs?: number } = {},
): Promise<Automation[]> {
  return (await listHostAutomationResults(machines, [], options)).flatMap((result) => result.data);
}

async function readHostAutomations(machine: RemoteMachine): Promise<Automation[]> {
  const [automations, projects] = await Promise.all([
    remoteRequest<HostAutomation[]>(
      machine.id,
      "automations.list",
      {},
      false,
      false,
      machine.environmentId,
    ),
    remoteRequest<HostProject[]>(
      machine.id,
      "projects.list",
      {},
      false,
      false,
      machine.environmentId,
    ),
  ]);
  return automations.flatMap((automation) => {
    const project = projects.find((entry) => entry.id === automation.projectId);
    return [
      automationFromHost(machine, project ? hostProjectCwd(machine, project) : "", automation),
    ];
  });
}

/** Sends an automation write and drops the shared reads of its machine, even when the
 * outcome is unknown, so no later reader joins a read that began before it. */
export async function writeHostAutomation<T>(
  machineId: string,
  write: () => Promise<T>,
): Promise<T> {
  try {
    return await write();
  } finally {
    invalidateHostAutomationReads(machineId);
  }
}

function recipeFiles(recipe: AutomationDraft["workRecipe"]) {
  return (
    recipe?.steps.flatMap((step) => (step.kind === "task" ? (step.attachments ?? []) : [])) ?? []
  );
}

export async function saveHostAutomation(
  machines: readonly RemoteMachine[],
  draft: AutomationDraft,
  retained: readonly RemoteAttachment[] = [],
): Promise<Automation> {
  const machine = draft.hostMachineId
    ? machines.find((entry) => entry.id === draft.hostMachineId)
    : backgroundMachineFor(machines, draft.cwd);
  if (!machine || (draft.cwd && backgroundMachineFor(machines, draft.cwd)?.id !== machine.id))
    throw new Error(BACKGROUND_MACHINE_ERROR);
  const capabilities = await machineCapabilities(machine);
  if (!draft.cwd && !capabilities.includes(HOST_AUTOMATION_ROOM))
    throw new Error("Update this Host to run projectless automations.");
  if (draft.cwd && !capabilities.includes(HOST_AUTOMATION_PROJECT_TASKS))
    throw new Error("Update this Host to run project automations as Tasks.");
  if (draft.hostTrigger && !capabilities.includes("automations.triggers.v1"))
    throw new Error("Update this Host to use automation triggers.");
  if (draft.hostTrigger?.kind === "event" && !hostRunsEvent(draft.hostTrigger.event, capabilities))
    throw new Error("Update this Host to use this event.");
  if (draft.hostTemplate && !capabilities.includes(HOST_AUTOMATION_PROJECT_SCAN))
    throw new Error("Update this Host to use Project scan.");
  if (draft.workRecipe && !capabilities.includes(HOST_AUTOMATION_RECIPES))
    throw new Error("Update this Host to use recipes.");
  const project = draft.cwd ? await hostProjectFor(machine, draft.cwd) : undefined;
  const files = [...(draft.attachments ?? []), ...recipeFiles(draft.workRecipe)];
  if (files.length && !project) throw new Error("Choose a project to continue.");
  const previous = draft.hostConfiguration;
  const saved = await withWorkFiles(
    machine,
    files,
    () =>
      writeHostAutomation(machine.id, () =>
        remoteRequest<HostAutomation>(
          machine.id,
          "automations.save",
          {
            automation: {
              ...hostAutomationFromDraft(
                draft,
                draft.id ?? draft.hostCreateId ?? crypto.randomUUID(),
                project?.id ?? "",
              ),
              ...automationTitleHints(capabilities, draft.name, draft.workRecipe),
              ...(draft.hostConfiguration
                ? { expectedConfiguration: draft.hostConfiguration }
                : {}),
            },
          },
          false,
          true,
        ),
      ),
    [...retained, ...(previous?.attachments ?? []), ...recipeFiles(previous?.recipe)],
    capabilities,
  );
  return automationFromHost(machine, project ? hostProjectCwd(machine, project) : "", saved);
}

/** Pauses or resumes a background automation without rewriting anything else.
 * The save is built from the Host's record the board showed and names it as
 * `expectedConfiguration`, so an edit made elsewhere since the last poll is
 * refused by the Host (never written back over) and the caller reloads. */
export async function setHostAutomationEnabled(
  automation: Automation,
  enabled: boolean,
): Promise<void> {
  const configuration = automation.host?.configuration;
  if (!automation.host || !configuration)
    throw new Error(
      "Configuration changed in another client. Reopen it before saving; your changes have not been saved.",
    );
  const machineId = automation.host.machineId;
  await writeHostAutomation(machineId, () =>
    remoteRequest<HostAutomation>(
      machineId,
      "automations.save",
      {
        automation: {
          ...structuredClone(configuration),
          enabled,
          expectedConfiguration: configuration,
        },
      },
      false,
      true,
    ),
  );
}

export async function deleteHostAutomation(automation: Automation): Promise<void> {
  if (!automation.host) return;
  const machineId = automation.host.machineId;
  await writeHostAutomation(machineId, () =>
    remoteRequest(machineId, "automations.delete", { automationId: automation.id }, false, true),
  );
}

export function listHostAutomationRuns(automation: Automation): Promise<AutomationRun[]> {
  if (!automation.host) return Promise.resolve([]);
  return remoteRequest<HostAutomationRun[]>(automation.host.machineId, "automations.runs", {
    automationId: automation.id,
  });
}

export async function runHostAutomationNow(automation: Automation): Promise<void> {
  if (!automation.host) return;
  const machineId = automation.host.machineId;
  await writeHostAutomation(machineId, () =>
    remoteRequest(machineId, "automations.runNow", { automationId: automation.id }, false, true),
  );
}

/** Answers the decision step a recipe occurrence waits on. Older strict Hosts without
 * `automations.decision-guard` only accept an unscoped answer for the first decision; a later
 * decision always sends `stepId` so an ambiguous answer is never silently accepted. */
export async function decideHostAutomationRun(
  machineId: string,
  automationId: string,
  runId: string,
  approve: boolean,
  stepId?: string,
  options?: { guarded?: boolean; firstDecision?: boolean },
): Promise<void> {
  const scopedStepId =
    stepId && (!options || options.guarded || !options.firstDecision) ? stepId : undefined;
  await writeHostAutomation(machineId, () =>
    remoteRequest(
      machineId,
      "automations.decide",
      { automationId, runId, approve, ...(scopedStepId ? { stepId: scopedStepId } : {}) },
      false,
      true,
    ),
  );
}

/** Requests stopping an active or pending background automation run. */
export async function stopHostAutomationRun(
  machineId: string,
  automationId: string,
  runId: string,
): Promise<void> {
  await writeHostAutomation(machineId, () =>
    remoteRequest(machineId, "automations.stopRun", { automationId, runId }, false, true),
  );
}
