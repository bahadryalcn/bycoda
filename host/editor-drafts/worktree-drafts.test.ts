import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { unsavedDraftsInWorktree } from "./worktree-drafts";

let root: string;
let worktree: string;
let link: string;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "bycoda-worktree-drafts-")));
  worktree = join(root, "real", "tree");
  link = join(root, "link");
  await mkdir(join(worktree, "src"), { recursive: true });
  await mkdir(join(root, "real", "tree-other"));
  await symlink(join(root, "real"), link, "junction");
});
afterEach(() => rm(root, { recursive: true, force: true }));

const inventory = (...paths: string[]) => ({
  inventory: async () => ({
    drafts: paths.map((path, index) => ({
      documentId: `draft-${index}`,
      path,
      revision: 1,
      payloadDigest: "digest",
      serializedTextDigest: "text",
      baselineDigest: "base",
      bytes: 1,
      updatedAt: 1,
    })),
  }),
});
const found = async (path: string, ...paths: string[]) =>
  (await unsavedDraftsInWorktree(inventory(...paths), path)).map((draft) => draft.path);

// Git reports a worktree by its real path, while the editor keeps the spelling the project was
// opened with. A missed draft would let the removal delete the folder under unsaved text.
it("finds unsaved text saved under a linked spelling of the worktree", async () => {
  const draft = join(link, "tree", "src", "file.ts");
  expect(await found(worktree, draft)).toEqual([draft]);
});

it("finds an unsaved file whose folder does not exist yet", async () => {
  const draft = join(link, "tree", "new", "folder", "file.ts");
  expect(await found(worktree, draft)).toEqual([draft]);
});

it("leaves drafts outside the worktree alone, through a link too", async () => {
  expect(
    await found(
      worktree,
      join(link, "tree-other", "file.ts"),
      join(root, "real", "tree-other", "file.ts"),
      join(root, "file.ts"),
    ),
  ).toEqual([]);
});
