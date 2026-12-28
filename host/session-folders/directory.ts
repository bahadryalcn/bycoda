import type { HostStore } from "../store";
import type { HostProjectDirectory } from "../../src/shared/model/host-contracts/projects";
import { TAB_GROUP_COLORS } from "../../src/features/workspace/model/tabGroupColors";
import { decode } from "./storage";

/** Overlay only visible, already registered rows. Keep the released strict directory DTO. */
export async function withSessionLayouts(store: HostStore, directory: HostProjectDirectory) {
  if (!directory.privacyReady || !directory.projects.length) return directory;
  const keys = directory.projects.map((project) => "sessionLayout:" + project.id);
  const rows = await store.db
    .prepare("SELECT key,value FROM host_settings WHERE key IN (SELECT value FROM json_each(?))")
    .all(JSON.stringify(keys));
  if (!rows.length) return directory;
  const byKey = new Map(rows.map((row) => [String(row.key), String(row.value)]));
  return {
    ...directory,
    projects: directory.projects.map((project, index) => {
      const raw = byKey.get(keys[index]);
      if (!raw) return project;
      const { layout } = decode(raw);
      return {
        ...project,
        sessionLayout: {
          order: layout.order,
          folders: layout.folders.map(
            ({ id, name, sessionIds, pinned, ordered, parentId, colorIndex, customColor }) => {
              const color = customColor ?? (colorIndex ? TAB_GROUP_COLORS[colorIndex] : undefined);
              return {
                id,
                name,
                sessionIds,
                collapsed: false,
                ...(pinned ? { pinned } : {}),
                ...(ordered ? { ordered } : {}),
                ...(parentId ? { parentId } : {}),
                ...(color ? { color } : {}),
              };
            },
          ),
        },
      };
    }),
  };
}
