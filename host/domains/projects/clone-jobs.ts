import type { z } from "zod";
import type {
  ProjectCloneStatus,
  ProjectsCloneStartParamsSchema,
} from "../../../src/shared/model/host-contracts/projects";
import { assertDomainAuthority, type HostDomainContext } from "../context";
import {
  claimCloneDestination,
  CloneFailure,
  runGitClone,
  type CloneExec,
  type CloneFolderPorts,
} from "./clone";

const JOB_DEADLINE_MS = 60 * 60_000;
const RETENTION_MS = 10 * 60_000;
const MAX_RUNNING = 4;

type Start = z.infer<typeof ProjectsCloneStartParamsSchema>;
type Job = {
  status: ProjectCloneStatus;
  controller: AbortController;
  finished: Promise<void>;
};

export function createCloneJobs(
  browse: (path: string) => Promise<{ path: string }>,
  runtime: () => { exec: CloneExec; folders: CloneFolderPorts },
) {
  // Reserve the key before the first filesystem await, including concurrent retries.
  const jobs = new Map<string, Promise<Job>>();
  let running = 0;
  let closing = false;

  function key(context: HostDomainContext, operationId: string) {
    if (!context.principalId) throw new Error("Project cloning requires an authenticated device");
    return JSON.stringify([context.principalId, operationId]);
  }

  async function prepare(params: Start, context: HostDomainContext, id: string): Promise<Job> {
    const parent = await browse(params.parentPath);
    await assertDomainAuthority(context);
    const { folders, exec } = runtime();
    const { url, path, remove } = await claimCloneDestination(params, parent.path, folders);
    try {
      await assertDomainAuthority(context);
      if (closing) throw new Error("Host is closing");
    } catch (error) {
      await remove();
      throw error;
    }
    // From admission onwards only an explicit cancel or Host shutdown can abort the process.
    const controller = new AbortController();
    const status: ProjectCloneStatus = {
      state: "running",
      phase: "Starting",
      percent: null,
      receivedBytes: null,
      bytesPerSecond: null,
      path,
      error: null,
    };
    const finished = runGitClone(url, path, {
      exec,
      deadlineMs: JOB_DEADLINE_MS,
      signal: controller.signal,
      onProgress: (value) => Object.assign(status, value),
    })
      .then(
        () => {
          // A successful exit wins even if cancel arrived while the reply was in flight.
          status.state = "done";
          status.phase = "Done";
          status.percent = 100;
        },
        async (error: unknown) => {
          const cancelled = controller.signal.aborted;
          let cleanupFailed = false;
          try {
            await remove();
          } catch {
            cleanupFailed = true;
          }
          if (cancelled && !cleanupFailed) {
            status.state = "cancelled";
            status.phase = "Cancelled";
          } else if (cancelled) {
            status.state = "failed";
            status.phase = "Failed";
            status.error = { code: "failed", message: "Could not remove the partial clone" };
          } else {
            const primary =
              error instanceof CloneFailure
                ? { code: error.code, message: error.message }
                : { code: "failed" as const, message: "git clone failed" };
            status.state = "failed";
            status.phase = "Failed";
            status.error = cleanupFailed
              ? {
                  code: primary.code,
                  message: `${primary.message} (partial clone folder could not be removed)`,
                }
              : primary;
          }
        },
      )
      .finally(() => {
        status.bytesPerSecond = null;
        running--;
        setTimeout(() => jobs.delete(id), RETENTION_MS).unref();
      });
    return { status, controller, finished };
  }

  async function cancel(job?: Job) {
    if (!job) return false;
    if (job.status.state === "running") {
      job.controller.abort();
      await job.finished;
    }
    return job.status.state === "cancelled";
  }

  return {
    async start(params: Start, context: HostDomainContext) {
      const id = key(context, params.operationId);
      if (closing) throw new Error("Host is closing");
      let pending = jobs.get(id);
      if (!pending) {
        if (running >= MAX_RUNNING) throw new Error("Too many project clones in progress");
        running++;
        pending = prepare(params, context, id).catch((error: unknown) => {
          running--;
          jobs.delete(id);
          throw error;
        });
        jobs.set(id, pending);
      } else {
        await pending;
        await assertDomainAuthority(context);
      }
      const { status } = await pending;
      return { operationId: params.operationId, path: status.path };
    },
    async status(operationId: string, context: HostDomainContext) {
      const job = await jobs.get(key(context, operationId));
      await assertDomainAuthority(context);
      return { clone: job ? { ...job.status } : null };
    },
    async cancel(operationId: string, context: HostDomainContext) {
      const job = await jobs.get(key(context, operationId));
      await assertDomainAuthority(context);
      return { cancelled: await cancel(job) };
    },
    async close() {
      closing = true;
      await Promise.all([...jobs.values()].map((pending) => pending.then(cancel, () => false)));
    },
  };
}
