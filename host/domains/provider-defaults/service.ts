import * as dto from "../../../src/shared/model/host-contracts/provider-defaults";
import {
  readProviderDefaults,
  saveProviderDefaults,
  type ProviderDefaultsStore,
} from "../../provider-defaults/storage";
import { assertDomainAuthority, type HostDomainContext } from "../context";

/** Only authenticated device-owner transports register this domain; no conversation tool route. */
export function createProviderDefaultsDomainService(store: ProviderDefaultsStore) {
  return {
    async get(raw: unknown, context: HostDomainContext) {
      dto.ProviderDefaultsGetParamsSchema.parse(raw);
      await assertDomainAuthority(context);
      const state = await readProviderDefaults(store);
      await assertDomainAuthority(context);
      return { state };
    },
    async save(raw: unknown, context: HostDomainContext) {
      const input = dto.ProviderDefaultsSaveParamsSchema.parse(raw);
      if (
        Object.keys(input.document.projects).length > dto.MAX_PROVIDER_DEFAULTS_PROJECTS ||
        Object.keys(input.document.groupChains).length > dto.MAX_PROVIDER_DEFAULTS_PROJECTS
      )
        throw new Error("Too many project provider settings.");
      await assertDomainAuthority(context);
      const state = await saveProviderDefaults(
        store,
        input.document,
        input.expectedVersion,
        input.savedBy,
        () => assertDomainAuthority(context),
      );
      return { state };
    },
  };
}
