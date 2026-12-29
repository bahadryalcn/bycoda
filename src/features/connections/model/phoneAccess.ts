import type { MobileAccessStatus } from "../../../integrations/mobile-access";
import type { MobileAccessMode } from "../../../integrations/mobile-lan";
import { errorText } from "../../../shared/lib/errors";
import { phonePairingCode } from "./phonePairingContract";
import type { PhoneAccess, PhonePairingApi, PhonePairingCreated } from "./phonePairingTypes";
import type { RemoteMachine } from "./protocol";
import { sanitizeConnectionError } from "./remoteConnection";

/** The order a phone tries them in: home first, then Tailscale. */
const MODES: readonly MobileAccessMode[] = ["lan", "tailscale"];

/** What both listeners report after a step, and why it failed on one of them, if it did. */
type BothListeners = { access: PhoneAccess; failure?: PromiseRejectedResult };

/** Runs one step on both listeners. On enable (`failClosed`), a rejected mode cannot keep a stale ready route. */
async function onBoth(
  previous: PhoneAccess,
  step: (mode: MobileAccessMode) => Promise<MobileAccessStatus | undefined>,
  options: { failClosed?: boolean } = {},
): Promise<BothListeners> {
  const results = await Promise.allSettled(MODES.map(step));
  const access: PhoneAccess = { ...previous };
  results.forEach((result, index) => {
    const mode = MODES[index]!;
    if (result.status === "fulfilled" && result.value) {
      access[mode] = result.value;
    } else if (result.status === "rejected" && options.failClosed) {
      const prior = previous[mode];
      const reason = sanitizeConnectionError(errorText(result.reason));
      access[mode] = {
        mode,
        state: "unavailable",
        ...(prior?.addresses ? { addresses: prior.addresses } : {}),
        ...(prior?.addressInterfaces ? { addressInterfaces: prior.addressInterfaces } : {}),
        ...(reason ? { reason } : {}),
      };
    }
  });
  return { access, failure: results.find((result) => result.status === "rejected") };
}

/** Fails only when neither listener could be read. */
export async function readPhoneAccess(
  api: PhonePairingApi,
  machine: RemoteMachine,
): Promise<PhoneAccess> {
  const { access, failure } = await onBoth({}, (mode) => api.access(machine, mode));
  if (failure && !Object.keys(access).length) throw failure.reason;
  return access;
}

/**
 * Turns both phone listeners on or off, whatever they report now: the Host keeps the choice of one
 * that has no address and follows it when its network returns.
 */
export function switchPhoneAccess(
  api: PhonePairingApi,
  machine: RemoteMachine,
  on: boolean,
  access: PhoneAccess,
  lanAddress?: string,
): Promise<BothListeners> {
  if (on)
    return onBoth(
      access,
      (mode) => api.enable(machine, mode, mode === "lan" ? lanAddress : undefined),
      { failClosed: true },
    );
  // The Host looks at the Tailscale listener again when the home network one closes, so that
  // choice is saved first and cannot open it once more.
  const tailscale = (async () => api.disable?.(machine, "tailscale"))();
  return onBoth(access, async (mode) => {
    if (mode === "tailscale") return tailscale;
    await tailscale.catch(() => undefined);
    return api.disable?.(machine, mode);
  });
}

/**
 * Turns on phone access on every private network, so one code works at home and away. Fails only
 * when no listener is ready and one could not be asked.
 */
export async function enablePhoneAccess(
  api: PhonePairingApi,
  machine: RemoteMachine,
  known: PhoneAccess,
  lanAddress?: string,
): Promise<PhoneAccess> {
  const { access, failure } = await switchPhoneAccess(api, machine, true, known, lanAddress);
  if (failure && !readyPhoneRoutes(access).length) throw failure.reason;
  return access;
}

/** Off although it has an address, or it failed on one it could try again. */
export const canTurnOn = (status: MobileAccessStatus) =>
  status.state === "setup-required" ||
  (status.state === "unavailable" && Boolean(status.addresses?.length));

/** Whether showing a code can work now: a listener is on or can be turned on. */
export const canPairPhone = (access: PhoneAccess) =>
  MODES.some((mode) => {
    const state = access[mode]?.state;
    return state === "ready" || state === "setup-required";
  });

export const readyPhoneRoutes = (access: PhoneAccess): MobileAccessMode[] =>
  MODES.filter((mode) => access[mode]?.state === "ready");

/** The code for a phone: every ready route, home first. */
export function phoneAccessCode(
  machine: RemoteMachine,
  access: PhoneAccess,
  created: PhonePairingCreated,
) {
  const [primary, ...others] = readyPhoneRoutes(access).map((mode) => access[mode]!);
  return phonePairingCode(
    machine,
    primary!,
    created,
    others.flatMap(({ endpoint, lanKey }) => (endpoint ? [{ endpoint, lanKey }] : [])),
  );
}
