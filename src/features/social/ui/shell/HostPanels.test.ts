// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HostPanels, type HostPanelsProps } from "./HostPanels";
import type { SocialScreenId, SocialScreenProps } from "./screens";

/**
 * Replacement for the old RetainedSocialPanel test: an opened section stays mounted, so the
 * owner's unsaved draft survives navigation and Host switches. Hidden sections are told they
 * are inactive (`active: false`) so they pause polling, instead of having their props frozen.
 */

const store = vi.hoisted(() => ({ props: {} as Record<string, SocialScreenProps> }));
const makeStub = vi.hoisted(
  () => (react: typeof import("react"), id: string) =>
    function StubScreen(props: SocialScreenProps) {
      store.props[`${props.machineId}:${id}`] = props;
      const [draft, setDraft] = react.useState("");
      return react.createElement("input", {
        "data-screen": id,
        value: draft,
        onChange: (event: { target: { value: string } }) => setDraft(event.target.value),
      });
    },
);

vi.mock("../../model/socialClient", () => ({
  socialClient: (machineId: string) => ({ machineId }),
}));
vi.mock("../overview/OverviewScreen", async () => ({
  OverviewScreen: makeStub(await import("react"), "overview"),
}));
vi.mock("../posts/PostsScreen", async () => ({
  PostsScreen: makeStub(await import("react"), "posts"),
}));
vi.mock("../rules/RulesScreen", async () => ({
  RulesScreen: makeStub(await import("react"), "rules"),
}));
vi.mock("../audience/AudienceScreen", async () => ({
  AudienceScreen: makeStub(await import("react"), "people"),
}));
vi.mock("../inbox/InboxScreen", async () => ({
  InboxScreen: makeStub(await import("react"), "inbox"),
}));
vi.mock("../accounts/AccountsScreen", async () => ({
  AccountsScreen: makeStub(await import("react"), "accounts"),
}));

let element: HTMLDivElement, root: Root;
const onNavigate = vi.fn();
const shellState = { hostOnline: true, unreachable: false, aiStopped: false };

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  store.props = {};
  onNavigate.mockReset();
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
});

afterEach(async () => {
  await act(async () => root.unmount());
  element.remove();
  vi.unstubAllGlobals();
});

function render(patch: Partial<HostPanelsProps> = {}) {
  return act(async () => {
    root.render(
      createElement(HostPanels, {
        machineId: "m1",
        projects: [],
        active: true,
        screen: "overview",
        visited: ["overview"],
        shellState,
        onNavigate,
        ...patch,
      }),
    );
  });
}

function input(screen: SocialScreenId): HTMLInputElement | null {
  return element.querySelector<HTMLInputElement>(`[data-screen="${screen}"]`);
}

function panelOf(screen: SocialScreenId): HTMLElement {
  return input(screen)!.parentElement!;
}

function hostElement(): HTMLElement {
  return element.firstElementChild as HTMLElement;
}

async function type(screen: SocialScreenId, value: string) {
  await act(async () => {
    const field = input(screen)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("mounts only the sections the owner has opened, in navigation order", async () => {
  await render({ visited: ["inbox", "overview"], screen: "overview" });
  expect(
    [...element.querySelectorAll("[data-screen]")].map((node) => node.getAttribute("data-screen")),
  ).toEqual(["overview", "inbox"]);
  expect(input("people")).toBeNull();
  expect(input("posts")).toBeNull();
  expect(input("accounts")).toBeNull();
});

it("shows only the current section and marks the others inactive", async () => {
  await render({ visited: ["overview", "inbox"], screen: "inbox" });
  expect(panelOf("inbox").hidden).toBe(false);
  expect(panelOf("overview").hidden).toBe(true);
  expect(store.props["m1:inbox"]?.active).toBe(true);
  expect(store.props["m1:overview"]?.active).toBe(false);
});

it("keeps an unsaved draft in a hidden section and restores it when the owner returns", async () => {
  await render({ visited: ["overview", "posts"], screen: "posts" });
  await type("posts", "unsaved post text");
  const before = input("posts");
  await render({ visited: ["overview", "posts"], screen: "overview" });
  expect(panelOf("posts").hidden).toBe(true);
  expect(store.props["m1:posts"]?.active).toBe(false);
  expect(input("posts")).toBe(before);
  expect(input("posts")?.value).toBe("unsaved post text");
  await render({ visited: ["overview", "posts"], screen: "posts" });
  expect(panelOf("posts").hidden).toBe(false);
  expect(store.props["m1:posts"]?.active).toBe(true);
  expect(input("posts")?.value).toBe("unsaved post text");
});

it("hides a Host that is not on screen, pauses all its sections and keeps their drafts", async () => {
  await render({ visited: ["overview", "people"], screen: "people" });
  await type("people", "half-written note");
  await render({ visited: ["overview", "people"], screen: "people", active: false });
  expect(hostElement().hidden).toBe(true);
  expect(store.props["m1:people"]?.active).toBe(false);
  expect(store.props["m1:overview"]?.active).toBe(false);
  await render({ visited: ["overview", "people"], screen: "people", active: true });
  expect(hostElement().hidden).toBe(false);
  expect(store.props["m1:people"]?.active).toBe(true);
  expect(input("people")?.value).toBe("half-written note");
});

it("passes the navigation target only to the current section", async () => {
  const target = { personId: "p1" };
  await render({ visited: ["overview", "people"], screen: "people", target });
  expect(store.props["m1:people"]?.target).toBe(target);
  expect(store.props["m1:overview"]?.target).toBeUndefined();
});

it("gives every section its Host's client, project, shell state and navigation callback", async () => {
  await render({
    machineId: "m7",
    projectId: "p9",
    visited: ["overview", "accounts"],
    screen: "accounts",
  });
  for (const id of ["overview", "accounts"] as const) {
    const props = store.props[`m7:${id}`]!;
    expect(props.machineId).toBe("m7");
    expect(props.projectId).toBe("p9");
    expect(props.shellState).toBe(shellState);
    expect(props.onNavigate).toBe(onNavigate);
    expect((props.client as unknown as { machineId: string }).machineId).toBe("m7");
  }
});

it("keeps one client per Host across renders so sections do not reload", async () => {
  await render({ visited: ["overview", "inbox"], screen: "overview" });
  const first = store.props["m1:overview"]!.client;
  await render({ visited: ["overview", "inbox"], screen: "inbox" });
  expect(store.props["m1:overview"]!.client).toBe(first);
  expect(store.props["m1:inbox"]!.client).toBe(first);
});
