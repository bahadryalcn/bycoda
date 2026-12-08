import { useEffect, type RefObject } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { isLocalDirectory } from "../../platform/tauri/fs";
import { looksLikeProject, normalizeProjectPath } from "../../features/projects/model/recents";
import { OPEN_PROJECT_PATH_EVENT } from "../../features/projects/model/contributeFlow";
import { useExternalDropFeedback } from "../../shared/hooks/useExternalDropFeedback";
import { t } from "../../shared/i18n";
import { dragPointToClient } from "../../shared/lib/dragPoint";
import { nativeDropPointer, pointerInside } from "../../shared/lib/externalDrop";
import { pathKey } from "../../shared/lib/paths";
import { toast } from "../../shared/ui/ToastRegion";

const LOCAL_ABSOLUTE_PATH = /^(?:[A-Za-z]:[\\/]|\/|\\\\)/;
const IGNORED_RAIL_DROP_TOAST = "project-rail-folder-drop-ignored";

/**
 * Filters native dropped paths down to unique local folders that are valid project roots
 * (never plain files, drive roots or the user's home folder).
 */
export async function resolveDroppedProjectFolders(
  rawPaths: readonly string[],
  isDirectory: (path: string) => Promise<boolean> = isLocalDirectory,
): Promise<{ folders: string[]; hadIgnored: boolean }> {
  const seen = new Set<string>();
  const folders: string[] = [];
  let hadIgnored = false;
  for (const path of rawPaths) {
    const key = pathKey(path);
    if (seen.has(key)) continue;
    seen.add(key);
    if (!LOCAL_ABSOLUTE_PATH.test(path)) {
      hadIgnored = true;
      continue;
    }
    let directory = false;
    try {
      directory = await isDirectory(path);
    } catch {
      hadIgnored = true;
      continue;
    }
    const normalized = normalizeProjectPath(path);
    if (!directory || !looksLikeProject(normalized)) {
      hadIgnored = true;
      continue;
    }
    folders.push(normalized);
  }
  return { folders, hadIgnored };
}

/**
 * Accepts operating-system folder drops onto the project rail and opens each valid folder as a
 * project through `OPEN_PROJECT_PATH_EVENT`. Plain files or drive roots show a brief notice.
 */
export function useProjectRailFolderDrop({
  railRef,
  enabled,
}: {
  railRef: RefObject<HTMLElement | null>;
  enabled: boolean;
}) {
  const { show, hide } = useExternalDropFeedback();

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- subscribes to the native Tauri webview drag-drop stream while the project rail is mounted and visible.
  useEffect(() => {
    if (!enabled || !isTauri()) return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;

    const pointInsideRail = (x: number, y: number): HTMLElement | null => {
      const root = railRef.current;
      if (!root) return null;
      const point = dragPointToClient(x, y);
      const element = document.elementFromPoint(point.x, point.y);
      return element && root.contains(element) ? root : null;
    };

    void getCurrentWebview()
      .onDragDropEvent(({ payload }) => {
        if (cancelled) return;
        if (payload.type === "leave") {
          hide();
          return;
        }
        const target = pointInsideRail(payload.position.x, payload.position.y);
        if (payload.type === "enter" || payload.type === "over") {
          if (!target) {
            hide();
            return;
          }
          show(
            target,
            { kind: "accept", label: t("Drop folder to open project") },
            nativeDropPointer(payload.position, pointerInside(target)),
          );
          return;
        }
        if (payload.type !== "drop") return;
        hide();
        if (!target) return;
        void resolveDroppedProjectFolders(payload.paths)
          .then(({ folders, hadIgnored }) => {
            if (cancelled) return;
            if (folders.length > 0) {
              window.dispatchEvent(
                new CustomEvent(OPEN_PROJECT_PATH_EVENT, { detail: { paths: folders } }),
              );
              return;
            }
            if (hadIgnored) {
              toast.show({
                id: IGNORED_RAIL_DROP_TOAST,
                tone: "warning",
                message: t("Drop a folder to open it as a project."),
              });
            }
          })
          .catch((error: unknown) => {
            console.error("Failed to open dropped project folder:", error);
          });
      })
      .then((stop) => {
        if (cancelled) stop();
        else unlisten = stop;
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
      unlisten?.();
      hide();
    };
  }, [enabled, hide, railRef, show]);
}
