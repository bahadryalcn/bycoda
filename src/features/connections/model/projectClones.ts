import { create } from "zustand";
import { t } from "../../../shared/i18n";
import {
  PROJECTS_CLONE_JOBS_CAPABILITY,
  type ProjectCloneStatus,
} from "../../../shared/model/host-contracts/projects";
import { toast } from "../../../shared/ui/ToastRegion";
import { copyIgnoredFiles, repositoryNames } from "./addProjectToMachine";
import {
  knownRemoteMachine,
  loadRemoteCapabilities,
  remoteMachinesLoaded,
  remoteRequest,
} from "./connections";
import { ensureLocalHost } from "./localHost";
import { isMachineEnabled } from "./machineEnabled";
import {
  canAwaitReadConfirmation,
  isTransientTransportError,
  remoteErrorText,
} from "./remoteFailure";
import { openRemoteProject } from "./remoteProjects";

export type ProjectCloneTarget = { machineId?: string; environmentId?: string; label: string };

export type ProjectClone = {
  id: string;
  name: string;
  target: ProjectCloneTarget;
  sessionId?: string;
  state: "running" | "failed";
  phase: string;
  percent: number | null;
  receivedBytes: number | null;
  bytesPerSecond: number | null;
  error?: { code: string; message: string };
};

type CloneInput = {
  target: ProjectCloneTarget;
  url: string;
  parent: string;
  sessionId?: string;
  copyFrom?: { cwd: string; files: string[] };
};

type Job = {
  input: CloneInput;
  row: ProjectClone;
  resolve: (path?: string) => void;
  cancel: boolean;
  wake?: () => void;
  attempt?: Promise<void>;
  clonedPath?: string;
};

// Only publish display data. Keep URLs, file choices and promise continuations private.
const jobs = new Map<string, Job>();
const useClones = create<{
  rows: readonly ProjectClone[];
  moving: ReadonlySet<string>;
  announcement: string;
}>(() => ({ rows: [], moving: new Set(), announcement: "" }));

export function useProjectClones(): readonly ProjectClone[] {
  return useClones((state) => state.rows);
}

export function useProjectCloneFor(sessionId: string): ProjectClone | undefined {
  return useClones((state) => state.rows.find((row) => row.sessionId === sessionId));
}

export function useCloneAnnouncement() {
  return useClones((state) => state.announcement);
}

export function useProjectMoves() {
  return useClones((state) => state.moving);
}

export function projectMoveHeld(sessionId: string) {
  const { rows, moving } = useClones.getState();
  return moving.has(sessionId) || rows.some((row) => row.sessionId === sessionId);
}

/** Covers the entire move, including the gap between cloning and switching the draft's Host. */
export function beginProjectMove(sessionId: string) {
  useClones.setState(({ moving }) => ({ moving: new Set(moving).add(sessionId) }));
  return () => {
    const moving = new Set(useClones.getState().moving);
    moving.delete(sessionId);
    useClones.setState({ moving });
  };
}

function publish(announcement?: string) {
  useClones.setState({
    rows: Array.from(jobs.values(), (job) => job.row),
    ...(announcement !== undefined ? { announcement } : {}),
  });
}

function update(job: Job, changes: Partial<ProjectClone>, announcement?: string) {
  job.row = { ...job.row, ...changes };
  publish(announcement);
}

function finish(job: Job, path?: string) {
  const { id, name, target } = job.row;
  if (!jobs.delete(id)) return;
  publish(path ? t("Cloned {p0} on {p1}.", { p0: name, p1: target.label }) : "");
  job.resolve(path);
}

function fail(job: Job, code: string, message = "") {
  const { name, target } = job.row;
  update(
    job,
    { state: "failed", error: { code, message } },
    t("Could not clone {p0} on {p1}.", { p0: name, p1: target.label }),
  );
}

function waitForPoll(job: Job) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(wake, 1_000);
    function wake() {
      clearTimeout(timer);
      job.wake = undefined;
      resolve();
    }
    job.wake = wake;
  });
}

async function registerClone(job: Job, path: string) {
  const { target, copyFrom } = job.input;
  const { machineId, environmentId } = target;
  if (machineId && environmentId) {
    const project = await openRemoteProject(
      (method, params) => remoteRequest(machineId, method, params, false, true, environmentId),
      environmentId,
      path,
    );
    path = project.key;
  }
  // The owner can cancel a disconnected registration while its retry is in flight.
  if (job.cancel) return;
  if (copyFrom?.files.length) {
    update(job, { phase: "Copying" });
    const { cwd, files } = copyFrom;
    const failed = await copyIgnoredFiles(cwd, path, files).catch(() => files);
    if (failed.length)
      toast.show({
        tone: "warning",
        message: t("{p0} files could not be copied.", { p0: failed.length }),
      });
  }
  finish(job, path);
}

function targetUnavailable({ machineId, environmentId }: ProjectCloneTarget) {
  if (!environmentId) return false;
  return (
    !isMachineEnabled(environmentId) ||
    (remoteMachinesLoaded() && knownRemoteMachine(environmentId)?.id !== machineId)
  );
}

// Only cancellation may continue after the owner has left. Never reopen a copy that won the race.
async function cancelOnHost(
  target: ProjectCloneTarget,
  host: { machineId: string; environmentId: string },
  operationId: string,
  name: string,
  reportUnconfirmed: boolean,
) {
  for (const delay of [0, 1_000, 2_000, 4_000]) {
    if (delay) await new Promise<void>((resolve) => setTimeout(resolve, delay));
    if (targetUnavailable(target)) continue;
    try {
      await remoteRequest(
        host.machineId,
        "projects.clone.cancel",
        { operationId },
        false,
        false,
        host.environmentId,
      );
      // false means the Host no longer has a running job to cancel.
      return;
    } catch {
      // Best effort only. The Host also enforces its own deadline.
    }
  }
  if (reportUnconfirmed) {
    toast.show({
      tone: "warning",
      message: t(
        "Could not confirm cancelling the clone of {p0} on {p1}. It may still be running there.",
        { p0: name, p1: target.label },
      ),
      durationMs: null,
    });
  }
}

async function run(job: Job) {
  const { target, url, parent } = job.input;
  // Never substitute this computer for an incomplete remote selection.
  if (!!target.machineId !== !!target.environmentId) return fail(job, "failed");
  const operationId = crypto.randomUUID();
  let started = false;
  let attempted = false;
  let host: { machineId: string; environmentId: string } | undefined;
  const stopping = () => job.cancel || targetUnavailable(target);
  while (!stopping()) {
    let readingStatus = false;
    try {
      // A completed checkout survives a failed projects.open. Retry registration only.
      if (job.clonedPath) return await registerClone(job, job.clonedPath);
      const { machineId, environmentId } = (host ??=
        target.machineId && target.environmentId
          ? { machineId: target.machineId, environmentId: target.environmentId }
          : await ensureLocalHost());
      const request = <T>(method: string, params: unknown) =>
        remoteRequest<T>(machineId, method, params, false, true, environmentId);
      if (!started) {
        const capabilities = await loadRemoteCapabilities(environmentId);
        if (stopping()) break;
        if (capabilities && !capabilities.includes(PROJECTS_CLONE_JOBS_CAPABILITY))
          return fail(job, "unsupported");
        // A lost acknowledgement is retried with this same id until the owner cancels.
        attempted = true;
        await request("projects.clone.start", {
          operationId,
          url,
          parentPath: parent.trim(),
          name: job.row.name,
        });
        started = true;
      }
      if (stopping()) break;
      readingStatus = true;
      const { clone } = await request<{ clone: ProjectCloneStatus | null }>(
        "projects.clone.status",
        { operationId },
      );
      readingStatus = false;
      if (stopping()) break;
      if (!clone) return fail(job, "missing");
      if (clone.state === "cancelled") return finish(job);
      if (clone.state === "failed")
        return fail(job, clone.error?.code ?? "failed", clone.error?.message);
      if (clone.state === "done") {
        job.clonedPath = clone.path;
        update(job, { phase: "Opening" });
        return await registerClone(job, clone.path);
      }
      const { phase, percent, receivedBytes, bytesPerSecond } = clone;
      update(job, { phase, percent, receivedBytes, bytesPerSecond });
    } catch (error) {
      if (stopping()) break;
      const message = remoteErrorText(error);
      if (attempted && !started && / already exists\.?\s*$/i.test(message))
        return fail(job, "exists", message);
      if (!isTransientTransportError(error) && !(readingStatus && canAwaitReadConfirmation(error)))
        return fail(job, job.clonedPath ? "open" : "failed", message);
      update(job, { phase: job.clonedPath ? "Opening offline" : "Reconnecting" });
    }
    await waitForPoll(job);
  }
  if (!job.cancel) {
    finish(job);
    toast.show({
      tone: "warning",
      message: t(
        "The selected computer is no longer available. Check the destination folder before retrying.",
      ),
    });
  }
  if (host && attempted && !job.clonedPath)
    await cancelOnHost(target, host, operationId, job.row.name, job.cancel);
}

const initial = {
  state: "running",
  phase: "Starting",
  percent: null,
  receivedBytes: null,
  bytesPerSecond: null,
  error: undefined,
} as const;

function launch(job: Job) {
  const { name, target } = job.row;
  job.cancel = false;
  update(
    job,
    job.clonedPath ? { ...initial, phase: "Opening" } : initial,
    t("Cloning {p0} on {p1}", { p0: name, p1: target.label }),
  );
  job.attempt = run(job).catch((error: unknown) => fail(job, "failed", remoteErrorText(error)));
}

export function startProjectClone(input: CloneInput): Promise<string | undefined> {
  const { sessionId, target, url } = input;
  if (sessionId && useClones.getState().rows.some((row) => row.sessionId === sessionId))
    return Promise.resolve(undefined);
  const id = crypto.randomUUID();
  const row = { id, target, sessionId, name: repositoryNames(url).folder, ...initial };
  return new Promise((resolve) => {
    const job = { input, row, resolve, cancel: false };
    jobs.set(id, job);
    launch(job);
  });
}

export async function cancelProjectClone(id: string): Promise<void> {
  const job = jobs.get(id);
  if (!job || job.cancel || job.row.state !== "running") return;
  const offline = job.row.phase === "Reconnecting" || job.row.phase === "Opening offline";
  if (job.clonedPath && !offline) return;
  job.cancel = true;
  job.wake?.();
  if (offline || targetUnavailable(job.row.target)) return finish(job);
  update(job, { phase: "Cancelling" });
  // Bound the UI wait even when a start, poll or cancellation is already in flight.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, 3_000);
  });
  try {
    await Promise.race([job.attempt, deadline]);
  } finally {
    clearTimeout(timer);
    finish(job);
  }
}

export function retryProjectClone(id: string): void {
  const job = jobs.get(id);
  if (job?.row.state === "failed") launch(job);
}

export function dismissProjectClone(id: string): void {
  const job = jobs.get(id);
  if (job?.row.state === "failed") finish(job);
}
