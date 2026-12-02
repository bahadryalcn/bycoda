import { useState } from "react";
import { getStatsChoice, useAccountState } from "../../account";
import { getDecidedDiagnosticsMode } from "../../diagnostics";
import { accountStepSeen, onboardingSteps, type OnboardingStepId } from "./onboarding";

/** The setup steps, fixed when the dialog opens apart from the account service becoming unavailable. */
export function useOnboardingSteps(): OnboardingStepId[] {
  const available = useAccountState().phase !== "unavailable";
  const [accountSeen] = useState(accountStepSeen);
  const [sharingDecided] = useState(
    () => getStatsChoice() !== null && getDecidedDiagnosticsMode() !== null,
  );
  return onboardingSteps(!accountSeen && available, !sharingDecided && available);
}
