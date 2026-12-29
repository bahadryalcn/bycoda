// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SocialAccount } from "../../../model/social";
import type { SocialClient } from "../../../model/socialClient";
import { XListActions } from "./XListActions";
import { XPostActions } from "./XPostActions";

const account = {
  id: "x1",
  platform: "x",
  name: "Studio",
  connected: true,
  accessApproved: true,
  paused: false,
  grants: {},
} as unknown as SocialAccount;

let element: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
});

afterEach(() => {
  act(() => root.unmount());
  element.remove();
  vi.unstubAllGlobals();
});

function button(label: string) {
  const found = [...element.querySelectorAll("button")].find((node) => node.textContent === label);
  if (!found) throw new Error(`Missing button ${label}.`);
  return found;
}

it.each(["browser", "oauth"] as const)("does not preselect deletion for %s posts", (connection) => {
  act(() =>
    root.render(
      createElement(XPostActions, {
        account: { ...account, connection, xApiProduct: "enterprise" },
        client: {} as SocialClient,
        disabled: false,
      }),
    ),
  );
  expect(element.textContent).not.toContain("Delete post");
  expect(element.textContent).toContain("Choose an action");
});

it("loads later pages of owned lists and of list members", async () => {
  const request = vi.fn(async (_action: string, input: Record<string, unknown>) => {
    if (input.listId !== undefined)
      return input.cursor
        ? { items: [{ id: "202", name: "Bo", username: "bo" }] }
        : { items: [{ id: "201", name: "Al", username: "al" }], next: "m2" };
    return input.cursor
      ? { items: [{ id: "2", name: "Second list" }] }
      : { items: [{ id: "1", name: "First list" }], next: "l2" };
  });
  const client = { request } as unknown as SocialClient;
  await act(async () =>
    root.render(createElement(XListActions, { account, client, disabled: false })),
  );
  await act(async () => button("Load my lists").click());
  expect(element.textContent).not.toContain("Second list");
  await act(async () => button("Load more").click());
  expect(request).toHaveBeenLastCalledWith("x.lists", { accountId: "x1", cursor: "l2" });
  expect(element.textContent).toContain("First list");
  expect(element.textContent).toContain("Second list");
  expect(element.textContent).not.toContain("Load more");

  await act(async () => button("Members").click());
  expect(element.textContent).toContain("@al");
  await act(async () => button("Load more").click());
  expect(request).toHaveBeenLastCalledWith("x.lists", {
    accountId: "x1",
    listId: "1",
    cursor: "m2",
  });
  expect(element.textContent).toContain("@al");
  expect(element.textContent).toContain("@bo");
});
