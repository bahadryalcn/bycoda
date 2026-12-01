import {
  advisorFollowsChat,
  AUTOMATIC_SUBAGENTS,
  CROSS_ADVISOR_KEY,
  CROSS_SUBAGENTS_KEY,
  decodeAdvisor,
  decodeSubagentSelection,
  delegateRefKey,
  encodeAdvisor,
  encodeSubagents,
  type DelegateModelRef,
} from "../../../shared/model/host-contracts/delegation";
import {
  DEFAULT_PROVIDER_ACCOUNT_ID,
  supportsProviderAccounts,
} from "../../providers/public/providerAccounts";
import type { DraftTarget } from "./draftTarget";

type Settings = Record<string, string>;

/** The account a helper gets when nobody chose one for the computer that runs the draft. */
export type HelperAccount = { id: string } | "reading" | "unclear";

/** An open account is a helper without one; only `helperAccountsOpen` targets have them. */
const isOpen = (ref: DelegateModelRef) =>
  !ref.providerAccountId && supportsProviderAccounts(ref.harness);

const withoutAccount = ({ harness, model }: DelegateModelRef): DelegateModelRef => ({
  harness,
  model,
});

function explicitSubagents(settings: Readonly<Settings>): DelegateModelRef[] {
  const selection = decodeSubagentSelection(settings[CROSS_SUBAGENTS_KEY]);
  return selection === AUTOMATIC_SUBAGENTS ? [] : selection;
}

/** Off, Automatic, the effort limit and image models name no account, so they stay. */
function mapHelpers(
  settings: Readonly<Settings>,
  advisor: (ref: DelegateModelRef) => DelegateModelRef,
  subagent: (ref: DelegateModelRef) => DelegateModelRef,
): Settings {
  const next = { ...settings };
  const saved = decodeAdvisor(settings[CROSS_ADVISOR_KEY]);
  if (saved) next[CROSS_ADVISOR_KEY] = encodeAdvisor(advisor(saved))!;
  const subagents = explicitSubagents(settings);
  if (subagents.length) next[CROSS_SUBAGENTS_KEY] = encodeSubagents(subagents.map(subagent))!;
  return next;
}

/**
 * The target on another computer. Account ids name different accounts there, even `default`, so
 * its advisor and subagents keep only their models.
 */
export function openHelperAccounts(target: DraftTarget): DraftTarget {
  const settings = mapHelpers(target.settings, withoutAccount, withoutAccount);
  const advisor = decodeAdvisor(settings[CROSS_ADVISOR_KEY]);
  return (advisor && isOpen(advisor)) || explicitSubagents(settings).some(isOpen)
    ? { ...target, settings, helperAccountsOpen: true }
    : { ...target, settings };
}

/**
 * Leaves the account of an advisor that followed its Claude chat open when the chat goes to
 * another provider. Returns undefined when there is no such advisor.
 */
export function openAdvisorOnSwitch(
  settings: Readonly<Settings>,
  from: { harness: string; settings: Readonly<Settings> },
  to: string,
): Settings | undefined {
  const advisor = decodeAdvisor(from.settings[CROSS_ADVISOR_KEY]);
  if (!advisor || to === "claude" || !advisorFollowsChat(from.harness, advisor)) return undefined;
  return { ...settings, [CROSS_ADVISOR_KEY]: encodeAdvisor(withoutAccount(advisor))! };
}

/** Gives each open helper its account. `state` is why one is still open. */
export function settleHelperAccounts(
  settings: Settings,
  harness: string,
  accountFor: (provider: DelegateModelRef["harness"]) => HelperAccount,
): { settings: Settings; state: "settled" | "reading" | "unclear" } {
  const left = new Set<HelperAccount>();
  const settle = (ref: DelegateModelRef): DelegateModelRef => {
    if (!isOpen(ref)) return ref;
    const account = accountFor(ref.harness);
    if (typeof account === "object") return { ...ref, providerAccountId: account.id };
    left.add(account);
    return ref;
  };
  const settled = mapHelpers(
    settings,
    (ref) => (advisorFollowsChat(harness, ref) ? ref : settle(ref)),
    settle,
  );
  return {
    settings: settled,
    state: left.has("unclear") ? "unclear" : left.has("reading") ? "reading" : "settled",
  };
}

/**
 * What a change saves in a target with open accounts. An account that was only filled in stays
 * open. A helper that somebody picked without one gets `default`, which is where it would run.
 */
export function keepHelperAccountsOpen(input: {
  /** As saved in the target, as shown with its accounts filled in, and as changed. */
  saved: Readonly<Settings>;
  shown: Readonly<Settings>;
  next: Settings;
  harness: string;
  repicked?: string;
}): Settings {
  const { saved, shown, next, harness, repicked } = input;
  const picked = (ref: DelegateModelRef): DelegateModelRef =>
    isOpen(ref) ? { ...ref, providerAccountId: DEFAULT_PROVIDER_ACCOUNT_ID } : ref;
  const kept = (key: string) =>
    repicked !== key && saved[key] !== undefined && next[key] === shown[key];

  const open = new Set(explicitSubagents(saved).filter(isOpen).map(delegateRefKey));
  const before = new Set(explicitSubagents(shown).map(delegateRefKey));
  const result = mapHelpers(
    next,
    (ref) => (advisorFollowsChat(harness, ref) ? ref : picked(ref)),
    (ref) => {
      const bare = withoutAccount(ref);
      return before.has(delegateRefKey(ref)) && open.has(delegateRefKey(bare)) ? bare : picked(ref);
    },
  );
  for (const key of [CROSS_ADVISOR_KEY, CROSS_SUBAGENTS_KEY])
    if (kept(key)) result[key] = saved[key]!;
  return result;
}
