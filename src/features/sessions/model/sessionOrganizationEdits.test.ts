import { expect, it } from "vitest";
import { applyLayoutEdits, mergeLayouts } from "../../../shared/model/sessionLayout";
import {
  SessionLayoutApplySchema,
  type SessionLayout,
} from "../../../shared/model/host-contracts/session-layout";
import { layoutEdits, sharedLayout } from "./sessionOrganizationEdits";

const base: SessionLayout = {
  folders: [
    { id: "one", name: "One", sessionIds: ["a", "b", "c"] },
    { id: "two", name: "Two", sessionIds: ["d"], parentId: "one" },
  ],
  order: { pinned: ["e", "f", "g"] },
};

it("preserves equal names in an incoming list and matches each base sibling only once", () => {
  const item = (id: string, name: string, parentId?: string) => ({
    id,
    name,
    parentId,
    sessionIds: [id],
  });
  const own = {
    folders: [
      item("a", "Alpha"),
      item("b", "Beta"),
      item("1", "Done", "a"),
      item("2", "Done", "b"),
    ],
    order: {},
  };
  expect(mergeLayouts({ folders: [], order: {} }, own).layout).toEqual(own);
  const { layout, aliases } = mergeLayouts(own, {
    folders: [
      item("3", "done", "remote"),
      item("4", "Done", "remote"),
      item("remote", "beta"),
      item("5", "Done", "a"),
      { ...item("1", "Exact", "b"), sessionIds: ["6"] },
    ],
    order: {},
  });
  expect(aliases.get("3")).toBe("2");
  expect(aliases.get("4")).toBe("4");
  expect(aliases.get("5")).toBe("5");
  expect(layout.folders.find((folder) => folder.id === "4")?.parentId).toBe("b");
  expect(layout.folders.find((folder) => folder.id === "1")?.sessionIds).toEqual(["1", "6"]);
});

it("rebases a drag and manual order on a concurrent rename, color and new member", () => {
  const dragged = structuredClone(base);
  dragged.folders[0].sessionIds = ["b", "a"];
  dragged.folders[1].sessionIds = ["c", "d"];
  dragged.order.pinned = ["g", "e", "f"];
  const other = applyLayoutEdits(base, [
    { kind: "set", id: "one", fields: { name: "New", customColor: "#123456" } },
    { kind: "assign", folderId: "two", sessionIds: ["new"] },
    { kind: "move", list: "pinned", ids: ["another"] },
  ]);
  expect(applyLayoutEdits(other, layoutEdits(base, dragged))).toEqual({
    folders: [
      { id: "one", name: "New", customColor: "#123456", sessionIds: ["b", "a"] },
      { id: "two", name: "Two", sessionIds: ["c", "d", "new"], parentId: "one" },
    ],
    order: { pinned: ["g", "e", "f", "another"] },
  });
});

it("merges linked folders and remaps children without stealing a session or replacing the base", () => {
  const { layout, aliases } = mergeLayouts(base, {
    folders: [
      { id: "remote", name: " ONE ", sessionIds: ["d", "remote"] },
      { id: "child", name: "Empty", parentId: "remote", sessionIds: [], keepEmpty: true },
    ],
    order: { pinned: ["f", "other"] },
  });
  expect(aliases.get("remote")).toBe("one");
  expect(layout.folders[0].sessionIds).toEqual(["a", "b", "c", "remote"]);
  expect(layout.folders[2].parentId).toBe("one");
  expect(layout.order.pinned).toEqual(["e", "f", "g", "other"]);
});

it("keeps collapse local, transmits icon and header changes, and refuses a cycle", () => {
  const folders = base.folders.map((item) => ({ ...item, collapsed: true }));
  const first = sharedLayout(folders, base.order);
  expect(layoutEdits(base, first)).toEqual([]);
  const fields = { icon: "orbit", background: { color: "#123456", opacity: 40 } };
  const changed = sharedLayout([{ ...folders[0], ...fields }, folders[1]], base.order);
  const edits = layoutEdits(base, changed);
  expect(edits).toEqual([{ kind: "set", id: "one", fields }]);
  expect(
    SessionLayoutApplySchema.safeParse({
      projectId: "p",
      operationId: "op",
      gesture: { kind: "edit", edits },
    }).success,
  ).toBe(true);
  expect(() =>
    applyLayoutEdits(base, [{ kind: "set", id: "one", fields: { parentId: "two" } }]),
  ).toThrow();
});

it("does not dissolve a folder that gained a member while the last visible member was dragged out", () => {
  const next = { folders: [base.folders[0]], order: base.order };
  const current = applyLayoutEdits(base, [
    { kind: "assign", folderId: "two", sessionIds: ["late"] },
  ]);
  expect(() => applyLayoutEdits(current, layoutEdits(base, next))).toThrow("gained conversations");
  expect(current.folders[1].sessionIds).toEqual(["d", "late"]);
});
