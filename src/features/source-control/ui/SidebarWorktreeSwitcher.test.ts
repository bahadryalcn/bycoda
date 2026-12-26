// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useProjectWorktrees } from "../hooks/useProjectWorktrees";
import { setWorktreeFocus, worktreeFocus, type WorktreeFocus } from "../model/worktreeFocus";
import { type Worktree } from "../model/worktrees";
import { createProjectWorktree as createWorktree } from "../model/remoteWorktrees";
import { SidebarWorktreeSwitcher } from "./SidebarWorktreeSwitcher";

const changeTotals = vi.hoisted(() => ({
  ready: false,
  total: 0,
  stats: { files: 0, additions: 0, deletions: 0 },
  byRoot: new Map<string, number>(),
}));
vi.mock("../hooks/useChangeTotals", () => ({ useChangeTotals: () => changeTotals }));
vi.mock("../hooks/useProjectWorktrees", () => ({
  useProjectWorktrees: vi.fn(),
}));
vi.mock("../model/remoteWorktrees", async (original) => ({
  ...(await original<typeof import("../model/remoteWorktrees")>()),
  createProjectWorktree: vi.fn(),
}));
const tree = (path: string, branch: string | null, isMain = false): Worktree => ({
  path,
  branch,
  isMain,
  head: "abcdef123456",
  locked: false,
  prunable: false,
  missing: false,
  dirty: false,
  unpushed: 0,
  sessionIds: [],
});
const refresh = vi.fn<() => Promise<boolean>>();
let root: Root;
let container: HTMLDivElement;
const select = vi.fn<(focus?: WorktreeFocus) => void>();
const render = async (pending = false, switchError?: string, showProjectIdentity = true) => {
  await act(async () =>
    root.render(
      createElement(SidebarWorktreeSwitcher, {
        cwd: "/picker",
        onSelect: select,
        pending,
        switchError,
        showProjectIdentity,
      }),
    ),
  );
};
const trigger = () => container.querySelector<HTMLButtonElement>('[aria-label="Switch worktree"]')!;
const option = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find((button) =>
    button.textContent?.includes(name),
  )!;
const copyName = () => {
  const label = trigger().querySelector("[data-workspace-copy-name]");
  return (label?.querySelector(":scope > :not([aria-hidden])") ?? label)?.textContent;
};
const search = () =>
  document.querySelector<HTMLInputElement>('input[placeholder="Search or create a worktree…"]')!;
const typeQuery = async (value: string) => {
  await act(async () => {
    const input = search();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const press = async (key: string, target: HTMLElement = search()) => {
  await act(async () =>
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })),
  );
};
const createButton = () =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
    button.textContent?.startsWith("Create worktree "),
  ) ?? null;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setWorktreeFocus("/picker", undefined);
  select.mockReset();
  refresh.mockReset().mockResolvedValue(true);
  vi.mocked(createWorktree).mockReset();
  vi.mocked(useProjectWorktrees).mockReturnValue({
    data: {
      worktrees: [
        tree("/picker", "main", true),
        tree("/picker-a", "feature-a"),
        tree("/picker-b", "feature-b"),
      ],
      defaultRoot: "/picker-worktrees",
    },
    refresh,
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("requests a switch without publishing the destination and permits a newer selection", async () => {
  await render();
  await act(async () => trigger().click());
  await act(async () => option("feature-a").click());
  expect(select).toHaveBeenLastCalledWith({
    path: "/picker-a",
    branch: "feature-a",
  });
  expect(worktreeFocus("/picker")).toBeUndefined();
  await render(true);
  expect(trigger().getAttribute("aria-busy")).toBe("true");
  expect(copyName()).toBe("3 worktrees");
  await act(async () => trigger().click());
  await act(async () => option("feature-b").click());
  expect(select).toHaveBeenLastCalledWith({
    path: "/picker-b",
    branch: "feature-b",
  });
  expect(worktreeFocus("/picker")).toBeUndefined();
});

it("shows a switch failure in the reopened picker", async () => {
  await render();
  await render(false, "Working copy no longer exists");
  expect(trigger().getAttribute("aria-expanded")).toBe("true");
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(
    "Couldn’t switch worktree",
  );
  expect(copyName()).toBe("3 worktrees");
});

it("names the project and the focused working copy in the trigger", async () => {
  setWorktreeFocus("/picker", { path: "/picker-a", branch: "feature-a" });
  await render();
  expect(trigger().firstElementChild?.textContent).toBe("picker");
  expect(copyName()).toBe("feature-a");
});

it("requests fallback from a deleted worktree once and does not retry while pending or failed", async () => {
  setWorktreeFocus("/picker", { path: "/deleted", branch: "gone" });
  await render();
  expect(select).toHaveBeenCalledExactlyOnceWith(undefined);
  await render(true);
  await render(false, "Could not switch working copy");
  expect(select).toHaveBeenCalledTimes(1);
  expect(worktreeFocus("/picker")?.path).toBe("/deleted");
});

it("filters branches and paths without case or surrounding whitespace", async () => {
  await render();
  await act(async () => trigger().click());
  await typeQuery("  FEATURE-A  ");
  expect(document.querySelectorAll('[role="option"]')).toHaveLength(1);
  expect(option("feature-a")).toBeDefined();
  expect(createButton()).toBeNull();

  await typeQuery("/PICKER-B");
  expect(document.querySelectorAll('[role="option"]')).toHaveLength(1);
  expect(option("feature-b")).toBeDefined();

  await typeQuery("main");
  expect(document.querySelectorAll('[role="option"]')).toHaveLength(1);
  await press("Enter");
  expect(select).toHaveBeenLastCalledWith({ path: "/picker", branch: "main" });
  expect(trigger().getAttribute("aria-expanded")).toBe("false");
});

it("supports keyboard navigation and clears search after dismissal", async () => {
  await render();
  await press("ArrowDown", trigger());
  await press("ArrowDown");
  await press("ArrowDown");
  await press("Enter");
  expect(select).toHaveBeenLastCalledWith({
    path: "/picker-b",
    branch: "feature-b",
  });

  await act(async () => trigger().click());
  await typeQuery("feature-a");
  await press("Escape");
  expect(trigger().getAttribute("aria-expanded")).toBe("false");
  await act(async () => trigger().click());
  expect(search().value).toBe("");
  expect(document.querySelectorAll('[role="option"]')).toHaveLength(3);
});

it.each(["click", "Enter"])(
  "creates and requests the searched worktree with %s after refreshing the list",
  async (action) => {
    const created = tree("/picker-worktrees/feature-new", "feature/new");
    vi.mocked(createWorktree).mockResolvedValue(created);
    refresh.mockImplementation(async () => {
      expect(select).not.toHaveBeenCalled();
      return true;
    });
    await render();
    await act(async () => trigger().click());
    await typeQuery("  feature/new  ");
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(0);
    expect(createButton()?.textContent).toContain("Create worktree feature/new");
    if (action === "click") {
      await act(async () => createButton()!.click());
    } else {
      await press("Enter");
    }
    expect(createWorktree).toHaveBeenCalledExactlyOnceWith("/picker", "feature/new", "HEAD", false);
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(select).toHaveBeenCalledExactlyOnceWith({
      path: created.path,
      branch: created.branch,
    });
    expect(worktreeFocus("/picker")).toBeUndefined();
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
  },
);

it("keeps the switcher available to create the first extra worktree", async () => {
  vi.mocked(useProjectWorktrees).mockReturnValue({
    data: {
      worktrees: [tree("/picker", "main", true)],
      defaultRoot: "/picker-worktrees",
    },
    refresh,
  });
  await render();
  await act(async () => trigger().click());
  await typeQuery("first-worktree");
  expect(createButton()).not.toBeNull();
  await typeQuery("   ");
  expect(createButton()).toBeNull();
  expect(document.querySelectorAll('[role="option"]')).toHaveLength(1);
});

it("creates from the focused working copy's current commit", async () => {
  setWorktreeFocus("/picker", { path: "/picker-a", branch: "feature-a" });
  vi.mocked(createWorktree).mockResolvedValue(tree("/picker-new", "new"));
  await render();
  await act(async () => trigger().click());
  await typeQuery("new");
  await press("Enter");
  expect(createWorktree).toHaveBeenCalledExactlyOnceWith("/picker-a", "new", "HEAD", false);
});

it("shows creation errors and allows correcting the name before retrying", async () => {
  vi.mocked(createWorktree).mockRejectedValueOnce(new Error("Enter a valid branch name"));
  await render();
  await act(async () => trigger().click());
  await typeQuery("invalid name");
  await press("Enter");
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(
    "Couldn’t create worktree",
  );
  expect(trigger().getAttribute("aria-expanded")).toBe("true");
  expect(search().value).toBe("invalid name");
  expect(search().disabled).toBe(false);
  expect(select).not.toHaveBeenCalled();

  vi.mocked(createWorktree).mockResolvedValue(tree("/picker-new", "valid-name"));
  await typeQuery("valid-name");
  expect(document.querySelector('[role="alert"]')).toBeNull();
  await press("Enter");
  expect(select).toHaveBeenCalledExactlyOnceWith({
    path: "/picker-new",
    branch: "valid-name",
  });
});

it.each([undefined, "Could not load working copies"])(
  "does not offer creation before worktrees have loaded (error: %s)",
  async (error) => {
    vi.mocked(useProjectWorktrees).mockReturnValue({ error, refresh });
    await render();
    await act(async () => trigger().click());
    await typeQuery("new-worktree");
    expect(createButton()).toBeNull();
    await press("Enter");
    expect(createWorktree).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
  },
);

it("prevents duplicate creation and keeps its progress visible", async () => {
  let resolve!: (tree: Worktree) => void;
  vi.mocked(createWorktree).mockReturnValue(
    new Promise<Worktree>((done) => {
      resolve = done;
    }),
  );
  await render();
  await act(async () => trigger().click());
  await typeQuery("new-worktree");
  await press("Enter");
  expect(search().disabled).toBe(true);
  expect(createButton()?.getAttribute("aria-disabled")).toBe("true");
  expect(trigger().getAttribute("aria-busy")).toBe("true");
  await press("Enter");
  await press("Escape");
  expect(createWorktree).toHaveBeenCalledTimes(1);
  expect(trigger().getAttribute("aria-expanded")).toBe("true");
  expect(select).not.toHaveBeenCalled();

  await act(async () => resolve(tree("/picker-new", "new-worktree")));
  expect(select).toHaveBeenCalledExactlyOnceWith({
    path: "/picker-new",
    branch: "new-worktree",
  });
  expect(trigger().getAttribute("aria-busy")).not.toBe("true");
});

it("does not navigate another project when an earlier creation finishes", async () => {
  let finish!: (created: Worktree) => void;
  vi.mocked(createWorktree).mockReturnValue(
    new Promise<Worktree>((resolve) => {
      finish = resolve;
    }),
  );
  await render();
  await act(async () => trigger().click());
  await typeQuery("new-worktree");
  await press("Enter");
  await act(async () =>
    root.render(
      createElement(SidebarWorktreeSwitcher, {
        cwd: "/another-project",
        onSelect: select,
      }),
    ),
  );
  await act(async () => finish(tree("/picker-new", "new-worktree")));
  expect(select).not.toHaveBeenCalled();
});

it("labels detached and folder-only working copies with the shared messages", async () => {
  vi.mocked(useProjectWorktrees).mockReturnValue({
    data: {
      worktrees: [tree("/picker", null, true), tree("/picker-d", null)],
      defaultRoot: "/picker-worktrees",
    },
    refresh,
  });
  setWorktreeFocus("/picker", { path: "/picker-d", branch: null });
  await render();
  expect(
    trigger().querySelector("[data-workspace-copy-name] > :not([aria-hidden])")?.textContent,
  ).toBe("Detached abcdef1");
  await act(async () => trigger().click());
  const options = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')];
  expect(options).toHaveLength(2);
  expect(options[0]!.textContent).toContain("Detached abcdef1");
  expect(options[0]!.textContent).not.toContain("Project folder");
  expect(options[1]!.textContent).toContain("Detached abcdef1");
});

it("hides missing and prunable worktrees and lists dirty ones before clean ones", async () => {
  vi.mocked(useProjectWorktrees).mockReturnValue({
    data: {
      worktrees: [
        tree("/picker", "main", true),
        tree("/picker-clean", "clean"),
        { ...tree("/picker-dirty", "dirty"), dirty: true },
        { ...tree("/picker-gone", "gone"), missing: true },
        { ...tree("/picker-pruned", "pruned"), prunable: true },
      ],
      defaultRoot: "/picker-worktrees",
    },
    refresh,
  });
  await render();
  await act(async () => trigger().click());
  const titles = [...document.querySelectorAll('[role="option"]')].map((node) => node.textContent);
  expect(titles).toHaveLength(3);
  // Worktrees with changes lead; the project folder follows, then the clean ones.
  expect(titles[0]).toContain("dirty");
  expect(titles[1]).toContain("main");
  expect(titles[2]).toContain("clean");
});

it("defaults to the primary worktree showing a compact count without repeating the branch", async () => {
  await render();
  expect(copyName()).toBe("3 worktrees");
  expect(trigger().querySelector("svg.lucide-git-branch")).toBeNull();
  await act(async () => trigger().click());
  expect(option("All repositories")).toBeUndefined();
  expect(option("main").getAttribute("aria-selected")).toBe("true");
});

it("treats the project folder as a real focus and keeps the compact worktree count", async () => {
  setWorktreeFocus("/picker", { path: "/picker", branch: "main" });
  await render();
  expect(trigger().textContent).toBe("picker3 worktrees");
  expect(select).not.toHaveBeenCalled();
});

const mixedTrees = () => [
  tree("/picker", "main", true),
  tree("/picker-worktrees/clean-one", "by/clean-one"),
  { ...tree("/picker-worktrees/dirty-one", "feat/dirty-one"), dirty: true },
  { ...tree("/picker-worktrees/ahead-one", "feat/ahead-one"), unpushed: 2 },
];

it("uses only the branch icon between the project and branch names", async () => {
  setWorktreeFocus("/picker", { path: "/picker-a", branch: "feature-a" });
  await render();
  const icons = [...trigger().querySelectorAll("svg")].map((svg) =>
    [...svg.classList].find((name) => name.startsWith("lucide-")),
  );
  expect(icons).toEqual(["lucide-git-branch", "lucide-chevron-down"]);
  // No path in the trigger text.
  expect(trigger().textContent).not.toContain("/picker-a");
});

it("omits the repeated primary branch when on main and shows a count for multiple worktrees", async () => {
  await render();
  expect(copyName()).toBe("3 worktrees");
  expect(trigger().querySelector("svg.lucide-git-branch")).toBeNull();
  expect(trigger().querySelector("svg.lucide-chevron-right")).toBeNull();

  vi.mocked(useProjectWorktrees).mockReturnValue({
    data: { worktrees: [tree("/picker", "main", true)], defaultRoot: "/w" },
    refresh,
  });
  await render();
  expect(copyName()).toBeUndefined();
  expect(trigger().textContent).toBe("picker");
});

it("shows only the branch identity when the header already names the project", async () => {
  setWorktreeFocus("/picker", { path: "/picker-a", branch: "feature-a" });
  await render(false, undefined, false);
  expect(trigger().firstElementChild?.classList.contains("lucide-folder-tree")).toBe(true);
  expect(copyName()).toBe("feature-a");
  expect(trigger().querySelector("svg.lucide-chevron-right")).toBeNull();
});

it("lists changes, project folder, other worktrees, and collapses clean agent worktrees by default", async () => {
  vi.mocked(useProjectWorktrees).mockReturnValue({
    data: { worktrees: mixedTrees(), defaultRoot: "/picker-worktrees" },
    refresh,
  });
  await render();
  await act(async () => trigger().click());
  const options = [...document.querySelectorAll('[role="option"]')].map((node) => node.textContent);
  expect(options[0]).toContain("feat/dirty-one");
  expect(options[1]).toContain("main");
  expect(options[2]).toContain("feat/ahead-one");
  expect(options[3]).toContain("Agent worktrees 1");
  // Expanding reveals the clean agent worktree under its group heading.
  await act(async () => option("Agent worktrees 1").click());
  expect(option("by/clean-one")).toBeDefined();
  const headings = [...document.querySelectorAll('[role="group"] > [role="presentation"]')].map(
    (node) => node.textContent,
  );
  expect(headings).toEqual(["Uncommitted changes", "Worktrees", "Agent worktrees 1"]);
});

it("shows each picker row once with no text marker; agent worktrees get the agent icon and no folder", async () => {
  vi.mocked(useProjectWorktrees).mockReturnValue({
    data: { worktrees: mixedTrees(), defaultRoot: "/picker-worktrees" },
    refresh,
  });
  await render();
  await act(async () => trigger().click());
  const dirty = option("feat/dirty-one");
  expect(dirty.querySelectorAll("svg.lucide-git-branch")).toHaveLength(1);
  expect(dirty.querySelector("svg.lucide-folder-tree")).toBeNull();
  expect(dirty.textContent).not.toContain("Worktree");
  expect(dirty.textContent).not.toContain("/picker-worktrees");
  // The change dot is named for assistive tech.
  expect(dirty.querySelector('[aria-label="Changes"]')).not.toBeNull();
  expect(option("feat/ahead-one").textContent).toContain("↑2");
  // No text markers: the project folder and the session checkout carry no label.
  expect(option("main").textContent).not.toContain("Project folder");
  expect(option("main").textContent).not.toContain("This session");
  // Expand collapsed agent worktrees: robot icon, no hash-like folder name.
  await act(async () => option("Agent worktrees 1").click());
  const agent = option("by/clean-one");
  expect(agent.querySelector('[aria-label="Changes"]')).toBeNull();
  expect(agent.querySelector("svg.lucide-bot")).not.toBeNull();
  expect(agent.querySelector("svg.lucide-git-branch")).toBeNull();
  expect(agent.textContent).not.toContain("clean-one" + "clean-one");
});

it("collapses clean agent worktrees behind one row and expands them on click", async () => {
  const agents = Array.from({ length: 8 }, (_, index) => ({
    ...tree("/picker-worktrees/a" + index, "by/a" + index),
    unpushed: index,
  }));
  vi.mocked(useProjectWorktrees).mockReturnValue({
    data: {
      worktrees: [tree("/picker", "main", true), ...agents],
      defaultRoot: "/picker-worktrees",
    },
    refresh,
  });
  await render();
  await act(async () => trigger().click());
  const names = () =>
    [...document.querySelectorAll('[role="option"]')].map((node) => node.textContent);
  expect(names().filter((name) => name?.includes("by/a"))).toHaveLength(0);
  const toggle = option("Agent worktrees 8");
  expect(toggle).toBeDefined();
  await act(async () => toggle.click());
  expect(select).not.toHaveBeenCalled();
  expect(names().filter((name) => name?.includes("by/a"))).toHaveLength(8);
  const headings = [...document.querySelectorAll('[role="group"] > [role="presentation"]')].map(
    (node) => node.textContent,
  );
  expect(headings).toEqual(["Agent worktrees 8"]);
});

it("shows per-worktree counts of uncommitted files, with no chip for an unknown state", async () => {
  vi.mocked(useProjectWorktrees).mockReturnValue({
    data: {
      worktrees: [
        ...mixedTrees(),
        { ...tree("/picker-worktrees/unknown", "feat/unknown"), dirty: null, unpushed: null },
      ],
      defaultRoot: "/picker-worktrees",
    },
    refresh,
  });
  changeTotals.ready = true;
  changeTotals.total = 324;
  changeTotals.byRoot = new Map([["/picker-worktrees/dirty-one", 321]]);
  try {
    await render();
    await act(async () => trigger().click());
    expect(option("feat/dirty-one").textContent).toContain("321");
    expect(option("feat/unknown").querySelector('[aria-label^="Changes"]')).toBeNull();
    expect(option("feat/unknown").textContent).not.toContain("↑");
  } finally {
    changeTotals.ready = false;
    changeTotals.total = 0;
    changeTotals.byRoot = new Map();
  }
});

it("keeps the full path in the row's hint rather than in its text", async () => {
  vi.useFakeTimers();
  try {
    vi.mocked(useProjectWorktrees).mockReturnValue({
      data: { worktrees: mixedTrees(), defaultRoot: "/picker-worktrees" },
      refresh,
    });
    await render();
    await act(async () => trigger().click());
    const label = option("feat/dirty-one").querySelector("span.flex")!;
    await act(async () => {
      label.dispatchEvent(new Event("pointerover", { bubbles: true }));
      vi.advanceTimersByTime(520);
    });
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(
      "/picker-worktrees/dirty-one",
    );
  } finally {
    vi.useRealTimers();
  }
});

it("renders an explicit window icon beside open tab counts so they never look like file changes", async () => {
  await act(async () =>
    root.render(
      createElement(SidebarWorktreeSwitcher, {
        cwd: "/picker",
        onSelect: select,
        tabStats: new Map([["/picker", { tabs: 4, busy: false }]]),
      }),
    ),
  );
  await act(async () => trigger().click());
  const mainRow = option("main");
  expect(mainRow.textContent).toContain("4");
  expect(mainRow.querySelector("svg.lucide-app-window")).not.toBeNull();
});

it("gives the project monogram and title breathing room with medium primary header type", async () => {
  await act(async () =>
    root.render(
      createElement(SidebarWorktreeSwitcher, {
        cwd: "/clinic",
        projectLabel: "clinic",
        projectIcon: createElement("span", { "data-test-monogram": "CL" }, "CL"),
        onSelect: select,
      }),
    ),
  );
  const button = trigger();
  expect(button.className).toContain("gap-2");
  expect(button.style.paddingInline).toContain("var(--space-2)");
  const title = [...button.querySelectorAll("span")].find(
    (node) => node.textContent === "clinic" && node.hasAttribute("data-weight"),
  );
  expect(title?.getAttribute("data-weight")).toBe("medium");
  expect(title?.getAttribute("data-tone")).toBe("primary");

  await render(false, undefined, false);
  expect(trigger().style.paddingInline).toContain("var(--space-1)");
});
