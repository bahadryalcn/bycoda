import { invoke } from "@tauri-apps/api/core";
import { withTimeout } from "../../../shared/lib/withTimeout";
import { ModelsListResultSchema } from "../../../shared/model/host-contracts/models";
import { remoteRequest } from "../../connections/public/connections";
import { isLocalSyncMachine } from "../../connections/public/localSync";
import type { RemoteMachine } from "../../connections/public/protocol";
import type { z } from "zod";

/** `errors` and `pending` name the Host's probed providers too; older fixtures may omit them. */
export type SetupCatalog = Pick<z.infer<typeof ModelsListResultSchema>, "models"> &
  Partial<Pick<z.infer<typeof ModelsListResultSchema>, "errors" | "pending">>;

// A partial result can populate the editor, but must not satisfy a setup action.
export const setupCatalogQuery = (
  machineId: string,
  mode: "progressive" | "complete" = "complete",
) => ({
  queryKey: ["model-routing-setup-catalog", machineId, mode] as const,
  queryFn: async (): Promise<SetupCatalog> =>
    ModelsListResultSchema.parse(
      await remoteRequest(
        machineId,
        "models.list",
        mode === "progressive" ? { progressive: true } : {},
      ),
    ),
  retry: false as const,
  staleTime: 30_000,
});

/** Background-work settings edit the local Host even inside a remote project. */
export async function localSetupCatalog(
  read: (machineId: string) => Promise<SetupCatalog>,
): Promise<SetupCatalog | undefined> {
  try {
    return await withTimeout(
      invoke<RemoteMachine[]>("remote_machines").then((machines) => {
        const machine = machines?.find(isLocalSyncMachine);
        return machine ? read(machine.id) : undefined;
      }),
      3000,
      "Model routing catalog",
    );
  } catch {
    return undefined;
  }
}
