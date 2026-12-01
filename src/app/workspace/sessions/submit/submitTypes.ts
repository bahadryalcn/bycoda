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

export interface SubmitInput {
  sessionId: string;
  text: string;
  attachments: Attachment[];
  options: SubmitOptions | undefined;
}
