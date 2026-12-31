import type { z } from "zod";
import {
  ModelsListParamsSchema,
  type ModelsListResultSchema,
} from "../../../src/shared/model/host-contracts/models";
import { applyDisabledModels } from "./disabled-models";
import { assertDomainAuthority, type HostDomainContext } from "../context";

export interface ModelsPorts {
  read(projectId: unknown, progressive: boolean, refresh: boolean): Promise<object>;
  accounts(
    onPending?: (provider: "codex" | "claude") => void,
  ): Promise<
    Partial<
      Record<
        "codex" | "claude" | "grok" | "antigravity",
        Array<{ id: string; label: string; color?: string }>
      >
    >
  >;
  providers: readonly string[];
  /** Model ids the owner turned off in the desktop; undefined when never published. */
  disabledModels?(): Promise<readonly string[] | undefined>;
  /** Provider ids the owner turned off in the desktop; undefined when never published. */
  disabledProviders?(): Promise<readonly string[] | undefined>;
  transportLimits?(): NonNullable<z.infer<typeof ModelsListResultSchema>["transportLimits"]>;
}

/** Owner catalog decoration is separate from the cache used by scoped tools.
 * The account port returns safe metadata only, never credential/profile paths. */
export function createModelsService(ports: ModelsPorts) {
  return {
    async list(
      raw: Record<string, unknown>,
      context: HostDomainContext,
      options: { legacy?: boolean } = {},
    ) {
      await assertDomainAuthority(context);
      const params = options.legacy ? raw : ModelsListParamsSchema.parse(raw);
      const checking = new Set<"codex" | "claude">();
      const accounts = await ports.accounts(
        params.progressive === true ? (provider) => checking.add(provider) : undefined,
      );
      await assertDomainAuthority(context);
      // A failed settings read rejects the list: serving the catalog unfiltered would show
      // models the owner turned off as selectable. `undefined` still means "never published".
      const [catalog, disabled, disabledProviders] = await Promise.all([
        ports.read(params.projectId, params.progressive === true, params.refresh === true),
        ports.disabledModels?.(),
        ports.disabledProviders?.(),
      ]);
      await assertDomainAuthority(context);
      // A provider turned off on the desktop keeps an empty list, like the delegation catalog, so
      // phones offer neither its models, its accounts nor its image models.
      const off = new Set(disabledProviders ?? []);
      const filtered = withoutProviders(applyDisabledModels(catalog, disabled), off) as Partial<
        z.infer<typeof ModelsListResultSchema>
      >;
      const waiting = [...checking].filter(
        (provider) => !off.has(provider) && ports.providers.includes(provider),
      );
      // Discovery uses the Host default profile. Other signed-in profiles do not
      // authorize reusing a snapshot while its default account is unverified or signed out.
      const defaultCodexUnavailable =
        accounts.codex && !accounts.codex.some((account) => account.id === "default");
      return {
        ...filtered,
        ...(params.transportLimits === true && ports.transportLimits
          ? { transportLimits: ports.transportLimits() }
          : {}),
        ...(waiting.length
          ? { pending: [...new Set([...(filtered.pending ?? []), ...waiting])] }
          : {}),
        ...(defaultCodexUnavailable && filtered.models?.codex
          ? { models: { ...filtered.models, codex: [] } }
          : {}),
        accounts: Object.fromEntries(
          Object.entries(accounts).filter(
            ([provider]) => ports.providers.includes(provider) && !off.has(provider),
          ),
        ),
      };
    },
  };
}

/** Empties the model lists of providers the owner turned off; other providers stay as served. */
function withoutProviders<T extends object>(catalog: T, off: ReadonlySet<string>): T {
  const models = (catalog as { models?: Record<string, unknown> }).models;
  if (!off.size || !models || typeof models !== "object") return catalog;
  return {
    ...catalog,
    models: Object.fromEntries(
      Object.entries(models).map(([provider, list]) => [provider, off.has(provider) ? [] : list]),
    ),
  };
}
