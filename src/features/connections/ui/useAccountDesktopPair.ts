import { useEffect, useState } from "react";
import {
  accountApi,
  accountDeviceInfo,
  isSignedIn,
  reportAccountFailure,
  requestDesktopPair,
  useAccountState,
} from "../../account";
import { startAccountDesktopPair, type AccountPairPlan } from "../model/accountDesktopPairing";
import { NearbyUnsupported, startNearbyPair, type NearbyPairPlan } from "../model/nearbyPairing";
import type { RemoteMachine } from "../model/protocol";

/** An account plan names the account's device id; a nearby plan only the addresses to ask. */
export type PairPlan = AccountPairPlan | NearbyPairPlan;

export type AccountPairView =
  | { step: "starting" }
  | { step: "waiting"; code: string }
  | { step: "connected"; machine: RemoteMachine }
  | { step: "denied" | "expired" | "unavailable" | "outdated" | "invalid" }
  | { step: "failed"; reason: unknown };

/**
 * Runs one pairing request while the dialog is open and cancels it when it closes.
 * `retry()` starts a fresh request (a new key and a new code).
 */
export function useAccountDesktopPair(plan: PairPlan) {
  const account = useAccountState();
  const nearby = !("deviceId" in plan);
  // A nearby request needs no account, so signing in or out meanwhile does not restart it.
  const deviceId = !nearby && isSignedIn(account) ? account.deviceId : null;
  const [view, setView] = useState<AccountPairView>({ step: "starting" });
  const [attempt, setAttempt] = useState(0);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- holds one pair request (polling) open while the dialog is mounted and cancels it on close
  useEffect(() => {
    if (!nearby && !deviceId) return;
    let current = true;
    const controller = new AbortController();
    let cancel: (() => void) | undefined;
    const show = (next: AccountPairView) => {
      if (current) setView(next);
    };
    (async () => {
      show({ step: "starting" });
      const { name: deviceName, platform } = await accountDeviceInfo();
      if (!current) return;
      const { signal } = controller;
      const flow =
        "deviceId" in plan
          ? await startAccountDesktopPair(plan, {
              request: (target) =>
                requestDesktopPair(target, { api: accountApi(), deviceId: deviceId!, signal }),
              deviceName,
              signal,
            })
          : await startNearbyPair(plan, { deviceName, platform, signal });
      cancel = flow.cancel;
      if (!current) flow.cancel();
      show({ step: "waiting", code: flow.code });
      const result = await flow.result;
      if (result.state === "connected") show({ step: "connected", machine: result.machine });
      else if (result.state === "failed") show({ step: "failed", reason: result.reason });
      else if (result.state !== "cancelled") show({ step: result.state });
    })().catch((error) => {
      if (nearby)
        return show(
          error instanceof NearbyUnsupported
            ? { step: "outdated" }
            : { step: "failed", reason: error },
        );
      reportAccountFailure(error).catch(() => undefined);
      show({ step: "unavailable" });
    });
    return () => {
      current = false;
      controller.abort();
      cancel?.();
    };
  }, [plan, nearby, deviceId, attempt]);

  return {
    view,
    retry: () => setAttempt((value) => value + 1),
    signedIn: nearby || deviceId !== null,
  };
}
