import { ModalActions, ModalFooter } from "../../../shared/ui/Modal";
import type { ReactNode } from "react";

/** The one footer rule: the way back on the left, optional Skip plus the primary action on the right. */
export function OnboardingFooter({ start, children }: { start: ReactNode; children: ReactNode }) {
  return (
    <ModalFooter>
      <ModalActions start={start}>{children}</ModalActions>
    </ModalFooter>
  );
}
