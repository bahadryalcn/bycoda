import { useEffect } from "react";
import { accountApi, reportAccountFailure } from "../model/accountApi";
import { tauriAccountNative } from "../model/accountNative";
import { accountIdentity, accountSharingDestination } from "../model/accountService";
import { startAccountUsageSync } from "../model/accountUsageSync";
import { startAnonymousStats } from "../model/anonymousStats";
import { startAnonymousUsage } from "../model/anonymousUsage";
import { useAccountState } from "./useAccount";

/** The optional daily statistics signal; inert unless the user said yes and the API is set. */
export function useAnonymousStats(): void {
  const state = useAccountState();
  const userId = state.phase === "signed-in" ? state.context.user.id : null;
  const deviceId = state.phase === "signed-in" ? state.deviceId : null;

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Keeps the opt-in app-open timer mounted with the account platform.
  useEffect(() => startAnonymousStats({ native: tauriAccountNative, review: true }), []);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Owns the token-report timer and consent subscription until platform unmount.
  useEffect(() => startAnonymousUsage(tauriAccountNative, true), []);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Owns the signed-in per-provider usage sync timer and consent subscription for this registered device.
  useEffect(() => {
    if (!userId || !deviceId) return;
    return startAccountUsageSync({
      userId,
      deviceId,
      getApi: accountApi,
      getDestination: accountSharingDestination,
      isCurrentAccount: () => accountIdentity().accountId === userId,
      onError: reportAccountFailure,
      review: true,
    });
  }, [userId, deviceId]);
}
