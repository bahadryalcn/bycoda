import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { loadLastModelChoice } from "../../sessions/public/models";
import { forgetDraftTarget, HELPER_SETTINGS, type DraftTarget } from "../model/draftTarget";
import {
  createDraftStore,
  resolveDraft,
  type DraftPlace,
  type ResolvedDraft,
} from "../model/draftTargetState";
import type { DraftGate } from "../model/firstSend";
import { machineDraftConfiguration } from "../model/machineDraftDefaults";
import type { Configuration } from "../model/remoteSessionTypes";

export type DraftTargetInput = DraftPlace & {
  chatId: string;
  /** What the tab shows before anything is chosen or the machine's defaults arrive. */
  initial: DraftTarget;
  /** The Host's conversation; once there is one, nothing is unsent. */
  sessionId?: string;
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
  /** The owner's change. Pass `accountChosen` only when they picked the account itself. */
  choose: (update: (current: Configuration) => Configuration, accountChosen?: boolean) => void;
  /** For `checkFirstSend`. */
  gate: DraftGate;
} {
  const { chatId, sessionId, machineId, environmentId, capabilities, online } = input;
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
    for (const wake of [...waiting]) wake();
  });
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- ends the wait of a send when its pane closes, so its message is kept
  useEffect(
    () => () => {
      for (const wake of [...waiting]) wake();
    },
    [waiting],
  );
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- reads the machine's defaults for an unsent conversation when the machine can answer
  useEffect(() => {
    if (!sessionId) store.connect(machineId, environmentId, capabilities, online);
  }, [store, sessionId, machineId, environmentId, capabilities, online]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- saves the machine's defaults as this conversation's target once, and drops the target once its Host has the conversation
  useEffect(() => {
    if (sessionId) return forgetDraftTarget(chatId);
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
    store.seed({ harness, model, settings, mode });
  }, [
    store,
    chatId,
    sessionId,
    target,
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
    ): void => {
      const shown = read().configuration;
      const next = update(shown);
      const current = store.get().target;
      const kept = next.harness === current?.harness ? current.account : undefined;
      const chosenAccount = accountChosen ? (next.providerAccountId ?? null) : kept;
      const switched = next.harness !== shown.harness || next.model !== shown.model;
      const chosen = switched
        ? "owner"
        : (current?.chosen ?? (accountChosen ? "provider" : undefined));
      // A model change only carries the helpers shown. Changing one of them keeps all of them.
      const helpersOpen =
        !!current?.helpersOpen &&
        (switched || HELPER_SETTINGS.every((id) => next.settings[id] === shown.settings[id]));
      const settings = helpersOpen
        ? Object.fromEntries(
            Object.entries(next.settings).filter(([id]) => !HELPER_SETTINGS.includes(id)),
          )
        : next.settings;
      store.keep({
        harness: next.harness,
        model: next.model,
        settings,
        mode: next.mode,
        ...(helpersOpen ? { helpersOpen: true as const } : {}),
        ...(chosen ? { chosen } : {}),
        ...(chosenAccount === undefined ? {} : { account: chosenAccount }),
      });
    };
    const gate: DraftGate = {
      hold: () => {
        if (store.get().target) return;
        const { harness, model, settings, mode } = read().configuration;
        store.keep({ harness, model, settings, mode });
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
  return { draft, ...actions };
}
