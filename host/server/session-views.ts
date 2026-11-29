import type { ServerBindings } from "./bindings";
export function createSessionViewsRuntime(dependencies: Pick<ServerBindings, "engine">) {
  /** The authoritative read owner used for transcript and context previews. */
  const readSessionView = async (id: string) => {
    return await dependencies.engine.store.session(id);
  };
  return { readSessionView };
}
