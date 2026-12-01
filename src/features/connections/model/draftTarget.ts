import { MODEL_ROUTING_DELEGATION_KEYS } from "../../../shared/model/host-contracts/model-routing";
import { DEFAULT_PROVIDER_ACCOUNT_ID } from "../../providers/public/providerAccounts";
import { RUNTIME_MODES, type RuntimeMode } from "../../sessions/public/session";
import { isRemoteProvider, type RemoteProvider } from "./protocol";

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
  /** Nobody chose the advisor or helpers, so the machine's defaults fill them in. */
  helpersOpen?: true;
};

/** Claude's own helper settings, with the value that means nobody chose one. */
const NATIVE_HELPERS = { advisor: "default", subagentModel: "default", subagentPolicy: "fallback" };

/** The settings that `helpersOpen` leaves to the machine. */
export const HELPER_SETTINGS: readonly string[] = [
  ...MODEL_ROUTING_DELEGATION_KEYS,
  ...Object.keys(NATIVE_HELPERS),
];

/** Whether settings name an advisor or helpers. Turning one off is a choice too. */
export function choosesHelpers(settings: Readonly<Record<string, string>> | undefined): boolean {
  return (
    MODEL_ROUTING_DELEGATION_KEYS.some((id) => settings?.[id] !== undefined) ||
    Object.entries(NATIVE_HELPERS).some(([id, unset]) => !!settings?.[id] && settings[id] !== unset)
  );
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
 * Pass `helpersOpen` when its settings hold no defaults for the advisor and helpers yet.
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
): void {
  if (!isRemoteProvider(session.harness)) return;
  saveDraftTarget(session.id, {
    harness: session.harness,
    model: session.model,
    settings: session.modelSettings ?? {},
    mode: session.runtimeMode,
    chosen,
    ...(accountId ? { account: accountId === DEFAULT_PROVIDER_ACCOUNT_ID ? null : accountId } : {}),
    ...(helpersOpen ? { helpersOpen: true as const } : {}),
  });
}

function parse(stored: string | null): DraftTarget | undefined {
  if (!stored) return undefined;
  try {
    const { harness, model, settings, mode, chosen, account, helpersOpen } = JSON.parse(
      stored,
    ) as Record<string, unknown>;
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
      ...(helpersOpen === true ? { helpersOpen } : {}),
    };
  } catch {
    return undefined;
  }
}
