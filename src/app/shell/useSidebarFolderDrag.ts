import { useEffect, useRef, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { t, useT } from "../../shared/i18n";
import {
  announceDrag,
  clearDropIndicator,
  setDropFeedback,
  setDropIndicator,
  setGrabbing,
  suppressTextSelection,
} from "../../shared/lib/drag";
import {
  canMoveFolder,
  type FolderMoveTarget,
  type SessionFolder,
} from "../../features/sessions/model/sessionFolders";
import { folderMoveTargetAt } from "./sessionListWindow";

export function useSidebarFolderDrag(
  sessionFoldersRef: RefObject<SessionFolder[]>,
  sessionsScrollRef: RefObject<HTMLDivElement | null>,
  onFolderMove: (folderId: string, target: FolderMoveTarget) => void,
) {
  const translate = useT();
  const cancelFolderDrag = useRef<(() => void) | null>(null);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Release pointer capture and drop indicators when the Sidebar unmounts.
  useEffect(() => () => cancelFolderDrag.current?.(), []);
  const skipFolderClickUntil = useRef(0);

  // A folder header drags the folder with everything inside it: onto a
  // folder (header middle or body) nests it, a header's top edge places it
  // before that folder, the pinned header pins it, anywhere else lifts it to
  // the top level. Moves into itself or past the depth limit are refused.
  const onStartFolderDrag = (folderId: string, event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    cancelFolderDrag.current?.();
    const handle = event.currentTarget;
    const source = handle.closest<HTMLElement>("[data-session-folder]");
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startY = event.clientY;
    let active = false;
    let target: FolderMoveTarget | null = null;
    let reported: { target: FolderMoveTarget | null; allowed: boolean } | undefined;
    handle.setPointerCapture(pointerId);
    const restoreSelection = suppressTextSelection();
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      if (!active) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 5) return;
        active = true;
        setGrabbing(true);
        source?.setAttribute("data-folder-dragging", "true");
        source?.setAttribute("data-dragging", "true");
        announceDrag(
          translate("Picked up folder {p0}. Escape cancels.", {
            p0:
              sessionFoldersRef.current.find((item) => item.id === folderId)?.name ??
              translate("Folder"),
          }),
        );
      }
      target = folderMoveTargetAt(ev.clientX, ev.clientY, sessionsScrollRef.current);
      const allowed = !!target && canMoveFolder(sessionFoldersRef.current, folderId, target);
      const before = reported?.target;
      const sameTarget =
        before === target ||
        (!!before &&
          !!target &&
          before.kind === target.kind &&
          (!("id" in before) || ("id" in target && before.id === target.id)) &&
          (!("place" in before) || ("place" in target && before.place === target.place)));
      const folderName = sessionFoldersRef.current.find((item) => item.id === folderId)?.name;
      if (!reported || reported.allowed !== allowed || !sameTarget) {
        reported = { target, allowed };
        markFolderMoveTarget(sessionsScrollRef.current, target, allowed);
        // One sentence per change of target, never per pointer move.
        announceDrag(
          !target || !allowed
            ? translate("Cannot drop here")
            : translate("{p0}: {p1}", {
                p0: folderName ?? translate("Folder"),
                p1: folderMoveLabel(target),
              }),
        );
      }
      if (!target || !allowed)
        setDropFeedback("blocked", ev, translate("Cannot drop here"), folderName);
      else setDropFeedback("move", ev, folderMoveLabel(target), folderName);
    };
    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId === pointerId) finish(true);
    };
    const onCancel = () => finish(false);
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      finish(false);
    };
    function finish(commit: boolean) {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onCancel);
      restoreSelection();
      // Also clears the cursor badge and the target mark, committed or not.
      setGrabbing(false);
      source?.removeAttribute("data-folder-dragging");
      source?.removeAttribute("data-dragging");
      cancelFolderDrag.current = null;
      try {
        handle.releasePointerCapture(pointerId);
      } catch {
        /* already released */
      }
      if (!active) return;
      skipFolderClickUntil.current = performance.now() + 400;
      if (commit && target) onFolderMove(folderId, target);
      else announceDrag(translate("Move cancelled"));
    }
    cancelFolderDrag.current = () => finish(false);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", onCancel);
  };

  const onSuppressFolderClick = () => performance.now() < skipFolderClickUntil.current;
  return { onStartFolderDrag, onSuppressFolderClick };
}

function folderMoveLabel(target: FolderMoveTarget): string {
  switch (target.kind) {
    case "into":
      return t("Release to add to the folder");
    case "beside":
      return t("Release to move here");
    case "pinned":
      return t("Release to pin");
    case "root":
      return t("Release to move to the top level");
  }
}

/**
 * Marks where a dragged folder would land with the shared indicator: a line before or after a
 * folder, a frame on the folder (or pinned) header it would nest into, and a refused frame on the
 * header it cannot go into. The top level has no row to mark, so only the badge says it.
 */
function markFolderMoveTarget(
  root: HTMLElement | null,
  target: FolderMoveTarget | null,
  allowed: boolean,
) {
  const folder =
    root && target && "id" in target
      ? ([...root.querySelectorAll<HTMLElement>("[data-session-folder]")].find(
          (el) => el.dataset.sessionFolder === target.id,
        ) ?? null)
      : null;
  const header = (scope: HTMLElement | null | undefined) =>
    scope?.querySelector<HTMLElement>("[data-folder-row]") ?? null;
  if (!root || !target) clearDropIndicator();
  else if (!allowed) setDropIndicator(header(folder), "blocked");
  else if (target.kind === "beside") setDropIndicator(folder, target.place);
  else if (target.kind === "into") setDropIndicator(header(folder), "inside");
  else if (target.kind === "pinned")
    setDropIndicator(header(root.querySelector<HTMLElement>("[data-pinned-sessions]")), "inside");
  else clearDropIndicator();
}
