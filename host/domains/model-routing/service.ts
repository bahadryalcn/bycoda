import * as dto from "../../../src/shared/model/host-contracts/model-routing";
import type { ModelRoutingService } from "./ports";
import { assertDomainAuthority, type HostDomainContext } from "../context";

// Mobile v1 validates role names against a closed enum. Keep desktop-only choices
// out of its view without mutating the shared routing document.
function routingResult(state: dto.ModelRoutingState, context: HostDomainContext) {
  if (!context.mobileClient || !state.roles["text.promptSuggestion"]) return { state };
  const roles = { ...state.roles };
  delete roles["text.promptSuggestion"];
  return { state: { ...state, roles } };
}

export function createModelRoutingDomainService(service: ModelRoutingService) {
  return {
    async get(raw: unknown, context: HostDomainContext) {
      dto.ModelRoutingGetParamsSchema.parse(raw);
      await assertDomainAuthority(context);
      const state = await service.get();
      await assertDomainAuthority(context);
      return routingResult(state, context);
    },
    async save(raw: unknown, context: HostDomainContext) {
      const input = dto.ModelRoutingSaveParamsSchema.parse(raw);
      await assertDomainAuthority(context);
      if (context.mobileClient) {
        // The version check in save rejects a concurrent edit after this read.
        const saved = (await service.get()).roles["text.promptSuggestion"];
        if (saved) input.draft.roles["text.promptSuggestion"] = saved;
        else delete input.draft.roles["text.promptSuggestion"];
        await assertDomainAuthority(context);
      }
      // Only authenticated device-owner transports register this domain; no conversation tool route.
      const state = await service.save(input.expectedVersion, input.draft, () =>
        assertDomainAuthority(context),
      );
      return routingResult(state, context);
    },
    async status(raw: unknown, context: HostDomainContext) {
      dto.ModelRoutingStatusParamsSchema.parse(raw);
      await assertDomainAuthority(context);
      const entries = await service.status();
      await assertDomainAuthority(context);
      return { entries };
    },
    async resolve(raw: unknown, context: HostDomainContext) {
      const input = dto.ModelRoutingResolveParamsSchema.parse(raw);
      await assertDomainAuthority(context);
      const resolution = await service.resolve(input);
      await assertDomainAuthority(context);
      return { resolution };
    },
  };
}
