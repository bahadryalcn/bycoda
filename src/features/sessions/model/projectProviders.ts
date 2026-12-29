import { normalizeLegacyExtendedPathKey, pathKey } from "../../../shared/lib/paths";
import { REMOTE_PATH_PREFIX } from "../../../shared/lib/remotePaths";
import { pruneDelegationAccounts } from "../../../shared/model/host-contracts/delegation";
import {
  providerAccounts,
  supportsProviderAccounts,
} from "../../providers/public/providerAccounts";
import type { HarnessId, RuntimeMode } from "./session";

/**
 * Per-project overrides for the Providers settings: which provider new
 * conversations start with, each provider's model, and which providers show in
 * the model picker. Anything left unset falls back to the global defaults, so a
 * project only stores what it actually overrides.
 */

const KEY = "bycoda.projectProviderSettings.v1";

/** Fired on `window` when any project's provider settings change. */
export const PROJECT_PROVIDERS_CHANGE_EVENT = "bycoda:project-providers-change";

export type ProjectProviderSettings = {
  defaultHarness?: HarnessId;
  defaultModel?: string;
  /** Account the default provider starts on; unset follows the provider's default account. */
  defaultAccount?: string;
  /** Account each provider's new conversations start on here; unset follows the provider's default account. */
  accounts?: Partial<Record<HarnessId, string>>;
  models?: Partial<Record<HarnessId, string>>;
  defaults?: Partial<Record<HarnessId, ProviderSessionDefaults>>;
  /** Providers this project keeps out of the picker and out of new sessions. */
  hidden?: HarnessId[];
};

export type ProviderSessionDefaults = {
  effort?: string;
  runtimeMode?: RuntimeMode;
  /** Model extras (fast, advisor, subagent model, auto-compact…) by setting id. */
  extras?: Record<string, string>;
};

export function normalizeProviderDefaults(value: ProviderSessionDefaults): ProviderSessionDefaults {
  const next: ProviderSessionDefaults = {};
  if (typeof value.effort === "string" && value.effort) next.effort = value.effort;
  if (value.extras && typeof value.extras === "object") {
    const extras = Object.fromEntries(
      Object.entries(value.extras).filter(
        ([id, extra]) => id && typeof extra === "string" && extra,
      ),
    );
    if (Object.keys(extras).length > 0) next.extras = extras;
  }
  if (
    ["supervised", "auto-accept-edits", "auto", "full-access"].includes(value.runtimeMode ?? "")
  ) {
    next.runtimeMode = value.runtimeMode;
  }
  return next;
}

export function setProjectSessionDefaults(
  project: string,
  harness: HarnessId,
  defaults: ProviderSessionDefaults,
): void {
  update(project, (current) => ({
    ...current,
    defaults: { ...current.defaults, [harness]: defaults },
  }));
}

type Stored = Record<string, ProjectProviderSettings>;

let revision = 0;
let cache: Stored | null = null;
let cacheRaw: string | null = null;

/** Bumps on every write so `useSyncExternalStore` consumers can re-render. */
export function projectProvidersRevision(): number {
  return revision;
}

const GROUP_PREFIX = "group:";

/** The storage key of a project group's own provider settings; setters accept it like a path. */
export function groupProviderKey(groupId: string): string {
  return `${GROUP_PREFIX}${groupId}`;
}

const storeKey = (project: string) =>
  project.startsWith(GROUP_PREFIX) ? project : pathKey(project);

let readGroupChain: (project: string) => readonly string[] = () => [];

/**
 * Renderer composition supplies a project's (or group key's) groups, nearest first, so this
 * store needs no project-group import. Unset, projects inherit nothing from groups.
 */
export function setProjectGroupChainReader(
  reader: ((project: string) => readonly string[]) | undefined,
): void {
  readGroupChain = reader ?? (() => []);
  revision += 1;
}

/** Where a project (or group key) inherits from: its nearest group's key, or undefined for Global. */
export function inheritedProjectProviderKey(project: string): string | undefined {
  const [nearest] = readGroupChain(project);
  return nearest ? groupProviderKey(nearest) : undefined;
}

/** What the project (or group key) itself stores, without anything a group gives it. */
export function loadOwnProjectProviderSettings(
  project: string | undefined,
): ProjectProviderSettings {
  if (!project) return {};
  return readAll()[storeKey(project)] ?? {};
}

/**
 * What new conversations and automatic work there use: the outermost group first, then each
 * nearer group, then the project's own values, field by field. A group applies to projects
 * added to it later.
 */
export function loadProjectProviderSettings(project: string | undefined): ProjectProviderSettings {
  if (!project) return {};
  const all = readAll();
  const own = all[storeKey(project)] ?? {};
  // Most setups store no group layer; skip reading the groups then.
  if (!Object.keys(all).some((key) => key.startsWith(GROUP_PREFIX))) return own;
  const layers = readGroupChain(project)
    .map((id) => all[groupProviderKey(id)])
    .filter((layer): layer is ProjectProviderSettings => !!layer);
  // shortcut: hidden providers add up, so a project cannot show one its group hides; upgrade
  // to a per-provider shown/hidden override when owners need that.
  return layers.length ? [...layers.reverse(), own].reduce(layerSettings, {}) : own;
}

function layerSettings(
  base: ProjectProviderSettings,
  top: ProjectProviderSettings,
): ProjectProviderSettings {
  const defaults = { ...base.defaults };
  for (const [harness, entry] of Object.entries(top.defaults ?? {}) as [
    HarnessId,
    ProviderSessionDefaults,
  ][]) {
    const below = defaults[harness] ?? {};
    const extras = { ...below.extras, ...entry.extras };
    defaults[harness] = {
      ...below,
      ...entry,
      ...(Object.keys(extras).length ? { extras } : {}),
    };
  }
  // The default provider, its model and account move together.
  const pick = top.defaultHarness ? top : base;
  return normalize({
    defaultHarness: pick.defaultHarness,
    defaultModel: pick.defaultModel,
    // An account chosen nearer wins over the one pinned with an inherited default provider.
    defaultAccount:
      (pick === base && base.defaultHarness ? top.accounts?.[base.defaultHarness] : undefined) ??
      pick.defaultAccount,
    accounts: { ...base.accounts, ...top.accounts },
    models: { ...base.models, ...top.models },
    defaults,
    hidden: [...(base.hidden ?? []), ...(top.hidden ?? [])],
  });
}

export function isProviderHidden(project: string | undefined, harness: HarnessId): boolean {
  return (loadProjectProviderSettings(project).hidden ?? []).includes(harness);
}

/** A same-provider call without an account keeps the project's pinned account. */
export function setProjectDefaultProvider(
  project: string,
  harness: HarnessId,
  model: string,
  accountId?: string,
): void {
  update(project, (current) => ({
    ...current,
    defaultHarness: harness,
    defaultModel: model,
    defaultAccount:
      accountId ?? (current.defaultHarness === harness ? current.defaultAccount : undefined),
  }));
}

/** Pin provider, account and model as what new conversations in the project start with. */
export function pinProjectDefault(
  project: string,
  harness: HarnessId,
  model: string,
  accountId?: string,
): void {
  update(project, (current) => ({
    ...current,
    defaultHarness: harness,
    defaultModel: model,
    defaultAccount: accountId,
    // A per-provider model would otherwise win over the pinned default.
    models: { ...current.models, [harness]: model },
  }));
}

/** Drop the pinned default so new conversations follow the global choice again. */
export function clearProjectDefault(project: string): void {
  update(project, (current) => {
    const models = { ...current.models };
    if (current.defaultHarness) delete models[current.defaultHarness];
    return {
      ...current,
      models,
      defaultHarness: undefined,
      defaultModel: undefined,
      defaultAccount: undefined,
    };
  });
}

/**
 * The account a new `harness` conversation in `project` starts on, when the project pins one
 * that still exists; otherwise undefined, so the provider's default account applies.
 */
export function projectDefaultAccountId(
  project: string | undefined,
  harness: HarnessId,
): string | undefined {
  const id = storedProjectAccountId(project, harness);
  if (!id || !supportsProviderAccounts(harness)) return undefined;
  return providerAccounts(harness).some((account) => account.id === id) ? id : undefined;
}

function withAccount(
  accounts: ProjectProviderSettings["accounts"],
  harness: HarnessId,
  accountId: string | undefined,
): ProjectProviderSettings["accounts"] {
  const next = { ...accounts };
  if (accountId) next[harness] = accountId;
  else delete next[harness];
  return next;
}

/**
 * The account `harness` conversations in `project` start on; undefined follows the provider's
 * default account. A pinned default on the same provider moves with it, so both agree.
 */
export function setProjectProviderAccount(
  project: string,
  harness: HarnessId,
  accountId: string | undefined,
): void {
  update(project, (current) => ({
    ...current,
    accounts: withAccount(current.accounts, harness, accountId),
    ...(current.defaultHarness === harness ? { defaultAccount: accountId } : {}),
  }));
}

/** The account this project stores for `harness`, whether or not it still exists. */
export function storedProjectAccountId(
  project: string | undefined,
  harness: HarnessId,
): string | undefined {
  const settings = loadProjectProviderSettings(project);
  // A pinned default from the model picker is the latest explicit choice for its provider.
  return (
    (settings.defaultHarness === harness ? settings.defaultAccount : undefined) ??
    settings.accounts?.[harness]
  );
}

export function setProjectDefaultModel(project: string, harness: HarnessId, model: string): void {
  update(project, (current) => ({
    ...current,
    models: { ...current.models, [harness]: model },
  }));
}

export function setProjectProviderHidden(
  project: string,
  harness: HarnessId,
  hidden: boolean,
): void {
  update(project, (current) => {
    const next = new Set(current.hidden ?? []);
    if (hidden) next.add(harness);
    else next.delete(harness);
    const list = [...next];
    return { ...current, hidden: list.length > 0 ? list : undefined };
  });
}

/**
 * Return one provider's model to the global default without touching its
 * effort, permissions, extras, picker visibility or the project default provider.
 */
export function clearProjectModelChoice(project: string, harness: HarnessId): void {
  update(project, (current) => {
    const models = { ...current.models };
    delete models[harness];
    return {
      ...current,
      models,
      defaultModel: current.defaultHarness === harness ? undefined : current.defaultModel,
    };
  });
}

/**
 * True when the last write reached storage. A failed write still updates the
 * in-memory copy, so callers use this to report "not saved" honestly.
 */
export function projectProviderSettingsPersisted(): boolean {
  try {
    return localStorage.getItem(KEY) === (cacheRaw ?? localStorage.getItem(KEY));
  } catch {
    return false;
  }
}

export function clearProjectProviders(project: string): void {
  const key = pathKey(project);
  const all = { ...readAll() };
  if (!(key in all)) return;
  delete all[key];
  writeAll(all);
}

/** Restore future-session inheritance without changing picker visibility or accounts. */
export function resetProjectSessionPreferences(project: string): void {
  update(project, (current) => ({
    hidden: current.hidden,
    accounts: current.accounts,
  }));
}

/** Follow a project rename so its overrides are not orphaned. */
export function rebaseProjectProviders(from: string, to: string): void {
  const fromKey = pathKey(from);
  const toKey = pathKey(to);
  if (fromKey === toKey) return;
  const all = { ...readAll() };
  if (!(fromKey in all)) return;
  all[toKey] = all[fromKey];
  delete all[fromKey];
  writeAll(all);
}

/**
 * This machine's own project and group entries for its Host's provider defaults; another
 * machine's `remote://` folders belong to that machine and are left out.
 */
export function machineProjectProviderEntries(): Stored {
  return Object.fromEntries(
    Object.entries(readAll()).filter(([key]) => !key.startsWith(REMOTE_PATH_PREFIX)),
  );
}

let readGroupMembers: () => readonly string[] = () => [];

/** Renderer composition supplies the projects placed in groups (paths), like the chain reader. */
export function setProjectGroupMembersReader(reader: (() => readonly string[]) | undefined): void {
  readGroupMembers = reader ?? (() => []);
}

/**
 * Each of this machine's grouped projects with its groups, nearest first, so a device reading
 * the machine's defaults layers group settings without the desktop's group store.
 */
export function machineProjectGroupChains(): Record<string, string[]> {
  const paths = new Set([
    ...readGroupMembers(),
    ...Object.keys(readAll()).filter((key) => !key.startsWith(GROUP_PREFIX)),
  ]);
  const chains: Record<string, string[]> = {};
  for (const path of paths) {
    if (path.startsWith(REMOTE_PATH_PREFIX)) continue;
    const chain = readGroupChain(path);
    if (chain.length) chains[pathKey(path)] = [...chain];
  }
  return chains;
}

/** Replaces this machine's own entries (machine defaults sync); `remote://` entries stay. */
export function replaceMachineProjectProviderEntries(next: Stored): void {
  const kept: Stored = Object.fromEntries(
    Object.entries(readAll()).filter(([key]) => key.startsWith(REMOTE_PATH_PREFIX)),
  );
  for (const [key, value] of Object.entries(next)) {
    if (key.startsWith(REMOTE_PATH_PREFIX)) continue;
    const entry = normalize(value);
    if (!empty(entry)) kept[key] = entry;
  }
  writeAll(kept);
}

/** Replaces one entry as another machine keeps it (that machine's project defaults). */
export function replaceProjectProviderEntry(
  key: string,
  value: ProjectProviderSettings | undefined,
) {
  const all = { ...readAll() };
  const entry = value ? normalize(value) : {};
  if (JSON.stringify(all[key] ?? {}) === JSON.stringify(entry)) return;
  if (empty(entry)) delete all[key];
  else all[key] = entry;
  writeAll(all);
}

export function subscribeProjectProviders(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const storage = (event: StorageEvent) => {
    if (event.key !== KEY) return;
    cache = null;
    cacheRaw = null;
    revision += 1;
    listener();
  };
  window.addEventListener(PROJECT_PROVIDERS_CHANGE_EVENT, listener);
  window.addEventListener("storage", storage);
  return () => {
    window.removeEventListener(PROJECT_PROVIDERS_CHANGE_EVENT, listener);
    window.removeEventListener("storage", storage);
  };
}

function update(
  project: string,
  change: (current: ProjectProviderSettings) => ProjectProviderSettings,
): void {
  const key = storeKey(project);
  const all = { ...readAll() };
  const next = normalize(change(all[key] ?? {}));
  if (empty(next)) delete all[key];
  else all[key] = next;
  writeAll(all);
}

function empty(value: ProjectProviderSettings): boolean {
  return (
    value.defaultHarness == null &&
    value.defaultModel == null &&
    value.defaultAccount == null &&
    Object.keys(value.accounts ?? {}).length === 0 &&
    Object.keys(value.models ?? {}).length === 0 &&
    Object.keys(value.defaults ?? {}).length === 0 &&
    (value.hidden ?? []).length === 0
  );
}

function readAll(): Stored {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(KEY);
  } catch {
    raw = null;
  }
  if (cache && cacheRaw === raw) return cache;
  cacheRaw = raw;
  cache = parse(raw);
  return cache;
}

function parse(raw: string | null): Stored {
  if (!raw) return {};
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const out: Stored = {};
    for (const [rawKey, entry] of Object.entries(value as Record<string, unknown>)) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const clean = normalize(entry as ProjectProviderSettings);
      if (empty(clean)) continue;
      const key = normalizeLegacyExtendedPathKey(rawKey);
      if (!(key in out) || rawKey === key) out[key] = clean;
    }
    return out;
  } catch {
    return {};
  }
}

function normalize(value: ProjectProviderSettings): ProjectProviderSettings {
  const next: ProjectProviderSettings = {};
  if (value.defaults && typeof value.defaults === "object") {
    const defaults: ProjectProviderSettings["defaults"] = {};
    for (const [harness, entry] of Object.entries(value.defaults)) {
      if (!entry || typeof entry !== "object") continue;
      const clean = normalizeProviderDefaults(entry);
      if (Object.keys(clean).length) defaults[harness as HarnessId] = clean;
    }
    if (Object.keys(defaults).length) next.defaults = defaults;
  }
  if (typeof value.defaultHarness === "string") {
    next.defaultHarness = value.defaultHarness;
  }
  if (typeof value.defaultModel === "string" && value.defaultModel) {
    next.defaultModel = value.defaultModel;
  }
  if (typeof value.defaultAccount === "string" && value.defaultAccount && next.defaultHarness) {
    next.defaultAccount = value.defaultAccount;
  }
  if (value.accounts && typeof value.accounts === "object") {
    const accounts = Object.fromEntries(
      Object.entries(value.accounts).filter(
        ([harness, id]) => harness && typeof id === "string" && id,
      ),
    ) as Partial<Record<HarnessId, string>>;
    if (Object.keys(accounts).length > 0) next.accounts = accounts;
  }
  if (value.models && typeof value.models === "object") {
    const models: Partial<Record<HarnessId, string>> = {};
    for (const [harness, model] of Object.entries(value.models)) {
      if (typeof model === "string" && model) {
        models[harness as HarnessId] = model;
      }
    }
    if (Object.keys(models).length > 0) next.models = models;
  }
  if (Array.isArray(value.hidden)) {
    const hidden = [
      ...new Set(
        (value.hidden as unknown[]).filter(
          (id): id is HarnessId => typeof id === "string" && id.length > 0,
        ),
      ),
    ];
    if (hidden.length > 0) next.hidden = hidden;
  }
  return next;
}

function writeAll(next: Stored): void {
  revision += 1;
  cache = next;
  const serialized = JSON.stringify(next);
  cacheRaw = serialized;
  try {
    localStorage.setItem(KEY, serialized);
  } catch {
    // private mode / quota
  }
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(PROJECT_PROVIDERS_CHANGE_EVENT));
}

/** Clears pinned removed accounts and strips references to them from every project and group default. */
export function pruneProjectProviderAccounts(
  isRemoved: (harness: HarnessId, accountId: string) => boolean,
): boolean {
  const all = readAll();
  let changed = false;
  const next: Stored = {};
  for (const [key, entry] of Object.entries(all)) {
    const updated: ProjectProviderSettings = { ...entry };
    if (
      updated.defaultHarness &&
      updated.defaultAccount &&
      isRemoved(updated.defaultHarness, updated.defaultAccount)
    ) {
      delete updated.defaultAccount;
      changed = true;
    }
    if (updated.accounts) {
      const keptAccounts: Partial<Record<HarnessId, string>> = {};
      for (const [rawHarness, accountId] of Object.entries(updated.accounts)) {
        const harness = rawHarness as HarnessId;
        if (accountId && isRemoved(harness, accountId)) {
          changed = true;
          continue;
        }
        if (accountId) keptAccounts[harness] = accountId;
      }
      updated.accounts = Object.keys(keptAccounts).length ? keptAccounts : undefined;
    }
    if (updated.defaults) {
      const keptDefaults: Partial<Record<HarnessId, ProviderSessionDefaults>> = {};
      for (const [rawHarness, def] of Object.entries(updated.defaults)) {
        const harness = rawHarness as HarnessId;
        if (!def) continue;
        const extras = pruneDelegationAccounts(def.extras, isRemoved);
        if (extras !== def.extras) changed = true;
        const cleaned = normalizeProviderDefaults({
          ...def,
          ...(extras && Object.keys(extras).length ? { extras } : { extras: undefined }),
        });
        if (Object.keys(cleaned).length) keptDefaults[harness] = cleaned;
        else if (Object.keys(def).length) changed = true;
      }
      updated.defaults = Object.keys(keptDefaults).length ? keptDefaults : undefined;
    }
    const clean = normalize(updated);
    if (!empty(clean)) next[key] = clean;
    else changed = true;
  }
  if (!changed) return false;
  writeAll(next);
  return true;
}
