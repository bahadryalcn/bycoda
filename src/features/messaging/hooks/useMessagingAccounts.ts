import { useEffect, useRef, useState } from "react";
import { errorText } from "../../../shared/lib/errors";
import { listMessagingAccounts, MESSAGING_ACCOUNTS_CHANGE_EVENT } from "../model/messagingApi";
import { getGroupLockView, subscribeGroupLock } from "../../group-lock/public/projectLock";
import {
  messagingPurgeGeneration,
  subscribeMessagingCaches,
  syncMessagingAccounts,
} from "../model/messagingCache";
import type { MessagingAccount } from "../model/messagingTypes";

// Last-known accounts seed the next mount so the Messages tab does not blink in.
let lastAccounts: MessagingAccount[] = [];
subscribeMessagingCaches((accountId, accessError) => {
  if (accessError) return;
  lastAccounts = lastAccounts.filter((account) => account.id !== accountId);
});

export type MessagingAccountsState = {
  accounts: MessagingAccount[];
  /** True once the first read settled (success or failure). */
  loaded: boolean;
  error: string | null;
};

/** Messaging accounts, re-read when Settings adds, edits or removes one. Only the newest read writes. */
export function useMessagingAccounts(enabled = true): MessagingAccountsState {
  const [state, setState] = useState<MessagingAccountsState>(() => ({
    accounts: enabled ? lastAccounts : [],
    loaded: false,
    error: null,
  }));
  const generation = useRef(0);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Reauthorize native account metadata after account edits or unlock.
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const load = () => {
      const current = ++generation.current;
      const privacyGeneration = messagingPurgeGeneration();
      if (getGroupLockView().storageAvailable === false) return;
      Promise.resolve()
        .then(() => listMessagingAccounts())
        .then((accounts) => {
          if (
            !alive ||
            current !== generation.current ||
            privacyGeneration !== messagingPurgeGeneration()
          )
            return;
          if (!Array.isArray(accounts))
            throw new Error("The account returned an unexpected response.");
          const list = accounts;
          syncMessagingAccounts(list);
          lastAccounts = list;
          setState({ accounts: list, loaded: true, error: null });
        })
        .catch((error: unknown) => {
          if (
            !alive ||
            current !== generation.current ||
            privacyGeneration !== messagingPurgeGeneration()
          )
            return;
          // Keep the last-known accounts; a failed read must not hide their threads.
          setState((previous) => ({ ...previous, loaded: true, error: errorText(error) }));
        });
    };
    load();
    window.addEventListener(MESSAGING_ACCOUNTS_CHANGE_EVENT, load);
    const forgetAccount = subscribeMessagingCaches((accountId, accessError) => {
      if (accessError) return;
      setState((previous) => ({
        ...previous,
        accounts: previous.accounts.filter((account) => account.id !== accountId),
      }));
    });
    let privacy = getGroupLockView();
    const unsubscribe = subscribeGroupLock(() => {
      const next = getGroupLockView();
      const authorizedAgain =
        next.storageAvailable !== false &&
        (privacy.storageAvailable === false ||
          [...privacy.lock.lockedGroupIds].some((id) => !next.lock.lockedGroupIds.has(id)));
      privacy = next;
      if (authorizedAgain) load();
    });
    return () => {
      alive = false;
      window.removeEventListener(MESSAGING_ACCOUNTS_CHANGE_EVENT, load);
      forgetAccount();
      unsubscribe();
    };
  }, [enabled]);

  return enabled ? state : { accounts: [], loaded: true, error: null };
}
