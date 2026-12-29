// @vitest-environment happy-dom
import { act, createElement, type ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SocialScreenProps } from "../shell/screens";

const store = vi.hoisted(() => ({ props: {} as Record<string, SocialScreenProps> }));
const stub = vi.hoisted(
  () => (react: typeof import("react"), id: string, actions?: ComponentType<{ children: never }>) =>
    function Stub(props: SocialScreenProps) {
      store.props[id] = props;
      const [draft, setDraft] = react.useState("");
      return react.createElement(
        "div",
        { "data-view": id },
        actions
          ? react.createElement(
              actions,
              null,
              react.createElement("button", {}, `${id} action`) as never,
            )
          : null,
        react.createElement("input", {
          value: draft,
          onChange: (event: { target: { value: string } }) => setDraft(event.target.value),
        }),
      );
    },
);
vi.mock("../content/ContentScreen", async () => ({
  ContentScreen: stub(
    await import("react"),
    "calendar",
    (await import("./PostsActions")).PostsActions as never,
  ),
}));
vi.mock("../analytics/AnalyticsScreen", async () => ({
  AnalyticsScreen: stub(
    await import("react"),
    "results",
    (await import("./PostsActions")).PostsActions as never,
  ),
}));
vi.mock("../library/LibraryScreen", async () => ({
  LibraryScreen: stub(await import("react"), "library"),
}));
vi.mock("../live/LiveScreen", async () => ({ LiveScreen: stub(await import("react"), "live") }));

import { PostsScreen } from "./PostsScreen";

let element: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  store.props = {};
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
});
afterEach(async () => {
  await act(async () => root.unmount());
  element.remove();
  vi.unstubAllGlobals();
});

const render = (patch: Partial<SocialScreenProps> = {}) =>
  act(async () =>
    root.render(
      createElement(PostsScreen, {
        client: {} as SocialScreenProps["client"],
        machineId: "m1",
        shellState: { hostOnline: true, unreachable: false, aiStopped: false },
        active: true,
        onNavigate: () => {},
        ...patch,
      }),
    ),
  );
const tab = (name: string) =>
  [...element.querySelectorAll<HTMLElement>("[role=tab]")].find(
    (node) => node.textContent?.trim() === name,
  )!;
const selected = () => element.querySelector('[role=tab][aria-selected="true"]')?.textContent;
const view = (id: string) => element.querySelector<HTMLElement>(`[data-view="${id}"]`);

it("opens the tab a target names and gives the target to that tab only", async () => {
  await render();
  expect(selected()).toBe("Calendar");
  expect(view("results")).toBeNull();
  const results = { view: "results", accountId: "a1" };
  await render({ target: results });
  expect(selected()).toBe("Results");
  expect(store.props.results?.target).toBe(results);
  expect(store.props.calendar?.target).toBeUndefined();
  expect(store.props.calendar?.active).toBe(false);
  const post = { campaignId: "c1", at: 5 };
  await render({ target: post });
  expect(selected()).toBe("Calendar");
  expect(store.props.calendar?.target).toBe(post);
});

it("hands a post to edit to Calendar only, also when the target names no tab", async () => {
  await render({ target: { view: "results" } });
  await act(async () => tab("Library").click());
  const edit = { draft: { text: "Weekly tip" } };
  await render({ target: edit });
  expect(selected()).toBe("Calendar");
  expect(store.props.calendar?.target).toBe(edit);
  expect(store.props.results?.target).toBeUndefined();
  expect(store.props.library?.target).toBeUndefined();
});

it("keeps a tab's unsaved text while another tab is open, and does not replay its target", async () => {
  const target = { openNew: true };
  await render({ target });
  const field = view("calendar")!.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "Draft");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => tab("Library").click());
  // Leaving the section, or another project or computer, clears the shell's target.
  await render({ target: undefined });
  await act(async () => tab("Calendar").click());
  expect(view("calendar")!.querySelector("input")).toBe(field);
  expect(field.value).toBe("Draft");
  expect(store.props.calendar?.target).toBeUndefined();
});

it.each([
  ["calendar", { campaignId: "c1" }],
  ["results", { view: "results", accountId: "a1" }],
  ["library", { librarySection: "clips" }],
])("gives %s no target of the project shown before", async (id, target) => {
  await render({ projectId: "brand", target });
  expect(store.props[id]?.target).toBe(target);
  await render({ projectId: "shop", target: undefined });
  expect(store.props[id]).toMatchObject({ projectId: "shop", active: true });
  expect(store.props[id]?.target).toBeUndefined();
});

it("shows only the open tab's action at the end of the tab row", async () => {
  await render();
  const action = (name: string) =>
    [...element.querySelectorAll("button")].find((node) => node.textContent === name);
  expect(action("calendar action")?.closest(".social-posts-bar")).toBeTruthy();
  await act(async () => tab("Results").click());
  expect(action("results action")?.closest("[hidden]")).toBeNull();
  expect(action("calendar action")?.closest("[hidden]")).toBeTruthy();
});
