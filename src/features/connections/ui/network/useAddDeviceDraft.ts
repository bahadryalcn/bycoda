import { useState } from "react";
import { hostOf, sshEntryText, type SshAddPlan } from "../../model/machineCandidates";
import { sshAddProblem, type AddProblem } from "../../model/pairingProblem";

/** What the owner typed or chose in Add device and what went wrong with it. */
export type AddDeviceValues = {
  /** The one field: a connect link or an SSH address. */
  entry: string;
  /** The found or attempted computer `entry` came from: its name, second address and identity. */
  plan?: SshAddPlan;
  /** A found computer whose user name is asked before SSH can start. */
  asking?: { plan: SshAddPlan; user: string };
  /** The found computer that needs a link copied on it. */
  linkFor?: string;
  error?: AddProblem;
  url: string;
  token: string;
  advancedOpen: boolean;
  /** Why the Host URL under Advanced did not connect. */
  urlError?: AddProblem;
};

const EMPTY: AddDeviceValues = { entry: "", url: "", token: "", advancedOpen: false };

/**
 * Add device input that outlives the dialog. The page calls this once, outside the dialog, so
 * closing it, or an SSH setup that fails after it closed, never loses what was typed.
 */
export function useAddDeviceDraft() {
  const [values, setValues] = useState(EMPTY);
  return {
    values,
    patch: (next: Partial<AddDeviceValues>) => setValues((current) => ({ ...current, ...next })),
    /** SSH setup ended without the computer: show the attempted address again, and why. */
    failSsh: (plan: SshAddPlan, rawError: string) =>
      setValues((current) => ({
        ...current,
        entry: sshEntryText(plan),
        plan,
        asking: undefined,
        linkFor: undefined,
        error: rawError ? sshAddProblem(rawError, plan.name || hostOf(plan.target)) : undefined,
      })),
    clear: () => setValues(EMPTY),
  };
}

export type AddDeviceDraft = ReturnType<typeof useAddDeviceDraft>;
