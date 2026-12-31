import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { Worktree } from "../model/worktrees";
import { WorktreeRow } from "./WorktreeRow";

const tree: Worktree = {
  path: "/fixture/project-feature",
  branch: "feature/settings",
  head: "abc1234567",
  isMain: false,
  locked: false,
  prunable: false,
  missing: false,
  dirty: false,
  unpushed: 0,
  sessionIds: ["s1", "s2"],
};

it("uses normal text for the branch and session line and keeps monospace for the path only", () => {
  const html = renderToStaticMarkup(
    createElement(WorktreeRow, {
      tree,
      selected: false,
      sessionCount: 2,
      identityHint: tree.path,
      onReveal: () => undefined,
      onDelete: () => undefined,
    }),
  );
  const captionMatch = html.match(
    /<span[^>]*>feature\/settings, 2 sessions in this worktree<\/span>/,
  );
  const pathMatch = html.match(/<span[^>]*>\/fixture\/project-feature<\/span>/);
  expect(captionMatch?.[0]).toBeTruthy();
  expect(captionMatch?.[0]).not.toContain('data-family="mono"');
  expect(pathMatch?.[0]).toContain('data-family="mono"');
});
