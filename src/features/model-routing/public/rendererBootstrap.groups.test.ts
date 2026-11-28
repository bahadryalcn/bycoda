// @vitest-environment happy-dom
import { beforeEach, expect, it } from "vitest";
import { pathKey } from "../../../shared/lib/paths";
import {
  groupProviderKey,
  loadOwnProjectProviderSettings,
  loadProjectProviderSettings,
  setProjectDefaultModel,
  setProjectSessionDefaults,
} from "../../sessions/public/projectProviders";
// Registers the real project-group chain reader.
import "./rendererBootstrap";

const root = "C:/work/ws";
const api = "C:/work/ws/api";

beforeEach(() => {
  localStorage.clear();
  // Workspace group "ws" sits inside the ordinary group "outer"; "api" belongs to "ws".
  localStorage.setItem(
    "bycoda.projectGroups",
    JSON.stringify([
      { id: "outer", name: "Clients", collapsed: false },
      {
        id: "ws",
        name: "Shop",
        collapsed: false,
        workspaceFile: `${root}/shop.code-workspace`,
      },
    ]),
  );
  localStorage.setItem(
    "bycoda.projectGroupAssignments",
    JSON.stringify({ [pathKey(root)]: "outer", [pathKey(api)]: "ws" }),
  );
});

it("resolves stored group layers through the real project groups, nearest first", () => {
  setProjectDefaultModel(groupProviderKey("outer"), "codex", "codex:outer");
  setProjectSessionDefaults(groupProviderKey("outer"), "codex", { effort: "low" });
  setProjectSessionDefaults(groupProviderKey("ws"), "codex", { effort: "high" });

  // A member of the workspace group gets the workspace value over the outer group's.
  expect(loadProjectProviderSettings(api)).toMatchObject({
    models: { codex: "codex:outer" },
    defaults: { codex: { effort: "high" } },
  });
  expect(loadOwnProjectProviderSettings(api)).toEqual({});
  // The nested group itself resolves over its parent group.
  expect(loadProjectProviderSettings(groupProviderKey("ws"))).toMatchObject({
    models: { codex: "codex:outer" },
    defaults: { codex: { effort: "high" } },
  });
  // The workspace root folder is assigned to the outer group, so it inherits only that one.
  expect(loadProjectProviderSettings(root)).toMatchObject({
    defaults: { codex: { effort: "low" } },
  });
  // A project added to the workspace group later follows it at once.
  const added = "C:/work/ws/web";
  localStorage.setItem(
    "bycoda.projectGroupAssignments",
    JSON.stringify({ [pathKey(root)]: "outer", [pathKey(api)]: "ws", [pathKey(added)]: "ws" }),
  );
  expect(loadProjectProviderSettings(added).defaults?.codex?.effort).toBe("high");
});
