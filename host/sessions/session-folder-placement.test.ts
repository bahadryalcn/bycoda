import { afterEach, expect, it, vi } from "vitest";
import { dirname } from "node:path";
import type { HostSession } from "../../src/features/connections/model/protocol";
import { HostStore } from "../store";
import { commitLayout, readLayout } from "../session-folders/storage";
import { withSessionLayouts } from "../session-folders/directory";
import {
  ProjectDirectorySchema,
  type LayoutRequest,
} from "../../src/shared/model/host-contracts/projects";
import { placeSessionInFolder, type FolderPlacementInput } from "./session-folder-placement";

let store: HostStore;
afterEach(async () => store.close());

async function setup() {
  store = new HostStore(":memory:");
  const project = await store.addProject(process.cwd(), "Test");
  for (const id of ["a", "b", "c"]) {
    await store.save(
      {
        projectId: project.id,
        revision: 1,
        status: "idle",
        updatedAt: 100,
        session: { id, title: id, cwd: project.cwd, harness: "codex", model: "", blocks: [] },
      } as unknown as HostSession,
      { type: "test" },
    );
  }
  const start = (id: string, folder = "Audit"): FolderPlacementInput => ({
    sessionId: id,
    requestId: id,
    folder,
    authorized: async () => true,
    principal: { kind: "session", projectId: project.id, sessionId: "starter", provider: "claude" },
  });
  return { start, id: project.id };
}

const allow = async () => {};

it("accepts imported and newly assigned members saved under a sibling project id", async () => {
  const { id } = await setup();
  const canonical = await store.addProject(dirname(process.cwd()), "Canonical");
  vi.spyOn(store, "projectFolderIds").mockResolvedValue([canonical.id, id]);
  const imported = await commitLayout(
    store,
    canonical.id,
    "handover",
    {
      kind: "import",
      linked: true,
      layout: {
        folders: [{ id: "work", name: "Work", sessionIds: ["a"] }],
        order: { pinned: ["b"] },
      },
    },
    false,
    allow,
  );
  expect(imported.order.pinned).toEqual(["b"]);
  const moved = await commitLayout(
    store,
    canonical.id,
    "move",
    {
      kind: "edit",
      edits: [{ kind: "assign", folderId: "work", sessionIds: ["c"] }],
    },
    false,
    allow,
  );
  expect(moved.folders[0].sessionIds).toEqual(["a", "c"]);
});

it("serializes simultaneous headless starts, respects revocation and never undoes a later move", async () => {
  const { start, id } = await setup();
  const results = await Promise.all(
    ["a", "b"].map((key) => placeSessionInFolder(store, start(key))),
  );
  expect(results[0]).toMatchObject({ placed: true });
  expect(results[1]).toEqual(results[0]);
  expect((await readLayout(store, id)).folders).toHaveLength(1);
  await commitLayout(
    store,
    id,
    "detach",
    { kind: "edit", edits: [{ kind: "assign", folderId: null, sessionIds: ["a"] }] },
    true,
    allow,
  );
  await placeSessionInFolder(store, start("a"));
  const refused = await placeSessionInFolder(store, {
    ...start("c"),
    authorized: async () => false,
  });
  expect(refused.placed).toBe(false);
  expect((await readLayout(store, id)).folders[0].sessionIds).toEqual(["b"]);
});

it("uses exact names first, then pinned sidebar order, and refuses a missing conversation", async () => {
  const { start, id } = await setup();
  await commitLayout(
    store,
    id,
    "seed",
    {
      kind: "edit",
      edits: [
        { kind: "create", folder: { id: "one", name: "Release", sessionIds: [] } },
        { kind: "create", folder: { id: "two", name: "RELEASE", pinned: true, sessionIds: [] } },
      ],
    },
    false,
    allow,
  );
  expect(await placeSessionInFolder(store, start("a", " Release "))).toMatchObject({
    folderId: "one",
  });
  expect(await placeSessionInFolder(store, start("b", "release"))).toMatchObject({
    folderId: "two",
  });
  expect(await placeSessionInFolder(store, start("missing"))).toMatchObject({ placed: false });
});

it("gives a late local handover priority, filters foreign members, and replays a lost receipt once", async () => {
  const { id } = await setup();
  const remote: LayoutRequest["gesture"] = {
    kind: "import",
    linked: true,
    layout: {
      folders: [
        { id: "r", name: "work", sessionIds: ["a", "b", "foreign"] },
        { id: "other", name: "Other", sessionIds: ["c"] },
      ],
      order: { pinned: ["b", "foreign"] },
    },
  };
  const send = () => commitLayout(store, id, "remote", remote, false, allow);
  await send();
  await commitLayout(
    store,
    id,
    "local",
    {
      kind: "import",
      linked: false,
      layout: {
        folders: [{ id: "l", name: "Work", icon: "star", sessionIds: ["a"] }],
        order: { pinned: ["a"] },
      },
    },
    true,
    allow,
  );
  await commitLayout(
    store,
    id,
    "rename",
    { kind: "edit", edits: [{ kind: "set", id: "l", fields: { name: "Renamed" } }] },
    true,
    allow,
  );
  expect(await send()).toMatchObject({
    revision: 3,
    order: { pinned: ["a", "b"] },
    folders: [{ id: "l", name: "Renamed", icon: "star", sessionIds: ["a", "b"] }, { id: "other" }],
  });
  await expect(
    commitLayout(
      store,
      id,
      "rename",
      { kind: "edit", edits: [{ kind: "delete", id: "l" }] },
      true,
      allow,
    ),
  ).rejects.toThrow("reused");
});

it("overlays only visible projects in the released directory shape", async () => {
  const { id } = await setup();
  await commitLayout(
    store,
    id,
    "folder",
    {
      kind: "edit",
      edits: [
        {
          kind: "create",
          folder: {
            id: "a",
            name: "Audit",
            icon: "orbit",
            customColor: "#123456",
            background: { color: "#abcdef", opacity: 35 },
            sessionIds: ["a"],
          },
        },
      ],
    },
    true,
    allow,
  );
  const directory = {
    version: 1 as const,
    privacyReady: true,
    groups: [],
    projects: [{ id, name: "Project", cwd: "/project", registered: true }],
  };
  const result = ProjectDirectorySchema.parse(await withSessionLayouts(store, directory));
  expect(result.projects[0].sessionLayout?.folders).toEqual([
    { id: "a", name: "Audit", sessionIds: ["a"], color: "#123456", collapsed: false },
  ]);
  expect((await withSessionLayouts(store, { ...directory, projects: [] })).projects).toEqual([]);
});
