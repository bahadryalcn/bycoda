import { HELPER_SETTINGS, onlyDecidedHelpers } from "../../../shared/model/helperSettings";
import { DEFAULT_PROVIDER_ACCOUNT_ID } from "../../providers/public/providerAccounts";
import { RUNTIME_MODES, type RuntimeMode } from "../../sessions/public/session";
import { isRemoteProvider, type RemoteProvider } from "./protocol";
import type { ProviderSwitchDefaults } from "./machineDraftDefaults";

export { choosesHelpers, HELPER_SETTINGS } from "../../../shared/model/helperSettings";

/**
 * What an unsent conversation starts with, saved per conversation. Once it exists, a machine's
 * defaults never replace its provider, model, settings or permissions. They can still give it an
 * account, unless somebody chose one.
 */
export type DraftTarget = {
  harness: RemoteProvider;
  model: string;
  settings: Record<string, string>;
  mode: RuntimeMode;
  /**
   * What somebody chose: the owner in this conversation, a model, or only a provider. A choice
   * the machine does not offer is refused, never replaced. Unset when defaults gave it.
   */
  chosen?: "owner" | "model" | "provider";
  /** The account somebody chose on this machine (`null` is the default one); unset is open. */
  account?: string | null;
  /** A provider pick uses the target machine's run settings when they are read. */
  switchDefaults?: ProviderSwitchDefaults;
  /**
   * The place's defaults fill in every helper setting that is not in `helpersChosen`. `settings`
   * never holds one of those, because a value from one place must not be used in another.
   */
  helpersOpen?: true;
  /** With `helpersOpen`: the helper settings somebody chose, also one they left without a value. */
  helpersChosen?: string[];
  /**
   * An advisor or subagent without an account has none that somebody chose for this machine. It
   * must get the one that is clear there, or the owner has to choose one.
   */
  helperAccountsOpen?: true;
};

/** `target` with only the helper settings in `chosen`; the rest come from each place. */
export function withOpenHelpers(target: DraftTarget, chosen: readonly string[] = []): DraftTarget {
  const { helpersChosen: _before, ...rest } = target;
  return {
    ...rest,
    settings: onlyDecidedHelpers(target.settings, chosen),
    helpersOpen: true,
    ...(chosen.length ? { helpersChosen: [...chosen] } : {}),
  };
}

const key = (chatId: string) => `bycoda.draftTarget:${chatId}`;
/** Targets that storage had no room for; they last until the app closes. */
const unsaved = new Map<string, DraftTarget>();

export function draftTarget(chatId: string): DraftTarget | undefined {
  return unsaved.get(chatId) ?? parse(localStorage.getItem(key(chatId)));
}

export function saveDraftTarget(chatId: string, target: DraftTarget): void {
  try {
    localStorage.setItem(key(chatId), JSON.stringify(target));
    unsaved.delete(chatId);
  } catch (error) {
    unsaved.set(chatId, target);
    console.warn("Could not save the draft's model", error);
  }
}

/** For a conversation that its Host has, or that takes a new place's defaults. */
export function forgetDraftTarget(chatId: string): void {
  unsaved.delete(chatId);
  localStorage.removeItem(key(chatId));
}

/**
 * Keeps the target a new conversation was made for. Its account stays open unless one is given.
 * Pass `helpersOpen` unless all its helper settings were chosen, with the ones that were.
 */
export function chooseDraftTarget(
  session: {
    id: string;
    harness: string;
    model: string;
    modelSettings?: Record<string, string>;
    runtimeMode: RuntimeMode;
  },
  chosen: "model" | "provider",
  accountId?: string,
  helpersOpen = false,
  helpersChosen: readonly string[] = [],
): void {
  if (!isRemoteProvider(session.harness)) return;
  const target: DraftTarget = {
    harness: session.harness,
    model: session.model,
    settings: session.modelSettings ?? {},
    mode: session.runtimeMode,
    chosen,
    ...(accountId ? { account: accountId === DEFAULT_PROVIDER_ACCOUNT_ID ? null : accountId } : {}),
  };
  saveDraftTarget(session.id, helpersOpen ? withOpenHelpers(target, helpersChosen) : target);
}

function parse(stored: string | null): DraftTarget | undefined {
  if (!stored) return undefined;
  try {
    const {
      harness,
      model,
      settings,
      mode,
      chosen,
      account,
      switchDefaults,
      helpersOpen,
      helpersChosen,
      helperAccountsOpen,
    } = JSON.parse(stored) as Record<string, unknown>;
    if (
      !isRemoteProvider(harness) ||
      typeof model !== "string" ||
      !settings ||
      typeof settings !== "object" ||
      Object.values(settings).some((value) => typeof value !== "string") ||
      !RUNTIME_MODES.includes(mode as RuntimeMode)
    )
      return undefined;
    return {
      harness,
      model,
      settings: settings as Record<string, string>,
      mode: mode as RuntimeMode,
      ...(chosen === "owner" || chosen === "model" || chosen === "provider" ? { chosen } : {}),
      ...(account === null || typeof account === "string" ? { account } : {}),
      ...parseSwitchDefaults(switchDefaults),
      ...(helpersOpen === true ? { helpersOpen } : {}),
      ...(helpersOpen === true && Array.isArray(helpersChosen)
        ? { helpersChosen: HELPER_SETTINGS.filter((id) => helpersChosen.includes(id)) }
        : {}),
      ...(helperAccountsOpen === true ? { helperAccountsOpen } : {}),
    };
  } catch {
    return undefined;
  }
}

function parseSwitchDefaults(raw: unknown): { switchDefaults?: ProviderSwitchDefaults } {
  if (!raw || typeof raw !== "object") return {};
  const { settings, mode } = raw as Record<string, unknown>;
  return {
    switchDefaults: {
      ...(Array.isArray(settings) && settings.every((id) => typeof id === "string")
        ? { settings }
        : {}),
      ...(mode === true ? { mode } : {}),
    },
  };
}
