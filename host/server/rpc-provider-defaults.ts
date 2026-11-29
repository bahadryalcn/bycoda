import type { ServerBindings } from "./bindings";
import type { OwnerRpcRequest } from "./owner-rpc-context";
import { createProviderDefaultsDomainService } from "../domains/provider-defaults/service";
import { providerDefaultsPorts } from "../provider-defaults/storage";

export async function handleProviderDefaultsRpc(
  dependencies: Pick<ServerBindings, "engine">,
  request: OwnerRpcRequest,
): Promise<void> {
  const service = createProviderDefaultsDomainService(
    providerDefaultsPorts(dependencies.engine.store),
  );
  switch (request.input.method) {
    case "providerDefaults.get":
      request.result = await service.get(request.params, request.domainContext);
      break;
    case "providerDefaults.save":
      request.result = await service.save(request.params, request.domainContext);
      break;
  }
}
