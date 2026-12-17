import {
  HARNESS_COMMAND_METHOD,
  HarnessCommandParamsSchema,
} from "../../src/shared/model/host-contracts/harness-command";
import { currentRequestTrace } from "../diagnostics/request-trace";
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
    case HARNESS_COMMAND_METHOD: {
      const params = HarnessCommandParamsSchema.parse(request.params ?? {});
      const trace = currentRequestTrace();
      if (trace) {
        // Both labels are schema literals. Never pass raw request arguments to diagnostics.
        trace.command = params.command;
        if ("provider" in params.args) trace.provider = params.args.provider;
      }
      request.result = await dependencies.harnessCommands.execute(params);
      break;
    }
    default:
      throw new Error("Unsupported harness command method");
  }
}
