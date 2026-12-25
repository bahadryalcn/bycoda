import {
  SmartHomeEverydayRequestSchema,
  SmartHomeEverydayResultSchema,
} from "../../src/shared/model/host-contracts/smart-home";
import { HOST_RPC_METHODS } from "../../src/shared/model/host-contracts/methods";
import type { ServerBindings } from "./bindings";
import type { OwnerRpcRequest } from "./owner-rpc-context";

export async function handleConnectionsRpc(
  dependencies: Pick<ServerBindings, "connections" | "assistant" | "engine">,
  request: OwnerRpcRequest,
) {
  const authorized = async () =>
    request.thisComputer === true &&
    request.deviceKind !== "phone" &&
    !request.request.headers.origin &&
    !request.domainContext.signal?.aborted &&
    (await request.domainContext.authorized()) &&
    (await dependencies.engine.store.deviceAuthority(request.token))?.localDesktop === true;
  if (!(await authorized())) throw new Error("Local owner desktop required.");
  const method = request.input.method;
  try {
    const connections = dependencies.connections;
    const signal =
      request.domainContext.signal && connections.signal
        ? AbortSignal.any([request.domainContext.signal, connections.signal])
        : (request.domainContext.signal ?? connections.signal);
    const contract = HOST_RPC_METHODS[method as keyof typeof HOST_RPC_METHODS];
    const params = contract.paramsSchema.parse(request.params);
    const home = connections.home;
    const mode = async () =>
      (await dependencies.assistant.profile()).permissionLevel === "everything" ? "full" : "ask";
    const run = async () => {
      switch (request.input.method) {
        case "personal.accounts":
          return connections.personal.accounts.request(params, { signal, authorized });
        case "webResearch.status":
          return connections.researchOwner.handleRpc("webResearch.status", request.params);
        case "smartHome.everyday":
          return SmartHomeEverydayResultSchema.parse(
            await home.everyday(SmartHomeEverydayRequestSchema.parse(params), signal),
          );
        case "smartHome.test":
          return home.test(params, signal);
        case "smartHome.remove":
          return home.remove();
        case "smartHome.status": {
          const status = await home.status();
          const permissionMode = await mode();
          if (status.permissionMode === permissionMode || !status.configured)
            return { ...status, permissionMode };
          if (!(await authorized())) throw new Error();
          return home.setPermissionMode(permissionMode);
        }
        case "smartHome.save": {
          const permissionMode = await mode();
          if (!(await authorized())) throw new Error();
          return home.save({ ...request.params, permissionMode }, signal);
        }
        default:
          throw new Error();
      }
    };
    const result = await run();
    if (!(await authorized())) throw new Error();
    request.result = contract.resultSchema.parse(result);
  } catch {
    // Never hand a validator, provider error, URL or credential to transport diagnostics.
    throw new Error("Connection request failed. Check settings and owner access.");
  }
}
