import { t } from "../../../shared/i18n";
import { createDesktopPairingCode } from "./connectSchemePairing";
import { PairingProblem } from "./pairingProblem";
import {
  enablePhoneAccess,
  phoneAccessCode,
  readPhoneAccess,
  readyPhoneRoutes,
} from "./phoneAccess";
import { phonePairingApi } from "./phonePairingApi";
import type { PhonePairingApi } from "./phonePairingTypes";
import type { RemoteMachine } from "./protocol";

/**
 * The answer for a device that asked through the account, created after the owner chose Allow. A
 * computer gets what a connect link carries. A phone gets the code the QR shows: phone access turns
 * on for every private network this computer has. The ticket comes from the owner-gated
 * `mobile.pairing.create`; `cancel` releases it when the handoff fails.
 */
export async function createAccountPairingCode(
  machine: RemoteMachine,
  options: {
    requester: "desktop" | "phone";
    /** Whether the new computer may read files outside registered projects. */
    readAllFiles?: boolean;
  },
  api: PhonePairingApi = phonePairingApi,
) {
  if (options.requester === "desktop")
    return createDesktopPairingCode(machine, { readAllFiles: options.readAllFiles });
  const access = await enablePhoneAccess(api, machine, await readPhoneAccess(api, machine));
  if (!readyPhoneRoutes(access).length)
    throw new PairingProblem(
      t(
        "This computer is not on a network your phone can reach. Connect it to Wi-Fi, then try again.",
      ),
    );
  const created = await api.create(machine, "phone");
  return {
    code: phoneAccessCode(machine, access, created),
    cancel: () => api.cancel(machine, created.pairingId),
  };
}
