import { getGroupLockView } from "../../../features/group-lock/model/groupLock";
import { isProjectLockedIn } from "../../../features/group-lock/model/lockState";
import {
  DesktopWorkItemReadSchema,
  WORK_ITEM_WINDOW_MS,
  type WorkItemDetails,
} from "../../../features/inbox/model/workItemRefs";

/** Answers the Host's read of the work items the owner named in a message. */
export async function readWorkItemsForHost(input: unknown): Promise<(WorkItemDetails | null)[]> {
  const { cwd, items } = DesktopWorkItemReadSchema.parse(input);
  const requireOpen = () => {
    if (cwd && isProjectLockedIn(getGroupLockView().lock, cwd))
      throw new Error("The project is locked.");
  };
  requireOpen();
  const { readMentionedWorkItems } =
    await import("../../../features/inbox/public/workItemMentions");
  const found = await readMentionedWorkItems(items, cwd, AbortSignal.timeout(WORK_ITEM_WINDOW_MS));
  requireOpen();
  return found;
}
