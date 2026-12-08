import { useEffect, useRef, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { t, useT } from "../../shared/i18n";
import {
  announceDrag,
  clearDropIndicator,
  createDragChip,
  setDropIndicator,
  setGrabbing,
  suppressTextSelection,
  type DragPreview,
} from "../../shared/lib/drag";
import {
  canMoveFolder,
  type FolderMoveTarget,
  type SessionFolder,
} from "../../features/sessions/model/sessionFolders";
import { folderMoveTargetAt } from "./sessionListWindow";

const SPRING_OPEN_DELAY_MS = 450;

export function useSidebarFolderDrag(
  sessionFoldersRef: RefObject<SessionFolder[]>,
  sessionsScrollRef: RefObject<HTMLDivElement | null>,
  onFolderMove: (folderId: string, target: FolderMoveTarget) => void,
  onSpringOpenFolder?: (folderId: string) => void,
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
    let preview: DragPreview | null = null;
    let spring: { id: string; timer: number; el: HTMLElement | null } | null = null;
    handle.setPointerCapture(pointerId);
    const restoreSelection = suppressTextSelection();

    const clearSpring = () => {
      if (!spring) return;
      window.clearTimeout(spring.timer);
      spring.el?.removeAttribute("data-folder-spring-open");
      spring = null;
    };

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const folderName =
        sessionFoldersRef.current.find((item) => item.id === folderId)?.name ?? translate("Folder");
      if (!active) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 5) return;
        active = true;
        preview = createDragChip(
          { title: folderName, kind: "folder" },
          { clientX: ev.clientX, clientY: ev.clientY },
        );
        setGrabbing(true);
        source?.setAttribute("data-folder-dragging", "true");
        source?.setAttribute("data-dragging", "true");
        announceDrag(
          translate("Picked up folder {p0}. Escape cancels.", {
            p0: folderName,
          }),
        );
      }
      target = folderMoveTargetAt(ev.clientX, ev.clientY, sessionsScrollRef.current);
      const allowed = !!target && canMoveFolder(sessionFoldersRef.current, folderId, target);
      if (allowed && target?.kind === "into" && onSpringOpenFolder) {
        const intoId = target.id;
        const dest = sessionFoldersRef.current.find((item) => item.id === intoId);
        if (dest?.collapsed) {
          if (spring?.id !== dest.id) {
            clearSpring();
            const destId = dest.id;
            const folderEl = [
              ...(sessionsScrollRef.current?.querySelectorAll<HTMLElement>(
                "[data-session-folder]",
              ) ?? []),
            ].find((el) => el.dataset.sessionFolder === destId);
            const rowEl = folderEl?.querySelector<HTMLElement>("[data-folder-row]") ?? null;
            rowEl?.setAttribute("data-folder-spring-open", "");
            const timer = window.setTimeout(() => {
              if (spring?.id !== destId) return;
              clearSpring();
              onSpringOpenFolder(destId);
            }, SPRING_OPEN_DELAY_MS);
            spring = { id: destId, timer, el: rowEl };
          }
        } else {
          clearSpring();
        }
      } else {
        clearSpring();
      }
      const before = reported?.target;
      const sameTarget =
        before === target ||
        (!!before &&
          !!target &&
          before.kind === target.kind &&
          (!("id" in before) || ("id" in target && before.id === target.id)) &&
          (!("place" in before) || ("place" in target && before.place === target.place)));
      if (!reported || reported.allowed !== allowed || !sameTarget) {
        reported = { target, allowed };
        markFolderMoveTarget(sessionsScrollRef.current, target, allowed);
        // One sentence per change of target, never per pointer move.
        announceDrag(
          !target || !allowed
            ? translate("Cannot drop here")
            : translate("{p0}: {p1}", {
                p0: folderName,
                p1: folderMoveLabel(target),
              }),
        );
      }
      if (!target || !allowed)
        preview?.move(ev, { action: "blocked", label: translate("Cannot drop here") });
      else preview?.move(ev, { action: "move", label: folderMoveLabel(target) });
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
      clearSpring();
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onCancel);
      restoreSelection();
      preview?.dispose();
      preview = null;
      // Also clears any indicator, committed or not.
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
 * header it cannot go into. The top level has no row to mark, so only the chip label says it.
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
