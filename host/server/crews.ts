import { join } from "node:path";
import { HostCrews } from "../crews/crews";
import { createCrewImageCapabilityProbe } from "../domains/crews/image-capability";
import { antigravityImagesAvailable } from "../images/image-models";
import { readDisabledProviders } from "../providers/disabled-providers";
import {
  configuredImageProviderAvailable,
  probeNativeCodexImageCapability,
} from "../social/social-images";
import type { ServerBindings } from "./bindings";
export function createCrewsRuntime(
  dependencies: Pick<
    ServerBindings,
    "featureDirectory" | "engine" | "tasks" | "models" | "featureMeta" | "commandService"
  >,
) {
  const imageCapability = createCrewImageCapabilityProbe({
    // Every member can call images.generate, so any Host provider counts.
    probe: async (authorize) => {
      const directory = join(dependencies.featureDirectory, "crews");
      return (await configuredImageProviderAvailable(directory, authorize))
        ? { available: true }
        : await probeNativeCodexImageCapability(directory, authorize);
    },
    native: async (harness) => harness === "antigravity" && (await antigravityImagesAvailable()),
  });
  const crews = new HostCrews(
    dependencies.engine.store,
    dependencies.engine,
    dependencies.tasks,
    async (projectId, waitFor) => {
      const catalog = await dependencies.models(projectId, false, false, waitFor && { waitFor });
      // An unreadable provider list keeps every provider, like model routing.
      const off = await readDisabledProviders(dependencies.engine.store).catch(() => undefined);
      if (!off?.length) return catalog;
      // A provider that is off has no models, so a member fixed to it is refused with the reason.
      const models = { ...catalog.models };
      for (const provider of off) delete models[provider as keyof typeof models];
      return { ...catalog, models };
    },
    Date.now,
    imageCapability,
    {
      session: async (id) => await dependencies.featureMeta(id),
      command: (command, context) => dependencies.commandService.dispatch(command, context),
    },
  );
  return { imageCapability, crews };
}
