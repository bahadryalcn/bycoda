import type { DesktopPairRequest, DesktopPairTarget } from "../../account";
import { readDesktopPairingCode, redeemConnectScheme } from "./connectSchemePairing";
import type { ConnectSchemePayload } from "./connectScheme";
import type { RemoteMachine } from "./protocol";

/** What the other computer needs to be asked: its account device id and Host identity. */
export type AccountPairPlan = DesktopPairTarget & { name: string };

export type AccountPairResult =
  | { state: "connected"; machine: RemoteMachine }
  | { state: "denied" | "expired" | "cancelled" }
  /** `outdated`: the other computer's version cannot answer a computer. */
  | { state: "outdated" | "invalid" }
  | { state: "failed"; reason: unknown };

export type AccountPairFlow = {
  code: string;
  expiresAt: string;
  result: Promise<AccountPairResult>;
  cancel: () => void;
};

export type AccountPairDeps = {
  request: (target: DesktopPairTarget) => Promise<DesktopPairRequest>;
  redeem?: (
    payload: ConnectSchemePayload,
    options: { deviceName: string },
  ) => Promise<RemoteMachine>;
  /** This computer's display name, shown on the other computer's host as the new device. */
  deviceName: string;
  signal?: AbortSignal;
};

/**
 * One click from the list: ask the account computer, wait for its owner to allow, open the sealed
 * answer, then pair over the addresses it carries and save the machine with all of them. The answer
 * must name the Host the account listed; anything else is dropped before a credential is asked for.
 */
export async function startAccountDesktopPair(
  plan: AccountPairPlan,
  deps: AccountPairDeps,
): Promise<AccountPairFlow> {
  const request = await deps.request({
    deviceId: plan.deviceId,
    environmentId: plan.environmentId,
  });
  const redeem = deps.redeem ?? redeemConnectScheme;
  let cancelled = deps.signal?.aborted ?? false;
  const cancel = () => {
    cancelled = true;
    request.cancel();
  };
  deps.signal?.addEventListener("abort", cancel, { once: true });
  if (cancelled) request.cancel();
  async function finish(): Promise<AccountPairResult> {
    const outcome = await request.outcome;
    if (cancelled) return { state: "cancelled" };
    if (outcome.state !== "sealed") return outcome;
    const payload = readDesktopPairingCode(outcome.ticketJson);
    if (payload === "outdated") return { state: "outdated" };
    if (payload === "invalid" || payload.environmentId !== plan.environmentId)
      return { state: "invalid" };
    try {
      const machine = await redeem(
        { ...payload, name: plan.name },
        { deviceName: deps.deviceName },
      );
      if (cancelled) return { state: "cancelled" };
      return { state: "connected", machine };
    } catch (reason) {
      if (cancelled) return { state: "cancelled" };
      return { state: "failed", reason };
    }
  }
  return {
    code: request.code,
    expiresAt: request.expiresAt,
    result: finish()
      .catch((error): AccountPairResult => {
        if (cancelled) return { state: "cancelled" };
        throw error;
      })
      .finally(() => deps.signal?.removeEventListener("abort", cancel)),
    cancel,
  };
}
