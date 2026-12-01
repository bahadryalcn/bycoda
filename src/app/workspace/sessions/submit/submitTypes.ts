import type { MutableRefObject } from "react";
import type { EditedResendCoordinator } from "../../../../features/sessions/model/editLastTurn";
import type { Attachment } from "../../../../features/sessions/model/session";
import type { useWorkspaceNavigation } from "../../../hooks/useWorkspaceNavigation";
import type { SubmitOptions } from "../../helpers/types";

/** Ref objects and ref-like coordinators owned by `Workspace`. */
export interface SubmitRefs {
  windowTransferPendingRef: MutableRefObject<boolean>;
  movingSessionIds: MutableRefObject<Set<string>>;
  editedResends: EditedResendCoordinator;
  retiringTurns: MutableRefObject<Map<string, number>>;
}

/** Everything `useSubmitSession` needs from `Workspace`. */
export interface SubmitDeps {
  refs: SubmitRefs;
  workspaceNavigation: ReturnType<typeof useWorkspaceNavigation>;
}

/** For a sender outside the pane, which shows the reason itself when its message is refused. */
export type SubmitOptionsWithReason = SubmitOptions & { onRefused?: (reason: string) => void };

export interface SubmitInput {
  sessionId: string;
  text: string;
  attachments: Attachment[];
  options: SubmitOptionsWithReason | undefined;
}
