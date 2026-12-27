import type {
  HostModelCatalog,
  HostSession,
  RemoteProvider,
} from "../../src/features/connections/model/protocol";
import { modelDisplayName } from "../../src/features/sessions/model/modelDisplayName";
import {
  BACKGROUND_OWNER_KEY,
  CROSS_ADVISOR_KEY,
  DELEGATION_PARENT_KEY,
  decodeAdvisor,
  encodeAdvisor,
} from "../../src/shared/model/host-contracts/delegation";
import {
  currentAccountId,
  currentModel,
  type KeptAccount,
} from "../../src/shared/model/currentTarget";
import type { HarnessId } from "../../src/shared/model/harnessIdentity";
import {
  machineProjectAccount,
  machineProjectSettings,
} from "../../src/shared/model/machineProviderDefaults";
import { modelRoutingProjectKey } from "../../src/shared/model/modelRoutingPools";
import { applyDisabledModels } from "../domains/models/disabled-models";
import { readModelRouting } from "../model-routing/storage";
import { readProviderDefaults } from "../provider-defaults/storage";
import type { HostStore } from "../store";
import { readDisabledModels } from "./disabled-models";
import { readProviderAccountStyles } from "./provider-account-styles";
import { isProfileProvider, providerAccountDir } from "./provider-accounts";

type AccountStyles = Record<
  string,
  { isDefault?: boolean; duplicateOf?: string; label?: string; kind?: KeptAccount["kind"] }
>;

const accountStyles = async (store: HostStore, provider: string): Promise<AccountStyles> =>
  isProfileProvider(provider) ? ((await readProviderAccountStyles(store))[provider] ?? {}) : {};

/** The accounts the owner keeps, or undefined until the desktop published its list. */
async function keptAccounts(
  styles: AccountStyles,
  provider: string,
  exists: (provider: string, id: string) => Promise<boolean>,
): Promise<KeptAccount[] | undefined> {
  const listed = Object.entries(styles).filter(([, style]) => style.isDefault !== undefined);
  if (!listed.length) return undefined;
  const present = await Promise.all(
    listed.map(([id]) => (id === "default" ? true : exists(provider, id))),
  );
  return listed
    .filter((_, index) => present[index])
    .map(([id, { isDefault, kind }]) => ({ id, isDefault, ...(kind ? { kind } : {}) }));
}

const profileExists = async (provider: string, id: string) =>
  !!(await providerAccountDir(provider, id).catch(() => null));

/**
 * The account a saved one means now in this project (see `currentAccountId`). A named account is
 * returned as it is when no other one can stand for it, so the caller reports it as missing.
 */
export async function hostCurrentAccount(
  store: HostStore,
  input: {
    provider: string;
    accountId?: string;
    projectId: string;
    chat?: { harness: string; providerAccountId?: string };
  },
  exists = profileExists,
): Promise<string | undefined> {
  const { provider, accountId, chat } = input;
  const styles = await accountStyles(store, provider);
  const kept = await keptAccounts(styles, provider, exists);
  if (!kept) return accountId ?? "default";
  if (accountId && kept.some((account) => account.id === accountId)) return accountId;
  // The CLI's own profile can be the same sign-in as an account the owner keeps.
  const twin = accountId && styles[accountId]?.duplicateOf;
  if (twin && kept.some((account) => account.id === twin)) return twin;
  const cwd = (await store.project(input.projectId).catch(() => undefined))?.cwd;
  const [routing, defaults] = await Promise.all([
    readModelRouting(store),
    readProviderDefaults(store),
  ]);
  return (
    currentAccountId({
      accountId,
      kept,
      chatAccountId: chat?.harness === provider ? chat.providerAccountId : undefined,
      projectAccountId: machineProjectAccount(
        machineProjectSettings(defaults.document, cwd),
        provider as HarnessId,
      ),
      scope: cwd ? routing.projectKinds?.[modelRoutingProjectKey(cwd)] : undefined,
    }) ?? accountId
  );
}

export type CurrentChatTarget = {
  model: string;
  modelSettings: Record<string, string>;
  /** The account to move to; undefined keeps the conversation's account. */
  providerAccountId?: string;
  /** What changed, for the transcript. */
  note: string;
};

const modelName = (harness: HarnessId, id: string, catalog: HostModelCatalog | undefined) =>
  catalog?.models[harness as keyof HostModelCatalog["models"]]?.find((model) => model.id === id)
    ?.name ?? modelDisplayName(id, harness);

/**
 * Where a conversation continues when the owner turned its model off or removed its account.
 * Undefined while nothing changed. Background work and delegated children keep the target their
 * run recorded; their owners resolve it at run start.
 */
export async function currentChatTarget(
  store: HostStore,
  models: (waitFor: readonly RemoteProvider[]) => Promise<HostModelCatalog>,
  value: Pick<HostSession, "projectId" | "session">,
  exists = profileExists,
): Promise<CurrentChatTarget | undefined> {
  const { session } = value;
  const settings = session.modelSettings ?? {};
  if (session.managedBy || settings[DELEGATION_PARENT_KEY] || settings[BACKGROUND_OWNER_KEY])
    return undefined;
  const { harness } = session;
  const notes: string[] = [];
  // The CLI's own sign-in always exists here, so only a named account can be gone.
  const saved = session.providerAccountId;
  const account =
    saved && saved !== "default"
      ? await hostCurrentAccount(
          store,
          { provider: harness, accountId: saved, projectId: value.projectId },
          exists,
        )
      : saved;
  if (account && account !== saved) {
    const label = (await accountStyles(store, harness))[account]?.label ?? account;
    notes.push(`The account of this conversation was removed. Continuing on ${label}.`);
  }

  const disabled = await readDisabledModels(store);
  const advisor = decodeAdvisor(settings[CROSS_ADVISOR_KEY]);
  const isOff = (provider: string, model: string) =>
    !!disabled?.length &&
    !applyDisabledModels({ models: { [provider]: [{ id: model }, { id: "" }] } }, disabled).models[
      provider
    ]!.some(({ id }) => id === model);
  const modelOff = isOff(harness, session.model);
  const advisorOff = !!advisor && isOff(advisor.harness, advisor.model);
  let model = session.model;
  let modelSettings = settings;
  if (modelOff || advisorOff) {
    // An advisor whose provider has no list yet keeps its model for now; the turn does not wait.
    const all = await models(modelOff ? [harness as RemoteProvider] : []).catch(() => undefined);
    const offered = all && applyDisabledModels(all, disabled);
    const next = (provider: HarnessId, id: string) => {
      const list = offered?.models[provider as keyof HostModelCatalog["models"]];
      const found = list && currentModel(provider, id, list)?.id;
      if (!found || found === id) return undefined;
      notes.push(
        `${modelName(provider, id, all)} is turned off. Using ${modelName(provider, found, all)}.`,
      );
      return found;
    };
    if (modelOff) model = next(harness, session.model) ?? session.model;
    const nextAdvisor = advisorOff && next(advisor.harness, advisor.model);
    if (nextAdvisor)
      modelSettings = {
        ...settings,
        [CROSS_ADVISOR_KEY]: encodeAdvisor({ ...advisor!, model: nextAdvisor })!,
      };
  }
  if (!notes.length) return undefined;
  return {
    model,
    modelSettings,
    ...(account !== saved ? { providerAccountId: account } : {}),
    note: notes.join(" "),
  };
}
