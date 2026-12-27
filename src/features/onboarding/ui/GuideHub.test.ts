// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import GuideHub from "./GuideHub";
import { GUIDE_ACTION_EVENT, guideActionBlocker, loadSeenGuideTopics } from "../model/guide";
import { guideTopics } from "../model/guideTopics";
import wiki from "../model/wiki.json";

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

async function render(projectCwd: string, onClose = vi.fn()) {
  await act(async () =>
    root.render(createElement(GuideHub, { projectCwd, onClose, onStartTour: vi.fn() })),
  );
  return onClose;
}
function button(label: string) {
  const match = Array.from(document.body.querySelectorAll("button")).find(
    (element) => element.textContent?.trim() === label,
  );
  if (!match) throw new Error(`No button ${label}`);
  return match;
}

it("reveals a topic's surface through the shared action request and closes", async () => {
  const actions: string[] = [];
  const listener = (event: Event) => actions.push((event as CustomEvent<string>).detail);
  window.addEventListener(GUIDE_ACTION_EVENT, listener);
  try {
    const onClose = await render("/Users/me/code/app");
    await act(async () => button("Tasks & epics").click());
    await act(async () => button("Open Workflows").click());
    expect(actions).toEqual(["tasks"]);
    expect(onClose).toHaveBeenCalledOnce();
  } finally {
    window.removeEventListener(GUIDE_ACTION_EVENT, listener);
  }
});

it("explains project-only topics instead of offering a silent no-op", async () => {
  await render("~");
  await act(async () => button("Changes & Git").click());
  expect(button("Open changes").getAttribute("aria-disabled")).toBe("true");
  expect(document.body.textContent).toContain("Open a project first.");
  await act(async () => button("Terminal").click());
  expect(button("Open the terminal").disabled).toBe(false);
});

it("records viewed topics across openings", async () => {
  await render("~");
  await act(async () => button("Notes").click());
  expect(loadSeenGuideTopics()).toEqual(["projects", "notes"]);
});

it("names the full tour and the topic tour differently, and leaves the article to the Wiki tab", async () => {
  await render("/Users/me/code/app");
  expect(button("Take the tour").disabled).toBe(false);
  expect(button("Tour this topic").disabled).toBe(false);
  expect(document.body.textContent).not.toContain("Read the Projects article");
  expect(document.body.textContent).not.toContain("steps done");
  expect(
    Array.from(document.body.querySelectorAll("button")).filter(
      (element) => element.textContent?.trim() === "Tour",
    ),
  ).toHaveLength(0);
});

it("mirrors the openers' gates", () => {
  const local = { cwd: "/Users/me/code/app", notesEnabled: true };
  const remote = { cwd: "remote://mac/Users/me/app", notesEnabled: false };
  expect(guideActionBlocker("files", local)).toBeNull();
  expect(guideActionBlocker("files", remote)).toBeNull();
  expect(guideActionBlocker("terminal", remote)).toBe("local-project");
  expect(guideActionBlocker("inbox", remote)).toBeNull();
  expect(guideActionBlocker("inbox", { ...local, cwd: "~" })).toBe("project");
  expect(guideActionBlocker("notes", remote)).toBe("notes-disabled");
  expect(guideActionBlocker("open-project", { ...local, cwd: "" })).toBeNull();
});

it("keeps durable Wiki links for all interactive topics", () => {
  const articles = wiki.groups.flatMap((group) => group.articles);
  const ids = new Set(articles.map((article) => article.id));
  expect(ids.size).toBe(articles.length);
  for (const topic of guideTopics()) expect(ids.has(topic.id)).toBe(true);
  for (const article of articles) expect(article.id).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
});
