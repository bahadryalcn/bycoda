import { invoke } from "@tauri-apps/api/core";
import type { Attachment } from "../../sessions/public/attachments";
import { workFileRefs } from "../../tasks/public/workFileRefs";
import { withWorkFiles } from "../../tasks/public/workFiles";
import { SESSION_WORK_CAPABILITY } from "../../../shared/model/host-contracts/session-work";
import { WORK_ATTACHMENTS_CAPABILITY } from "../../../shared/model/host-contracts/work-draft";
import { remoteRequest } from "../../connections/public/connections";
import type { HostProject, RemoteMachine } from "../../connections/public/protocol";
import { parseRemotePath } from "../../connections/public/remoteProjects";
import { pathKey } from "../../../shared/lib/paths";
import type { Session } from "../../sessions/public/session";
import { taskMachineFor } from "../../tasks/public/taskCreation";
import { writeHostAutomation } from "./hostAutomationClient";
import { HOST_AUTOMATION_PROJECT_TASKS, HOST_AUTOMATION_ROOM } from "./hostAutomations";
import {
  AutomationsProposeResultSchema,
  AutomationSavePayloadSchema,
  HostAutomationSchema,
  type AutomationProposal,
  type HostAutomation,
} from "../../../shared/model/host-contracts/automations";
import { presentRemoteError } from "../../connections/public/remoteFailure";

type ProposalState = {
  attachments?: readonly Attachment[];
  session: Session;
  request: string;
  operationId: string;
  automationId: string;
  status: "preparing" | "review" | "saving" | "saved" | "failed";
  machine?: RemoteMachine;
  proposal?: AutomationProposal;
  saved?: HostAutomation;
  notice?: string;
  /** Once dispatched, retries inspect the same ID before any create-only send. */
  saveAttempted?: boolean;
  linkSession?: boolean;
  saveInput?: ReturnType<typeof AutomationSavePayloadSchema.parse>;
};
const RECEIPT_PREFIX = "bycoda.automation-proposal.creation.v1:";
let state: ProposalState | null = null;
const listeners = new Set<() => void>();
const publish = (next: ProposalState | null) => {
  state = next;
  for (const listener of listeners) listener();
};
export const automationProposalSnapshot = () => state;
export function subscribeAutomationProposal(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Open synchronously so submit preserves the original composer draft and attachments. */
export function openAutomationProposal(
  session: Session,
  request: string,
  attachments?: readonly Attachment[],
): boolean {
  if (state) return false;
  let pending: string | null;
  let key: string | undefined;
  try {
    key = Object.keys(window.localStorage).find((entry) => entry.startsWith(RECEIPT_PREFIX));
    pending = key ? window.localStorage.getItem(key) : null;
  } catch {
    publish({
      session: structuredClone(session),
      request,
      operationId: "unresolved",
      automationId: "",
      status: "failed",
      notice: "Automation creation receipts are unavailable. No new automation was created.",
    });
    return true;
  }
  if (pending) {
    try {
      const receipt = JSON.parse(pending);
      const proposal = AutomationsProposeResultSchema.parse(receipt.proposal);
      const input = AutomationSavePayloadSchema.parse(receipt.input);
      if (
        typeof receipt.machine?.id !== "string" ||
        typeof receipt.machine?.environmentId !== "string" ||
        typeof receipt.cwd !== "string" ||
        typeof receipt.sessionId !== "string"
      )
        throw new Error("Invalid original automation target.");
      const visible = {
        name: proposal.name,
        prompt: proposal.instruction,
        projectId: proposal.outputTarget === "room" ? "" : proposal.projectId,
        ...proposal.schedule,
      };
      if (
        !input.id ||
        Object.entries(visible).some(([key, value]) => input[key as keyof typeof input] !== value)
      )
        throw new Error("Automation receipt does not match its reviewed proposal.");
      publish({
        session: { ...structuredClone(session), id: receipt.sessionId, cwd: receipt.cwd },
        request,
        operationId: proposal.operationId,
        automationId: input.id,
        status: "review",
        machine: receipt.machine,
        linkSession: receipt.linkSession === true,
        proposal,
        saveAttempted: true,
        saveInput: input,
      });
    } catch {
      // An unreadable receipt can never be completed: drop it so the next request starts fresh.
      try {
        window.localStorage.removeItem(key!);
      } catch {
        /* Storage unavailable: the notice below still explains why nothing was created. */
      }
      publish({
        session: structuredClone(session),
        request,
        operationId: "unresolved",
        automationId: "",
        status: "failed",
        notice:
          "The original automation creation receipt could not be read. No new automation was created.",
      });
    }
    return true;
  }
  const original: ProposalState = {
    ...(attachments?.length ? { attachments: [...attachments] } : {}),
    session: structuredClone(session),
    request,
    operationId: crypto.randomUUID(),
    automationId: crypto.randomUUID(),
    status: "preparing",
  };
  publish(original);
  void prepare(original).catch((error: unknown) => {
    if (state?.operationId === original.operationId)
      publish({
        ...state,
        status: "failed",
        notice: presentRemoteError(error, { explicit: true }),
      });
  });
  return true;
}

async function prepare(original: ProposalState) {
  const machines = await invoke<RemoteMachine[]>("remote_machines");
  const binding = original.session.hostBinding;
  const machine = structuredClone(
    taskMachineFor(machines, original.session.cwd, binding?.machineId),
  );
  if (!machine.environmentId || (binding && binding.environmentId !== machine.environmentId))
    throw new Error("The original conversation Host changed. No automation was created.");
  // Read the captured owner directly; project discovery must not register a project on a replacement Host.
  const projects = await remoteRequest<HostProject[]>(
    machine.id,
    "projects.list",
    {},
    false,
    true,
    machine.environmentId,
  );
  const hostPath = parseRemotePath(original.session.cwd)?.hostPath ?? original.session.cwd;
  const project = projects.find((entry) => pathKey(entry.cwd) === pathKey(hostPath));
  if (!project)
    throw new Error("The original conversation project is unavailable. No automation was created.");
  if (binding && binding.projectId !== project.id)
    throw new Error("The original conversation project changed. No automation was created.");
  if (state?.operationId !== original.operationId) return;
  const proposal = AutomationsProposeResultSchema.parse(
    await remoteRequest(
      machine.id,
      "automations.propose",
      {
        operationId: original.operationId,
        request: original.request,
        projectId: project.id,
        currentExecution: {
          harness: original.session.harness,
          model: original.session.model,
          modelSettings: original.session.modelSettings,
        },
      },
      false,
      true,
      machine.environmentId,
    ),
  );
  if (proposal.operationId !== original.operationId || proposal.projectId !== project.id)
    throw new Error("The automation proposal does not match its original request.");
  const capability =
    proposal.outputTarget === "room" ? HOST_AUTOMATION_ROOM : HOST_AUTOMATION_PROJECT_TASKS;
  const description = await remoteRequest<{ capabilities?: string[] }>(
    machine.id,
    "environment.describe",
    {},
    false,
    true,
    machine.environmentId,
  );
  if (!description.capabilities?.includes(capability))
    throw new Error("Update this Host to support the proposed automation output.");
  if (original.attachments?.length && proposal.outputTarget === "room")
    throw new Error("Choose a project to continue.");
  if (
    original.attachments?.length &&
    !description.capabilities.includes(WORK_ATTACHMENTS_CAPABILITY)
  )
    throw new Error("Update this project's Host to create work from here.");
  if (state?.operationId === original.operationId)
    publish({
      ...original,
      machine,
      proposal,
      status: "review",
      linkSession:
        proposal.outputTarget !== "room" &&
        description.capabilities.includes(SESSION_WORK_CAPABILITY),
    });
}

export function closeAutomationProposal() {
  if (state?.status !== "saving") publish(null);
}

/**
 * Owner discard of an unsaved creation receipt (its Host removed or unreachable): later
 * requests stop reopening it. A Host that already created the automation keeps it.
 */
export function discardAutomationProposal() {
  if (!state || state.status === "saving" || state.status === "saved") return;
  if (state.saveAttempted && state.automationId)
    try {
      window.localStorage.removeItem(`${RECEIPT_PREFIX}${state.automationId}`);
    } catch {
      return;
    }
  publish(null);
}

/** Only an owner click enters creation. Captured Host, project and payload never follow UI selection. */
export async function saveAutomationProposal() {
  const original = state;
  if (!original?.proposal || !original.machine || !["review", "failed"].includes(original.status))
    return;
  const { proposal, machine, session } = original;
  const automation = original.saveInput ?? {
    id: original.automationId,
    name: proposal.name,
    prompt: proposal.instruction,
    ...workFileRefs(original.attachments),
    projectId: proposal.outputTarget === "room" ? "" : proposal.projectId,
    ...proposal.schedule,
    harness: session.harness,
    model: session.model,
    ...(session.providerAccountId ? { providerAccountId: session.providerAccountId } : {}),
    modelSettings: session.modelSettings,
    runtimeMode: session.runtimeMode,
    modelChoice: { kind: "default" as const },
    enabled: true,
  };
  publish({ ...original, status: "saving", notice: undefined, saveAttempted: true });
  try {
    const files =
      original.attachments ??
      original.saveInput?.attachments?.map((file) => ({
        ...file,
        hostEnvironmentId: machine.environmentId,
      }));
    await withWorkFiles(machine, files, async () => {
      // Persist the exact create-only input before transport. Reload/reopen recovers this receipt,
      // not a new ID or the latest session/model/Host selection. Storage failure sends nothing.
      window.localStorage.setItem(
        `${RECEIPT_PREFIX}${automation.id}`,
        JSON.stringify({
          machine,
          proposal,
          input: automation,
          linkSession: original.linkSession,
          sessionId: session.id,
          cwd: session.cwd,
        }),
      );
      let saved: HostAutomation | undefined;
      if (original.saveAttempted) {
        const rows = await remoteRequest<HostAutomation[]>(
          machine.id,
          "automations.list",
          {},
          false,
          true,
          machine.environmentId,
        );
        const previous = rows.find((row) => row.id === automation.id);
        if (previous) {
          if (
            Object.entries(automation).some(
              ([key, value]) =>
                JSON.stringify(previous[key as keyof HostAutomation]) !== JSON.stringify(value),
            )
          )
            throw new Error(
              "The original automation creation has a conflicting receipt. No replacement was created.",
            );
          saved = HostAutomationSchema.parse(previous);
        }
      }
      saved ??= HostAutomationSchema.parse(
        await writeHostAutomation(machine.id, async () =>
          remoteRequest(
            machine.id,
            "automations.save",
            {
              automation: { ...automation, expectedAbsent: true },
              ...(original.linkSession ? { sourceSessionId: session.id } : {}),
            },
            false,
            true,
            machine.environmentId,
          ),
        ),
      );
      const acknowledged = saved;
      if (
        Object.entries(automation).some(
          ([key, value]) =>
            JSON.stringify(acknowledged[key as keyof HostAutomation]) !== JSON.stringify(value),
        )
      )
        throw new Error(
          "The automation creation acknowledgement does not match the original target.",
        );
      window.localStorage.removeItem(`${RECEIPT_PREFIX}${automation.id}`);
      if (state?.operationId === original.operationId)
        publish({
          ...original,
          status: "saved",
          saved,
          saveAttempted: true,
          saveInput: automation,
        });
    });
  } catch (error) {
    if (state?.operationId === original.operationId)
      publish({
        ...original,
        status: "failed",
        saveInput: automation,
        saveAttempted: true,
        notice: presentRemoteError(error, { explicit: true }),
      });
  }
}
