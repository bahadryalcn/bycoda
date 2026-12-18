import { z } from "zod";
import {
  STUDIO_JOB_STATUSES,
  studioSettingsPatchSchema,
} from "../../src/shared/model/host-contracts/studio";
import type { ServerBindings } from "./bindings";
import type { OwnerRpcRequest } from "./owner-rpc-context";

export const STUDIO_OWNER_RPC_METHODS = [
  "studio.settings.get",
  "studio.settings.update",
  "studio.capabilities",
  "studio.status",
  "studio.jobs.list",
  "studio.jobs.cancel",
] as const;

const emptyParamsSchema = z.object({}).strict();

const listJobsParamsSchema = z
  .object({
    sessionId: z.string().min(1).max(300).optional(),
    status: z.enum(STUDIO_JOB_STATUSES).optional(),
    limit: z.number().int().min(1).max(500).optional(),
  })
  .strict();

const cancelJobParamsSchema = z
  .object({
    jobId: z.string().min(1).max(300).optional(),
    id: z.string().min(1).max(300).optional(),
  })
  .strict()
  .refine((value) => Boolean(value.jobId ?? value.id), {
    message: "jobId is required.",
  });

function parseSettingsPatch(params: Record<string, unknown>) {
  const keys = Object.keys(params);
  const candidate =
    keys.length === 1 && keys[0] === "patch" && params.patch && typeof params.patch === "object"
      ? params.patch
      : params;
  return studioSettingsPatchSchema.parse(candidate);
}

export async function handleStudioRpc(
  { studio }: Partial<Pick<ServerBindings, "studio">>,
  request: OwnerRpcRequest,
): Promise<void> {
  if (!studio) {
    throw new Error("Bycoda Studio is unavailable on this Host.");
  }
  const { method } = request.input;
  const params = request.params ?? {};

  switch (method) {
    case "studio.settings.get":
      emptyParamsSchema.parse(params);
      request.result = await studio.getSettings();
      return;
    case "studio.settings.update": {
      const patch = parseSettingsPatch(params);
      request.result = await studio.updateSettings(patch);
      return;
    }
    case "studio.capabilities":
      emptyParamsSchema.parse(params);
      request.result = await studio.getCapabilities();
      return;
    case "studio.status":
      emptyParamsSchema.parse(params);
      request.result = await studio.getStatus();
      return;
    case "studio.jobs.list": {
      const filter = listJobsParamsSchema.parse(params);
      const jobs = await studio.listJobs(filter);
      request.result = { jobs };
      return;
    }
    case "studio.jobs.cancel": {
      const parsed = cancelJobParamsSchema.parse(params);
      const jobId = (parsed.jobId ?? parsed.id)!;
      const job = await studio.cancelJob(jobId);
      request.result = { cancelled: Boolean(job), job: job ?? null };
      return;
    }
    default:
      throw new Error(`Unsupported Studio RPC method: ${String(method)}`);
  }
}
