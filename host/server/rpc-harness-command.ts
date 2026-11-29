import {
  HARNESS_COMMAND_METHOD,
  HarnessCommandParamsSchema,
} from "../../src/shared/model/host-contracts/harness-command";
import { assertDomainAuthority } from "../domains/context";
import type { ServerBindings } from "./bindings";
import type { OwnerRpcRequest } from "./owner-rpc-context";

/** Served to the owner only, like the rest of owner RPC. */
export const HARNESS_COMMAND_METHODS = [HARNESS_COMMAND_METHOD] as const;

/** Allowlisted provider CLI management; the Host resolves binaries and builds every argv. */
export async function handleHarnessCommandRpc(
  dependencies: Pick<ServerBindings, "harnessCommands">,
  request: OwnerRpcRequest,
): Promise<void> {
  await assertDomainAuthority(request.domainContext);
  switch (request.input.method) {
    case HARNESS_COMMAND_METHOD:
      request.result = await dependencies.harnessCommands.execute(
        HarnessCommandParamsSchema.parse(request.params ?? {}),
      );
      break;
    default:
      throw new Error("Unsupported harness command method");
  }
}
