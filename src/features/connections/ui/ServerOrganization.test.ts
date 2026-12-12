// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ServerOrganization } from "./ServerOrganization";
import {
  ServerGroupPicker,
  ServerTagPicker,
  serverGroups,
  serverTags,
} from "./ServerQuickOrganize";
import type { ServerRecord } from "../model/serverInventory";

vi.mock("../model/serverInventory", () => ({ updateServerMetadata: vi.fn() }));
const server: ServerRecord = {
  id: "server-1",
  name: "Server",
  kind: "ssh",
  sshEndpoint: { host: "server.invalid", user: "owner", port: 22 },
  metadata: { group: "Web", tags: ["prod"], favorite: false },
};
let root: Root, container: HTMLDivElement;
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
const type = (value: string) =>
  act(async () => {
    const field = container.querySelector("input")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
const enter = () =>
  act(async () => {
    container
      .querySelector("input")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
const button = (label: string) =>
  [...container.querySelectorAll("button")].find(
    (entry) => entry.textContent?.includes(label) || entry.getAttribute("aria-label") === label,
  )!;

it("collects sorted, unique groups and tags across the inventory", () => {
  const other = { ...server, metadata: { group: "Api", tags: ["prod", "db"], favorite: false } };
  const bare = { ...server, metadata: { tags: [], favorite: false } };
  expect(serverGroups([server, other, bare])).toEqual(["Api", "Web"]);
  expect(serverTags([server, other, bare])).toEqual(["db", "prod"]);
});

it("shows the group and tags as chips that open their pickers", async () => {
  const onOrganize = vi.fn();
  await act(async () =>
    root.render(createElement(ServerOrganization, { server, organizing: "tags", onOrganize })),
  );
  const group = container.querySelector<HTMLButtonElement>(
    '[data-server-organize-trigger="group"]',
  )!;
  const tags = container.querySelector<HTMLButtonElement>('[data-server-organize-trigger="tags"]')!;
  expect(group.textContent).toContain("Web");
  expect(tags.textContent).toContain("prod");
  expect(tags.getAttribute("aria-expanded")).toBe("true");
  expect(group.getAttribute("aria-expanded")).toBe("false");
  await act(async () => group.click());
  expect(onOrganize).toHaveBeenCalledWith("group", group);
});

it("offers an empty server a clear first group and tag", async () => {
  await act(async () =>
    root.render(
      createElement(ServerOrganization, {
        server: { ...server, metadata: { tags: [], favorite: false } },
        onOrganize: vi.fn(),
      }),
    ),
  );
  expect(container.textContent).toContain("Not in a group");
  expect(container.textContent).toContain("Add a tag");
});

it("reuses an existing group for a typed match and closes only after the save", async () => {
  let release!: () => void;
  const save = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const onDone = vi.fn();
  await act(async () =>
    root.render(createElement(ServerGroupPicker, { server, groups: ["Api", "Web"], save, onDone })),
  );
  await type("  api ");
  expect(button("New group")).toBeUndefined();
  await enter();
  await enter();
  expect(save).toHaveBeenCalledExactlyOnceWith({ group: "Api" });
  expect(onDone).not.toHaveBeenCalled();
  await act(async () => release());
  expect(onDone).toHaveBeenCalledOnce();
});

it("closes without writing when the current group is picked and reports a failed write", async () => {
  const save = vi.fn().mockRejectedValueOnce(new Error("locked"));
  const onDone = vi.fn();
  await act(async () =>
    root.render(createElement(ServerGroupPicker, { server, groups: ["Api", "Web"], save, onDone })),
  );
  await act(async () => button("Web").click());
  expect(save).not.toHaveBeenCalled();
  expect(onDone).toHaveBeenCalledOnce();
  await act(async () => button("Api").click());
  expect(save).toHaveBeenCalledWith({ group: "Api" });
  expect(container.textContent).toContain("Couldn’t save server organization.");
  expect(onDone).toHaveBeenCalledOnce();
});

it("adds a typed tag once, matching an existing tag's spelling, and reports a failed write", async () => {
  const save = vi.fn().mockResolvedValue(undefined);
  await act(async () =>
    root.render(createElement(ServerTagPicker, { server, tags: ["DB", "prod"], save })),
  );
  await type("db");
  await enter();
  expect(save).toHaveBeenLastCalledWith({ tags: ["prod", "DB"] });
  await type("prod");
  await enter();
  expect(save).toHaveBeenCalledTimes(1);
  save.mockRejectedValueOnce(new Error("locked"));
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[data-server-tag-option="prod"]')!.click(),
  );
  expect(save).toHaveBeenLastCalledWith({ tags: ["DB"] });
  expect(container.textContent).toContain("Couldn’t save server organization.");
});
