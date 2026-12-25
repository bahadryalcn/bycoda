// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { withQueryClient } from "../../../../../../tests/browser/support/queryTest";
import type { HostProject } from "../../../../connections/public/protocol";
import type { SocialAccount } from "../../../model/social";
import type { SocialClient } from "../../../model/socialClient";
import { PublishingSettings } from "./PublishingSettings";

const Component = withQueryClient(PublishingSettings);
let element: HTMLDivElement, root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
});

afterEach(async () => {
  await act(async () => root.unmount());
  element.remove();
  vi.unstubAllGlobals();
});

const account = (id: string, name: string, patch: Partial<SocialAccount> = {}) =>
  ({
    id,
    name,
    platform: "x",
    connected: true,
    grants: { p1: ["draft"] },
    ...patch,
  }) as SocialAccount;
const accounts = [account("a1", "Studio"), account("a2", "Shop", { grants: {} })];
const projects = [
  { id: "p1", name: "Launch" },
  { id: "p2", name: "Shop site" },
] as HostProject[];

const signature = {
  id: "s1",
  name: "Links",
  text: "example.com",
  autoAdd: true,
  createdAt: 1,
  updatedAt: 1,
};
const set = {
  id: "set1",
  name: "Weekly",
  accountIds: ["a1", "gone"],
  signatureId: "s1",
  platform: { a1: { note: "kept by the Host" } },
  createdAt: 1,
  updatedAt: 1,
};
const feed = {
  id: "f1",
  name: "Blog",
  url: "https://example.com/feed.xml",
  projectId: "p1",
  accountIds: ["a1"],
  mode: "template",
  template: "{title} {link}",
  enabled: true,
  createdDrafts: 2,
  lastCheckedAt: 1,
  lastError: "The feed answered 404.",
  createdAt: 1,
  updatedAt: 1,
};
const item = {
  id: "m1",
  name: "Cover",
  media: {
    kind: "document",
    mime: "application/pdf",
    name: "cover.pdf",
    bytes: 10,
    uploadId: "u1",
  },
  source: "upload",
  tags: ["brand"],
  createdAt: 1,
};

type Handler = (input?: Record<string, unknown>) => unknown;

function fakeClient(handlers: Record<string, Handler> = {}) {
  const answers: Record<string, Handler> = {
    "sets.list": () => [set],
    "signatures.list": () => [signature],
    "feeds.list": () => [feed],
    "library.list": () => ({ items: [item] }),
    ...handlers,
  };
  const request = vi.fn(async (action: string, input?: Record<string, unknown>) => {
    const answer = answers[action];
    if (!answer) throw new Error(`Unexpected ${action}`);
    return answer(input);
  });
  return {
    client: { request } as unknown as SocialClient,
    inputs: (action: string) =>
      request.mock.calls.filter(([name]) => name === action).map(([, input]) => input),
  };
}

async function flush() {
  for (let round = 0; round < 3; round += 1)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

async function mount(client: SocialClient, props: Record<string, unknown> = {}) {
  await act(async () =>
    root.render(createElement(Component, { client, accounts, projects, ...props })),
  );
  await flush();
}

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"], [role="alertdialog"]');
const button = (label: string, scope: ParentNode = document) =>
  [...scope.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.getAttribute("aria-label") === label || item.textContent?.trim() === label,
  )!;
const click = async (target: HTMLElement) => {
  await act(async () => target.click());
  await flush();
};
const field = (label: string) => {
  const owner = [...dialog()!.querySelectorAll<HTMLLabelElement>("label")].find((item) =>
    item.textContent?.trim().startsWith(label),
  )!;
  return (owner.control ?? document.getElementById(owner.htmlFor)) as HTMLInputElement;
};
const type = async (input: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  const prototype =
    input instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

it("saves a renamed account set without its stored options and keeps the dialog when that fails", async () => {
  let fail = true;
  const fake = fakeClient({
    "sets.save": () => {
      if (fail) throw new Error("The set changed.");
      return set;
    },
  });
  await mount(fake.client);
  expect(element.textContent).toContain("1 no longer available");

  await click(button("Edit Weekly"));
  await type(field("Name"), "Monday");
  await click(field("Account that is no longer available"));
  await click(field("Shop"));
  await click(button("Save", dialog()!));

  // Without `platform` the Host keeps each account's options.
  const input = { id: "set1", name: "Monday", accountIds: ["a1", "a2"], signatureId: "s1" };
  expect(fake.inputs("sets.save")).toEqual([input]);
  expect(dialog()!.textContent).toContain("The account set could not be saved.");
  expect(field("Name").value).toBe("Monday");

  fail = false;
  await click(button("Save", dialog()!));
  expect(fake.inputs("sets.save")).toEqual([input, input]);
  expect(dialog()).toBeNull();
  // The list is read again after the write.
  expect(fake.inputs("sets.list")).toHaveLength(2);
});

it("maps a signature to its project and says which automatic one it replaces", async () => {
  const fake = fakeClient({ "signatures.save": () => signature });
  await mount(fake.client);
  await click(button("New signature"));
  await type(field("Name"), "Tags");
  await type(field("Text"), "#launch");
  await click(dialog()!.querySelector<HTMLElement>('[role="switch"]')!);
  expect(dialog()!.textContent).toContain("Links is no longer added automatically once you save.");
  await click(button("Save", dialog()!));
  expect(fake.inputs("signatures.save")).toEqual([
    { name: "Tags", text: "#launch", autoAdd: true },
  ]);
});

it("previews a feed without saving, then saves the exact input", async () => {
  const fake = fakeClient({
    "feeds.preview": () => ({ title: "News", items: [{ id: "1", title: "First", summary: "" }] }),
    "feeds.save": () => feed,
  });
  await mount(fake.client, { projectId: "p1" });
  expect(element.textContent).toContain("They are never published automatically.");
  expect(element.textContent).toContain("The last check failed.");

  await click(button("Add feed"));
  await type(field("Feed address"), "https://example.com/news.xml");
  await click(button("Preview", dialog()!));
  expect(dialog()!.textContent).toContain("First");
  expect(fake.inputs("feeds.save")).toEqual([]);
  // The feed's own title fills the empty name.
  expect(field("Name").value).toBe("News");
  // The project may not prepare drafts for this account.
  expect(field("Shop").disabled).toBe(true);
  await click(field("Studio"));
  await click(button("Save", dialog()!));
  expect(fake.inputs("feeds.save")).toEqual([
    {
      name: "News",
      url: "https://example.com/news.xml",
      projectId: "p1",
      accountIds: ["a1"],
      mode: "template",
      template: "{title}\n\n{link}",
      enabled: true,
    },
  ]);
});

it("checks a feed now and reports the drafts it created", async () => {
  const fake = fakeClient({
    "feeds.list": () => [{ ...feed, lastError: undefined }],
    "feeds.check": () => ({ created: 2, feed: { ...feed, lastError: undefined } }),
  });
  await mount(fake.client);
  await click(button("Check Blog now"));
  expect(fake.inputs("feeds.check")).toEqual([{ id: "f1" }]);
  expect(element.textContent).toContain("2 new drafts.");
});

it("reads the library when it is opened, edits an item and says what a deletion affects", async () => {
  const fake = fakeClient({ "library.update": () => item, "library.delete": () => ({}) });
  await mount(fake.client);
  expect(fake.inputs("library.list")).toEqual([]);
  await click(element.querySelector("summary")!);
  expect(element.textContent).toContain("Cover");

  await click(button("Edit Cover"));
  await type(field("Name"), "Front");
  await click(button("Save", dialog()!));
  expect(fake.inputs("library.update")).toEqual([{ id: "m1", name: "Front", tags: ["brand"] }]);

  await click(button("Delete Cover"));
  expect(fake.inputs("library.delete")).toEqual([]);
  expect(dialog()!.textContent).toContain("Posts that already use this file keep it.");
  await click(button("Delete", dialog()!));
  expect(fake.inputs("library.delete")).toEqual([{ id: "m1" }]);
});

it("opens the library for a navigation target", async () => {
  const fake = fakeClient();
  await mount(fake.client, { reveal: { section: "library" } });
  expect(fake.inputs("library.list")).toHaveLength(1);
});

it("offers a retry for a failed read", async () => {
  let fail = true;
  const fake = fakeClient({
    "feeds.list": () => {
      if (fail) throw new Error("Unsupported social operation: feeds.list");
      return [feed];
    },
  });
  await mount(fake.client);
  await vi.waitFor(() => expect(element.textContent).toContain("Could not load the feeds."));
  fail = false;
  await click(button("Try again") ?? button("Retry"));
  expect(element.textContent).toContain("Blog");
});

it("keeps the records readable but locks changes while the Host is offline", async () => {
  const fake = fakeClient();
  await mount(fake.client, { disabledReason: "Offline" });
  expect(element.textContent).toContain("Weekly");
  for (const label of ["New set", "New signature", "Add feed", "Edit Weekly", "Delete Blog"])
    expect(
      button(label).disabled || button(label).getAttribute("aria-disabled") === "true",
      label,
    ).toBe(true);
});
