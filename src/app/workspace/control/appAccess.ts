import { getGroupLockView } from "../../../features/group-lock/model/groupLock";
import { isProjectLockedIn } from "../../../features/group-lock/model/lockState";
import { sessionWorkCwd, type Session } from "../../../features/sessions/model/session";
import {
  BACKGROUND_OWNER_KEY,
  CREW_MEMBER_KEY,
  CREW_TOOLS_KEY,
  DELEGATION_CHAT_ONLY_KEY,
  DELEGATION_PARENT_KEY,
} from "../../../shared/model/host-contracts/delegation";

const OWNER_KEYS = [
  BACKGROUND_OWNER_KEY,
  DELEGATION_PARENT_KEY,
  DELEGATION_CHAT_ONLY_KEY,
  CREW_MEMBER_KEY,
  CREW_TOOLS_KEY,
];

/** Whether a locked group has one of these folders. Read it directly before each effect. */
export function anyFolderLocked(...folders: (string | undefined)[]): boolean {
  const { lock } = getGroupLockView();
  return folders.some((folder) => !!folder && isProjectLockedIn(lock, folder));
}

/** Whether a locked group has the chat's project or the folder it works in. */
export const isChatLocked = (session: Session): boolean =>
  anyFolderLocked(session.cwd, sessionWorkCwd(session));

/**
 * Whether the chat itself says that other work runs it. This only gives an early, clear refusal.
 * The Host decides again when it takes the message, because only it knows its tasks, epics and crews.
 */
export function hasOtherOwner(session: Session): boolean {
  return (
    !!session.orchestrationLeadId ||
    !!session.inboxAsk ||
    !!session.managedBy ||
    OWNER_KEYS.some((key) => session.modelSettings?.[key] !== undefined)
  );
}
