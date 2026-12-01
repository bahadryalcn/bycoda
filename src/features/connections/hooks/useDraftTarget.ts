import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { loadLastModelChoice } from "../../sessions/public/models";
import { decidedHelpers, HELPER_SETTINGS } from "../../../shared/model/helperSettings";
import { CROSS_ADVISOR_KEY } from "../../../shared/model/host-contracts/delegation";
import { forgetDraftTarget, withOpenHelpers, type DraftTarget } from "../model/draftTarget";
import {
  createDraftStore,
  fixedAccount,
  resolveDraft,
  type DraftDefaults,
  type DraftPlace,
  type ResolvedDraft,
} from "../model/draftTargetState";
import type { DraftGate } from "../model/firstSend";
import { keepHelperAccountsOpen, openAdvisorOnSwitch } from "../model/helperAccounts";
import {
  machineDraftConfiguration,
  withPendingProviderDefaults,
} from "../model/machineDraftDefaults";
import type { Configuration } from "../model/remoteSessionTypes";

export type DraftTargetInput = DraftPlace & {
  chatId: string;
  /** What the tab shows before anything is chosen or the machine's defaults arrive. */
  initial: DraftTarget;
  /** The Host's conversation; once there is one, nothing is unsent. */
  sessionId?: string;
  /** A provider change in an existing chat needs the same Host defaults. */
  readExistingDefaults?: boolean;
  machineId: string;
  environmentId: string;
  capabilities?: readonly string[];
  online: boolean;
};

/**
 * The provider, model, settings, permissions and account an unsent conversation shows and starts
 * with. A target that somebody chose stays, and an account nobody chose always comes from the
 * place the conversation is in now.
 */
export function useDraftTarget(input: DraftTargetInput): {
  draft: ResolvedDraft;
  defaults: DraftDefaults;
  retryDefaults: () => void;
  /**
   * The owner's change. Pass `accountChosen` only when they picked the account itself, and
   * `repicked` when they picked the value a setting already has.
   */
  choose: (
    update: (current: Configuration) => Configuration,
    accountChosen?: boolean,
    repicked?: string,
  ) => void;
  /** For `checkFirstSend`. */
  gate: DraftGate;
} {
  const {
    chatId,
    sessionId,
    readExistingDefaults,
    machineId,
    environmentId,
    capabilities,
    online,
  } = input;
  const { hostPath, projectKey, catalog, providers, shellAccount } = input;
  const [store] = useState(() => createDraftStore(chatId));
  const [initial] = useState(input.initial);
  const { target, defaults } = useSyncExternalStore(store.subscribe, store.get);
  const accountHarness = shellAccount?.harness;
  const account = shellAccount?.account ?? null;
  // Effects in the pane depend on the draft's settings, so an unchanged draft keeps its identity.
  const place = useMemo<DraftPlace>(
    () => ({
      hostPath,
      projectKey,
      catalog,
      providers,
      ...(accountHarness ? { shellAccount: { harness: accountHarness, account } } : {}),
    }),
    [hostPath, projectKey, catalog, providers, accountHarness, account],
  );
  const draft = useMemo(
    () => resolveDraft(target ?? initial, defaults, place),
    [target, initial, defaults, place],
  );

  const latest = useRef({ place, online });
  const [waiting] = useState(() => new Set<() => void>());
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- hands the committed place to a waiting send, which reads it outside React
  useLayoutEffect(() => {
    latest.current = { place, online };
    for (const wake of waiting) wake();
  });
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- ends the wait of a send when its pane closes, so its message is kept
  useEffect(
    () => () => {
      for (const wake of waiting) wake();
    },
    [waiting],
  );
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- reads the machine's defaults for a new chat or provider choice when the machine can answer
  useEffect(() => {
    if (!sessionId || readExistingDefaults)
      store.connect(machineId, environmentId, capabilities, online);
  }, [store, sessionId, readExistingDefaults, machineId, environmentId, capabilities, online]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- saves the machine's defaults as this conversation's target once, and drops the target once its Host has the conversation
  useEffect(() => {
    if (sessionId) return forgetDraftTarget(chatId);
    if (target?.switchDefaults && draft.kind === "ready" && store.get().target === target) {
      const { switchDefaults: _pending, ...chosen } = target;
      const { settings, mode } = draft.configuration;
      store.keep({
        ...chosen,
        mode,
        settings: {
          ...Object.fromEntries(
            Object.entries(settings).filter(([id]) => !HELPER_SETTINGS.includes(id)),
          ),
          ...Object.fromEntries(
            Object.entries(target.settings).filter(([id]) => HELPER_SETTINGS.includes(id)),
          ),
        },
      });
      return;
    }
    if (target || defaults.kind !== "ready" || !online || !catalog || !providers.length) return;
    const seeded = machineDraftConfiguration({
      document: defaults.document,
      hostPath,
      projectKey,
      providers,
      models: (harness) => catalog.models[harness] ?? [],
      accounts: catalog.accounts,
      sticky: loadLastModelChoice(),
    });
    if (!seeded) return;
    const { harness, model, settings, mode = initial.mode } = seeded;
    store.seed(withOpenHelpers({ harness, model, settings, mode }));
  }, [
    store,
    chatId,
    sessionId,
    target,
    draft,
    initial,
    defaults,
    online,
    catalog,
    providers,
    hostPath,
    projectKey,
  ]);

  const [actions] = useState(() => {
    const read = () => {
      const state = store.get();
      return resolveDraft(state.target ?? initial, state.defaults, latest.current.place);
    };
    const choose = (
      update: (current: Configuration) => Configuration,
      accountChosen = false,
      repicked?: string,
    ): void => {
      const resolved = read();
      const shown = resolved.configuration;
      const next = update(shown);
      const { target: current, defaults } = store.get();
      const kept = next.harness === current?.harness ? current.account : undefined;
      const chosenAccount = accountChosen ? (next.providerAccountId ?? null) : kept;
      const switched = next.harness !== shown.harness || next.model !== shown.model;
      const chosen = switched
        ? "owner"
        : (current?.chosen ?? (accountChosen ? "provider" : undefined));
      const switchDefaults = withPendingProviderDefaults(
        shown,
        next,
        resolved.kind === "ready" ? undefined : current?.switchDefaults,
        repicked,
      );
      const target: DraftTarget = {
        harness: next.harness,
        model: next.model,
        settings: current?.helperAccountsOpen
          ? keepHelperAccountsOpen({
              saved: current.settings,
              shown: shown.settings,
              next: next.settings,
              harness: next.harness,
              repicked,
            })
          : next.settings,
        mode: next.mode,
        ...(switchDefaults ? { switchDefaults } : {}),
        ...(current?.helperAccountsOpen ? { helperAccountsOpen: true as const } : {}),
        ...(chosen ? { chosen } : {}),
        ...(chosenAccount === undefined ? {} : { account: chosenAccount }),
      };
      // Without a target, the helpers shown are only the tab's defaults.
      const helpersOpen = current ? !!current.helpersOpen : defaults.kind !== "none";
      // A model change only carries the helpers shown, so it decides none of them.
      const decided = switched ? [] : decidedHelpers(shown.settings, next.settings, repicked);
      const result = helpersOpen
        ? withOpenHelpers(target, [...new Set([...(current?.helpersChosen ?? []), ...decided])])
        : target;
      // The chat's account may still be unknown, and it depends on the place unless it was chosen.
      const opened =
        result.settings[CROSS_ADVISOR_KEY] !== undefined &&
        !fixedAccount(current, shown.harness, defaults)
          ? openAdvisorOnSwitch(result.settings, shown, next.harness)
          : undefined;
      store.keep(opened ? { ...result, settings: opened, helperAccountsOpen: true } : result);
    };
    const gate: DraftGate = {
      hold: () => {
        if (store.get().target) return;
        const { harness, model, settings, mode } = read().configuration;
        const held: DraftTarget = { harness, model, settings, mode };
        // Only a machine without defaults leaves the tab's helpers in place.
        store.keep(store.get().defaults.kind === "none" ? held : withOpenHelpers(held));
      },
      read,
      online: () => latest.current.online,
      retry: store.retry,
      giveUp: store.giveUp,
      changed: (ms) =>
        new Promise((resolve) => {
          const timer = ms === undefined ? undefined : setTimeout(() => done(), ms);
          const unsubscribe = store.subscribe(() => done());
          const done = () => {
            clearTimeout(timer);
            unsubscribe();
            waiting.delete(done);
            resolve();
          };
          waiting.add(done);
        }),
    };
    return { choose, gate };
  });
  return { draft, defaults, retryDefaults: store.retry, ...actions };
}
