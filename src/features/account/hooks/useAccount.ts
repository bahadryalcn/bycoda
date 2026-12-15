import type { AccountContext } from "@bycoda/account-contracts";
import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { NativeAuthProvider, SupabaseOAuthProvider } from "../model/accountNative";
import { accountController, restartAccount, startAccount } from "../model/accountService";
import { isSignedIn, type AccountState } from "../model/accountState";

export function useAccountState(): AccountState {
  const controller = accountController();
  return useSyncExternalStore(controller.subscribe, controller.getState);
}

export function useAccountAuthProvider(): NativeAuthProvider {
  const controller = accountController();
  return useSyncExternalStore(controller.subscribe, controller.getAuthProvider);
}

/** Account state plus the actions of the account screen. Starts the account on first use. */
export function useAccount() {
  const state = useAccountState();
  const authProvider = useAccountAuthProvider();
  useEffect(() => {
    startAccount().catch(() => undefined);
  }, []);
  const controller = accountController();
  return {
    state,
    authProvider,
    signIn: useCallback(() => controller.signIn(), [controller]),
    signInWithProvider: useCallback(
      (provider: SupabaseOAuthProvider) => controller.signInWithProvider(provider),
      [controller],
    ),
    cancelSignIn: useCallback(() => controller.cancelSignIn(), [controller]),
    requestEmailCode: useCallback(
      (email: string) => controller.requestEmailCode(email),
      [controller],
    ),
    verifyEmailCode: useCallback(
      (email: string, code: string) => controller.verifyEmailCode(email, code),
      [controller],
    ),
    signInWithPassword: useCallback(
      (email: string, password: string) => controller.signInWithPassword(email, password),
      [controller],
    ),
    signOut: useCallback(() => controller.signOut(), [controller]),
    deactivate: useCallback((reason?: string) => controller.deactivate(reason), [controller]),
    reactivate: useCallback(() => controller.reactivate(), [controller]),
    retry: useCallback(() => restartAccount(), []),
  };
}

/**
 * What the rest of the app may read about the account. `organizations` is the extension
 * point for the team plan: it is empty today and UI renders nothing for an empty list.
 */
export function useAccountContext(): AccountContext | null {
  const state = useAccountState();
  return isSignedIn(state) ? state.context : null;
}
