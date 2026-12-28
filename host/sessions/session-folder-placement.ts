import { createHash } from "node:crypto";
import type { RuntimeLogSubjectPrincipal } from "../execution/runtime-log-tools";
import type { HostStore } from "../store";
import { commitLayout } from "../session-folders/storage";

export type FolderPlacement =
  | { placed: true; folderId: string; folder: string }
  | { placed: false; folder: string; reason: string };

export type FolderPlacementInput = {
  sessionId: string;
  folder: string;
  requestId: string;
  principal: RuntimeLogSubjectPrincipal & { kind: "session" };
  target?: { projectId: string; cwd: string };
  authorized: () => Promise<boolean>;
};

/** Only the just-created conversation. A retried start never reverses a later owner move. */
export async function placeSessionInFolder(
  store: HostStore,
  input: FolderPlacementInput,
): Promise<FolderPlacement> {
  const { principal, sessionId, requestId } = input;
  const name = input.folder.trim();
  const key = createHash("sha256")
    .update(JSON.stringify([principal.sessionId, requestId, sessionId]))
    .digest("hex");
  const authorize = async () => {
    if (!(await input.authorized())) throw new Error("Session authority revoked.");
  };
  try {
    await authorize();
    const layout = await commitLayout(
      store,
      input.target?.projectId ?? principal.projectId,
      "start:" + key,
      { kind: "place", name, sessionId, folderId: "folder-" + key },
      false,
      authorize,
    );
    await authorize();
    const folder = layout.folders.find((entry) => entry.sessionIds.includes(sessionId));
    if (folder?.name.toLowerCase() === name.toLowerCase())
      return { placed: true, folderId: folder.id, folder: folder.name };
    return {
      placed: false,
      folder: name,
      reason: folder
        ? `The conversation is already in the folder "${folder.name}".`
        : "The conversation was moved again while it was being placed.",
    };
  } catch {
    return { placed: false, folder: name, reason: "The conversation could not be filed." };
  }
}
