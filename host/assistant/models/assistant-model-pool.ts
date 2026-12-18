import {
  ASSISTANT_MODEL_POOL_ROLES,
  type AssistantModelPoolResponse,
} from "../../../src/shared/model/assistantModelPool";
import type { AssistantProfile } from "../../../src/shared/model/host-contracts/assistant";
import type { ModelRoutingService } from "../../model-routing/service";

/** Live runtime pool projection. Identity and limits belong to the Host-wide main order; exhausted entries are omitted. */
export async function getAssistantModelPool(deps: {
  routing: Pick<ModelRoutingService, "get"> & Partial<Pick<ModelRoutingService, "status">>;
  profile: () => Promise<AssistantProfile>;
}): Promise<AssistantModelPoolResponse> {
  const [state, profile, statuses] = await Promise.all([
    deps.routing.get(),
    deps.profile(),
    deps.routing.status ? deps.routing.status().catch(() => undefined) : Promise.resolve(undefined),
  ]);
  const exhaustedIds = new Set(
    (statuses ?? [])
      .filter(
        (entry) =>
          entry.skip === "belowLimit" ||
          (entry.leftPercent !== undefined && entry.leftPercent <= 0),
      )
      .map((entry) => entry.entryId),
  );
  return {
    version: state.version,
    updatedAt: state.updatedAt,
    derived: false,
    rows: state.entries
      .filter((entry) => !exhaustedIds.has(entry.id))
      .map((entry) => ({
        ...entry,
        roles: [...ASSISTANT_MODEL_POOL_ROLES],
        runtimeMode: profile.execution?.runtimeMode ?? "supervised",
        maxRunMinutes: profile.execution?.maxRunMinutes ?? 60,
      })),
  };
}

export async function assistantModelPoolOp(
  _input: { op: "models.pool.get" },
  _principal: string,
  deps: Parameters<typeof getAssistantModelPool>[0],
): Promise<{ modelPool: AssistantModelPoolResponse }> {
  return { modelPool: await getAssistantModelPool(deps) };
}
