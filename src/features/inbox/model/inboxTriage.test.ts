import { it, expect } from "vitest";
import type { InboxItem } from "./githubTasks";
import { inboxTriage } from "./inboxTriage";
const item = (number: number, overrides: Partial<InboxItem> = {}): InboxItem => ({
  kind: "pr",
  provider: "github",
  repo: "acme/web",
  number,
  title: `Item ${number}`,
  url: `https://github.com/acme/web/pull/${number}`,
  state: "open",
  updatedAt: `2026-10-0${number}T08:00:00Z`,
  labels: [],
  assignees: [],
  draft: false,
  projectPath: "/work/web",
  ...overrides,
});

it("keeps independent shortcut counts and order when only unread is displayed", () => {
  const items = [
    item(1, { state: "closed", assignees: [{ login: "alex" }] }),
    item(2, { state: "OPEN" }),
    item(3),
  ];
  const groups = inboxTriage(items, (item) => item.number === 2);
  expect(groups).toEqual({
    all: items,
    open: items.slice(1),
    assigned: [items[0]],
    unread: [items[1]],
  });
});
