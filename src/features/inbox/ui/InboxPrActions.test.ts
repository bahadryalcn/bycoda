// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GithubPrActions } from "./InboxPrActions";
import { githubPrAction, type InboxItem } from "../model/githubTasks";

vi.mock("../model/githubTasks", () => ({ githubPrAction: vi.fn() }));

const item: InboxItem & { kind: "pr" } = {
  kind: "pr",
  provider: "github",
  projectPath: "/fixture",
  repo: "fixture/repo",
  number: 12,
  title: "Review changes",
  url: "https://example.test/12",
  state: "open",
  updatedAt: "2026-10-25T00:00:00Z",
  labels: [],
  assignees: [],
  draft: false,
};
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(githubPrAction).mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const button = (scope: ParentNode, text: string) =>
  [...scope.querySelectorAll<HTMLButtonElement>("button")].find(
    (node) => node.textContent?.trim() === text,
  )!;

it("keeps reviewed-head confirmation and local progress without duplicate mutations", async () => {
  const head = "a".repeat(40);
  let finish!: (value: Awaited<ReturnType<typeof githubPrAction>>) => void;
  vi.mocked(githubPrAction).mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const onChange = vi.fn();
  await act(async () =>
    root.render(
      createElement(GithubPrActions, {
        item,
        baseRef: "main",
        headRef: "feature",
        reviewedHeadOid: head,
        onChange,
      }),
    ),
  );
  await act(async () => button(container, "Merge pull request").click());
  expect(githubPrAction).not.toHaveBeenCalled();
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain(head.slice(0, 7));
  expect(dialog.textContent).not.toContain(head);
  const confirm = button(dialog, "Merge pull request");
  confirm.focus();
  await act(async () => confirm.click());
  expect(confirm.getAttribute("aria-busy")).toBe("true");
  expect(confirm.textContent).toBe("Merging…");
  expect(document.activeElement).toBe(confirm);
  await act(async () => confirm.click());
  expect(githubPrAction).toHaveBeenCalledExactlyOnceWith(
    "/fixture",
    "fixture/repo",
    12,
    "merge",
    head,
  );
  await act(async () => finish({ ...item, state: "merged" }));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ state: "merged" }));
});

it("requires a reviewed head and permits cancelling without running an action", async () => {
  const render = (reviewedHeadOid?: string) =>
    act(async () =>
      root.render(
        createElement(GithubPrActions, {
          item,
          baseRef: "main",
          headRef: "feature",
          reviewedHeadOid,
        }),
      ),
    );
  await render();
  await act(async () => button(container, "Merge pull request").click());
  // A local, already translated reason is the title itself; only raw Host text goes behind Details.
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Refresh and review the pull request before merging.",
  );
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await render("b".repeat(40));
  await act(async () => button(container, "Merge pull request").click());
  await act(async () => button(document.querySelector('[role="dialog"]')!, "Cancel").click());
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(githubPrAction).not.toHaveBeenCalled();
});

it("dismisses confirmation when the pull request changes", async () => {
  const render = (value: InboxItem) =>
    act(async () =>
      root.render(
        createElement(GithubPrActions, {
          item: value,
          baseRef: "main",
          headRef: "branch",
          reviewedHeadOid: "a".repeat(40),
        }),
      ),
    );
  await render(item);
  await act(async () => button(container, "Merge pull request").click());
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  await render({ ...item, number: 13 });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(githubPrAction).not.toHaveBeenCalled();
});

it("ignores a late result after changing pull requests", async () => {
  let finish!: (value: Awaited<ReturnType<typeof githubPrAction>>) => void;
  vi.mocked(githubPrAction).mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const onChange = vi.fn();
  const render = (value: InboxItem) =>
    act(async () =>
      root.render(
        createElement(GithubPrActions, {
          item: value,
          baseRef: "main",
          headRef: "branch",
          reviewedHeadOid: "a".repeat(40),
          onChange,
        }),
      ),
    );
  await render(item);
  await act(async () => button(container, "Merge pull request").click());
  await act(async () =>
    button(document.querySelector('[role="dialog"]')!, "Merge pull request").click(),
  );
  await render({ ...item, number: 13 });
  await act(async () => finish({ ...item, kind: "pr", state: "merged" }));
  expect(onChange).not.toHaveBeenCalled();
  expect(button(container, "Merge pull request").disabled).toBe(false);
});

it("demotes the merge button while blocked without adding a second status line", async () => {
  await act(async () =>
    root.render(
      createElement(GithubPrActions, {
        item,
        baseRef: "main",
        headRef: "feature",
        mergeBlocker: "Review required · Failing checks: 1",
      }),
    ),
  );
  expect(container.textContent).not.toContain("Review required · Failing checks: 1");
  expect(button(container, "Merge pull request").className).not.toContain("primary");
});

it("opens the draft pull request close confirmation directly", async () => {
  await act(async () =>
    root.render(
      createElement(GithubPrActions, {
        item: { ...item, draft: true },
        baseRef: "main",
        headRef: "feature",
      }),
    ),
  );
  const close = container.querySelector<HTMLButtonElement>(
    '[aria-label="Close pull request"][aria-haspopup="dialog"]',
  )!;
  expect(close.getAttribute("data-button-tone")).toBe("neutral");
  await act(async () => close.click());
  expect(document.querySelector('[role="menu"]')).toBeNull();
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Close pull request");
  expect(githubPrAction).not.toHaveBeenCalled();
});

it("converts to draft at once without a confirmation popover", async () => {
  vi.mocked(githubPrAction).mockResolvedValue({ ...item, draft: true });
  await act(async () =>
    root.render(
      createElement(GithubPrActions, {
        item,
        baseRef: "main",
        headRef: "feature",
        reviewedHeadOid: "c".repeat(40),
      }),
    ),
  );
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label="More pull request actions"]')!.click(),
  );
  await act(async () =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find((node) => node.textContent?.includes("Convert to draft"))!
      .click(),
  );
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(githubPrAction).toHaveBeenCalledExactlyOnceWith(
    "/fixture",
    "fixture/repo",
    12,
    "draft",
    "c".repeat(40),
  );
});
