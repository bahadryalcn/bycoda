import * as dto from "../../../src/shared/model/host-contracts/provider-defaults";
import { assertDomainAuthority, type HostDomainContext } from "../context";

type ProviderDefaultsPorts = {
  read(): Promise<dto.ProviderDefaultsState>;
  save(
    document: dto.MachineProviderDefaults,
    expectedVersion: number,
    savedBy: string,
    authorize: () => Promise<void>,
  ): Promise<dto.ProviderDefaultsState>;
};

/** Only authenticated device-owner transports register this domain; no conversation tool route. */
export function createProviderDefaultsDomainService(ports: ProviderDefaultsPorts) {
  return {
    async get(raw: unknown, context: HostDomainContext) {
      dto.ProviderDefaultsGetParamsSchema.parse(raw);
      await assertDomainAuthority(context);
      const state = await ports.read();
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
      const state = await ports.save(input.document, input.expectedVersion, input.savedBy, () =>
        assertDomainAuthority(context),
      );
      return { state };
    },
  };
}
