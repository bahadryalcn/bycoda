import type { InventoryDefinition } from "./inventory";
import { loadsWithSession, type McpLoadingPolicy } from "./load-policy";
import { isLegacyControlClient } from "./policy";

/** One inventory connection as the publication sees it. */
export type PublishedConnection = {
  def: InventoryDefinition;
  enabled: boolean;
  hosted: boolean;
  projectAccount: boolean;
};

/** The harness fragment for one scope: served connections and the provider copies to turn off. */
export function formatPublication(
  generation: number,
  endpoint: string,
  connections: PublishedConnection[],
  codexSets: Set<string>[],
  codexNames: ReadonlySet<string>,
  policy: McpLoadingPolicy,
) {
  // A hosted connection is served by the Hub under its own address, so launch details and
  // credentials stay here: on demand through the conversation tools, or wired into the
  // session when the loading policy says so. An http connection the Hub cannot reach itself
  // stays in its provider configuration. Strict launches can copy only safe references.
  const servers = connections.flatMap(({ def, enabled, hosted }) =>
    enabled && !isLegacyControlClient(def) && (!hosted || loadsWithSession(policy, def.name))
      ? [
          {
            name: def.name,
            ...(hosted
              ? { url: `${endpoint}/mcp/ext/${def.name}` }
              : { passthrough: providerOnlyConnection(def) }),
            kind: def.kind,
            sources: def.sources,
            codexName: codexNameFor(def.name, codexNames),
          },
        ]
      : [],
  );
  const disable = {
    claude: new Set<string>(),
    codex: new Set<string>(),
    opencode: new Set<string>(),
  };
  // The provider's own copy stays off for every connection the Hub hosts and for every
  // connection the owner turned off.
  for (const { def, enabled, hosted, projectAccount } of connections) {
    if (enabled && !hosted) continue;
    for (const alias of def.aliases) {
      if (
        alias.provider !== "claude" &&
        alias.provider !== "codex" &&
        alias.provider !== "opencode"
      )
        continue;
      // Codex refuses overrides for names a candidate config lacks, so only names every
      // candidate has are safe to disable.
      if (
        alias.provider === "codex" &&
        !projectAccount &&
        !codexSets.every((set) => set.has(alias.name))
      )
        continue;
      disable[alias.provider].add(alias.name);
    }
  }
  // Names an ACP agent loads from its own configuration: a Hub entry of the same name would clash.
  const native = new Map<string, Set<string>>();
  for (const { def } of connections)
    for (const alias of def.aliases)
      if (
        alias.provider !== "claude" &&
        alias.provider !== "codex" &&
        alias.provider !== "opencode"
      )
        native.set(alias.provider, (native.get(alias.provider) ?? new Set()).add(alias.name));
  return {
    generation,
    servers,
    disable: {
      claude: [...disable.claude],
      codex: [...disable.codex],
      opencode: [...disable.opencode],
    },
    native: Object.fromEntries([...native].map(([provider, names]) => [provider, [...names]])),
  };
}

export function isProjectScopedDefinition(def: InventoryDefinition): boolean {
  return (
    def.profile?.scope === "project" ||
    def.overridesGlobal === true ||
    def.source.endsWith("-project") ||
    (def.sources.length > 0 && def.sources.every((source) => source.endsWith("-project")))
  );
}

function providerOnlyConnection(def: InventoryDefinition) {
  const aliases = {
    claude: def.aliases.filter((alias) => alias.provider === "claude").map((alias) => alias.name),
    codex: def.aliases.filter((alias) => alias.provider === "codex").map((alias) => alias.name),
    opencode: def.aliases
      .filter((alias) => alias.provider === "opencode")
      .map((alias) => alias.name),
  };
  const url = URL.parse(def.url!);
  const safeReference =
    aliases.claude.length &&
    url &&
    ["https:", "http:"].includes(url.protocol) &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash &&
    Object.values(def.headers ?? {}).every((value) =>
      /^(?:(?:Bearer|Basic) )?\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(value),
    );
  return { aliases, ...(safeReference ? { url: url.href, headers: def.headers } : {}) };
}

/** Codex overlays are addressed by `-c mcp_servers.<name>`, so dots are not allowed and a
 * name already present in config.toml gets a distinct `-hub` suffix. */
export function codexNameFor(name: string, codexNames: ReadonlySet<string>): string {
  const base = name.replaceAll(".", "-");
  return codexNames.has(name) || codexNames.has(base) ? `${base}-hub` : base;
}
