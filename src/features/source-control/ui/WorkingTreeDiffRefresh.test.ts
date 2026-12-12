// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorkingTreeDiff } from "./WorkingTreeDiff";
import type { UnifiedDiffView } from "./UnifiedDiffView";
import type { GitChange } from "../../../platform/tauri/fs";
import { getDomainLanguagePreference, setDomainLanguagePreference } from "../../../shared/i18n";
import { t } from "../../../shared/i18n/git";
import { fetchGitIndex, notifyGitChangedWith, resetGitIndexStore } from "../model/gitIndexStore";

const api = vi.hoisted(() => ({
  files: vi.fn(),
  diff: vi.fn(),
  view: vi.fn(),
  stage: vi.fn(),
  listeners: new Map<(change?: GitChange) => void, string | undefined>(),
}));
vi.mock("../../../platform/tauri/fs", () => ({
  gitDiffFiles: api.files,
  gitDiffIndex: api.files,
  gitFileDiff: api.diff,
  gitStageFile: api.stage,
  gitDiscardFile: vi.fn(),
  gitStageContents: vi.fn(),
  notifyGitChanged: (cwd?: string, scope: GitChange["scope"] = "refs") => {
    for (const [listener, root] of api.listeners)
      if (scope === "refs" || !cwd || !root || root === cwd) listener({ cwd, scope });
  },
  subscribeGitChanged: (listener: (change?: GitChange) => void, filter?: { cwd?: string }) => {
    api.listeners.set(listener, filter?.cwd);
    return () => api.listeners.delete(listener);
  },
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ ask: vi.fn() }));
vi.mock("./UnifiedDiffView", () => ({
  UnifiedDiffView: (props: Parameters<typeof UnifiedDiffView>[0]) => {
    api.view(props);
    return createElement("div");
  },
}));

const CWD = "/repo";
let container: HTMLDivElement;
let root: Root;
let rows: ReturnType<typeof row>[];

function row(name: string, additions = 1) {
  return {
    path: `${CWD}/${name}`,
    relative: name,
    status: "modified",
    staged: false,
    unstaged: true,
    additions,
    deletions: 1,
  };
}
type ViewModel = {
  id: string;
  emptyMessage?: string;
  loadingLabel?: string;
  additions?: number;
  canStage?: boolean;
  canDiscard?: boolean;
  canStageHunk?: boolean;
};
function models(): ViewModel[] {
  return api.view.mock.calls[api.view.mock.calls.length - 1][0].files;
}
async function settle(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  resetGitIndexStore();
  rows = Array.from({ length: 200 }, (_, i) => row(`f${i}.ts`));
  api.files.mockImplementation(async () => ({ head: "h1", files: rows }));
  api.diff.mockImplementation(async (_cwd: string, relative: string) => ({
    original: `old ${relative}\n`,
    current: `new ${relative}\n`,
    binary: false,
    tooLarge: false,
  }));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(createElement(WorkingTreeDiff, { cwd: CWD }));
  });
  // The next change arrives a poll interval later.
  await settle(2000);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

const EAGER = 10;
const id = (i: number) => `unstaged:f${i}.ts`;
function need(i: number, needed = true) {
  const props = api.view.mock.calls[api.view.mock.calls.length - 1][0];
  act(() => props.onSectionNeeded?.(id(i), needed));
}

it("opens with only the eager budget loaded, then only the file whose row moved", async () => {
  expect(api.diff).toHaveBeenCalledTimes(EAGER);
  const before = models();
  before.forEach((m, i) => {
    if (i < EAGER) expect(m.emptyMessage).toBeUndefined();
    else {
      // Placeholder with the index counts until the section is seen.
      expect(m.loadingLabel).toBe("Loading…");
      expect(m.additions).toBe(1);
    }
  });
  api.diff.mockClear();
  api.files.mockClear();

  rows = rows.map((r, i) => (i === 7 ? row("f7.ts", 2) : r));
  api.diff.mockImplementation(async () => ({
    original: "old f7\n",
    current: "new f7 edited\n",
    binary: false,
    tooLarge: false,
  }));
  act(() => {
    notifyGitChangedWith(CWD, "index", {
      observed: true,
      paths: [`${CWD}/f7.ts`],
    });
  });
  await settle(600);

  expect(api.files).toHaveBeenCalledTimes(1);
  expect(api.diff).toHaveBeenCalledTimes(1);
  expect(api.diff.mock.calls[0][1]).toBe("f7.ts");
  const after = models();
  after.forEach((model, i) => {
    if (i === 7) expect(model).not.toBe(before[i]);
    else expect(model).toBe(before[i]);
  });
});

it("loads a section once it is reported needed, and not again", async () => {
  api.diff.mockClear();
  need(50);
  await settle(0);
  expect(api.diff).toHaveBeenCalledTimes(1);
  expect(api.diff.mock.calls[0][1]).toBe("f50.ts");
  expect(models()[50].emptyMessage).toBeUndefined();
  need(50);
  await settle(0);
  expect(api.diff).toHaveBeenCalledTimes(1);
});

it("leaves a moved off-screen file unloaded until it is needed", async () => {
  api.diff.mockClear();
  rows = rows.map((r, i) => (i === 150 ? row("f150.ts", 5) : r));
  act(() => {
    notifyGitChangedWith(CWD, "index", {
      observed: true,
      paths: [`${CWD}/f150.ts`],
    });
  });
  await settle(600);
  expect(api.diff).not.toHaveBeenCalled();
  expect(models()[150].additions).toBe(5);
  need(150);
  await settle(0);
  expect(api.diff).toHaveBeenCalledTimes(1);
  expect(api.diff.mock.calls[0][1]).toBe("f150.ts");
});

it("reloads a loaded, needed file whose row moved, but not once it is no longer needed", async () => {
  need(50);
  await settle(0);
  api.diff.mockClear();
  const move = async (count: number) => {
    rows = rows.map((r, i) => (i === 50 ? row("f50.ts", count) : r));
    act(() => {
      notifyGitChangedWith(CWD, "index", {
        observed: true,
        paths: [`${CWD}/f50.ts`],
      });
    });
    await settle(600);
  };
  await move(2);
  expect(api.diff).toHaveBeenCalledTimes(1);
  need(50, false);
  api.diff.mockClear();
  await move(3);
  expect(api.diff).not.toHaveBeenCalled();
  need(50);
  await settle(0);
  expect(api.diff).toHaveBeenCalledTimes(1);
});

it("reloads a named file whose row did not change, and keeps its model when the text is the same", async () => {
  const before = models();
  api.diff.mockClear();
  act(() => {
    notifyGitChangedWith(CWD, "index", { paths: [`${CWD}/f3.ts`] });
  });
  await settle(600);
  expect(api.diff).toHaveBeenCalledTimes(1);
  expect(models()[3]).toBe(before[3]);
});

it("on an unhinted change refetches only eager and needed files, without touching what is on screen", async () => {
  need(50);
  need(80);
  await settle(0);
  need(80, false);
  const before = models();
  api.diff.mockClear();
  act(() => {
    notifyGitChangedWith(CWD, "refs", {});
  });
  await settle(600);
  // The 10 eager files and f50 (still needed); f80 is dirty but off-screen.
  expect(api.diff).toHaveBeenCalledTimes(EAGER + 1);
  const refetched = api.diff.mock.calls.map((call) => call[1]).sort();
  expect(refetched).toContain("f50.ts");
  expect(refetched).not.toContain("f80.ts");
  models().forEach((model, i) => expect(model).toBe(before[i]));
  api.diff.mockClear();
  need(80);
  await settle(0);
  expect(api.diff).toHaveBeenCalledTimes(1);
  expect(api.diff.mock.calls[0][1]).toBe("f80.ts");
});

it("coalesces a burst of events into one refresh", async () => {
  api.files.mockClear();
  act(() => {
    for (let i = 0; i < 5; i += 1) {
      notifyGitChangedWith(CWD, "index", { observed: true, paths: [] });
    }
  });
  await settle(200);
  expect(api.files).not.toHaveBeenCalled();
  await settle(400);
  expect(api.files).toHaveBeenCalledTimes(1);
});

it("does not refresh a new checkout when an old checkout's stage finishes", async () => {
  let finish!: () => void;
  api.stage.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const props = api.view.mock.calls.at(-1)![0];
  let pending: unknown;
  await act(async () => {
    pending = props.onStageFile(models()[0].id);
  });
  expect(api.stage).toHaveBeenCalledWith(CWD, "f0.ts");
  await act(async () => root.render(createElement(WorkingTreeDiff, { cwd: "/other-repo" })));
  await settle();
  api.files.mockClear();
  api.diff.mockClear();
  await act(async () => {
    finish();
    await pending;
  });
  await act(async () => {
    await fetchGitIndex("/other-repo", { since: 0 });
  });
  await settle(600);
  expect(api.files.mock.calls.filter(([cwd]) => cwd === "/other-repo")).toHaveLength(0);
  expect(api.diff.mock.calls.filter(([cwd]) => cwd === "/other-repo")).toHaveLength(0);
});

const STALE_NOTICE = "Couldn’t refresh. Showing the last available snapshot.";
function retryButton() {
  return [...container.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Retry refresh"),
  );
}

it("keeps the last good review after a failed refresh, blocks actions on it, and retries in place", async () => {
  const before = models();
  expect(before.length).toBe(200);
  api.files.mockRejectedValueOnce(new Error("index locked"));
  act(() => {
    notifyGitChangedWith(CWD, "index", { observed: true, paths: [`${CWD}/f7.ts`] });
  });
  await settle(600);

  // Same models stay on screen; the failure is a notice, not the full-panel state.
  expect(container.textContent).toContain(STALE_NOTICE);
  expect(container.textContent).not.toContain("Couldn’t load changes");
  expect(models().length).toBe(200);
  models().forEach((model, i) => expect(model.id).toBe(before[i].id));
  // Nothing may be staged or discarded from rows the latest read did not confirm.
  expect(
    models().every((model) => !model.canStage && !model.canDiscard && !model.canStageHunk),
  ).toBe(true);
  const props = api.view.mock.calls.at(-1)![0];
  await act(async () => {
    await props.onStageFile(models()[0].id);
  });
  expect(api.stage).not.toHaveBeenCalled();

  // Retry re-reads in place: no loading surface, same view instance, actions return.
  const renders = api.view.mock.calls.length;
  await act(async () => {
    retryButton()!.click();
  });
  await settle(0);
  expect(api.view.mock.calls.length).toBeGreaterThan(renders);
  expect(container.textContent).not.toContain(STALE_NOTICE);
  expect(models().length).toBe(200);
  expect(models()[0].canStage).toBe(true);
});

it("still shows the full-panel failure when nothing has loaded yet", async () => {
  api.files.mockRejectedValue(new Error("no git"));
  await act(async () => root.render(createElement(WorkingTreeDiff, { cwd: "/failing-repo" })));
  await settle(0);
  expect(container.textContent).toContain("Couldn’t load changes");
  expect(container.textContent).not.toContain(STALE_NOTICE);
});

it("updates cached diff labels after a language change without reloading Git data", async () => {
  const previous = getDomainLanguagePreference("git");
  const before = models().at(-1)!.loadingLabel;
  api.files.mockClear();
  api.diff.mockClear();
  try {
    await act(async () => setDomainLanguagePreference("git", "tr"));
    expect(models().at(-1)!.loadingLabel).toBe(t("Loading…"));
    expect(models().at(-1)!.loadingLabel).not.toBe(before);
    expect(api.files).not.toHaveBeenCalled();
    expect(api.diff).not.toHaveBeenCalled();
  } finally {
    await act(async () => setDomainLanguagePreference("git", previous));
  }
});
