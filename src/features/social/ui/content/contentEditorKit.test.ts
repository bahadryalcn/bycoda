// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, useState, type Dispatch, type SetStateAction } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chooseSelect, selectTrigger } from "../../../../shared/ui/Select.test-support";
import type { PostSet, PostSignature } from "../../model/publishingKit";
import type { SocialAccount, SocialSnapshot } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import type { SocialMediaEditor } from "../../model/socialMediaEditor";
import { ContentEditorFields } from "./ContentEditorFields";
import { EditorAdvanced } from "./EditorAdvanced";
import { PlatformPreviews } from "./PlatformPreviews";
import { emptyDraft, type ContentDraft } from "./contentDraft";

let element: HTMLDivElement;
let root: Root;
let draft: ContentDraft;
let setDraft: Dispatch<SetStateAction<ContentDraft>>;
let handlers: Record<string, (input: Record<string, unknown>) => unknown>;
const request = vi.fn(async (action: string, input: Record<string, unknown> = {}) => {
  if (!handlers[action]) throw new Error("Unsupported social operation.");
  return handlers[action](input);
});
const claimExisting = vi.fn(async (_id: string) => {});

const account = (id: string, platform: SocialAccount["platform"], patch = {}) =>
  ({
    id,
    platform,
    name: `Studio ${id}`,
    accountType: "member",
    scopes: ["tweet.read", "tweet.write", "users.read", "offline.access", "media.write"],
    connected: true,
    accessApproved: true,
    connection: "oauth",
    xApiProduct: "pay-per-use",
    paused: false,
    grants: { p1: ["draft", "publish"], p2: ["draft", "publish"] },
    createdAt: 1,
    ...patch,
  }) as unknown as SocialAccount;
const accounts = [
  account("x1", "x"),
  account("x2", "x"),
  account("x3", "x", { xApiProduct: undefined }),
  account("ig", "instagram"),
];
const snapshot = {
  accounts,
  jobs: [],
  campaigns: [],
  profiles: [],
  capabilities: Object.fromEntries(
    accounts.map(({ id }) => [
      id,
      ["publish", "media"].map((operation) => ({
        operation,
        status: "available",
        reason: "",
        reasonCode: "api.ready",
        scopes: [],
      })),
    ]),
  ),
} as unknown as SocialSnapshot;

function Harness({ initial, projectId }: { initial: ContentDraft; projectId: string }) {
  const [value, setValue] = useState(initial);
  const [channel, setChannel] = useState<string>();
  const [client] = useState(() => ({ request }) as unknown as SocialClient);
  draft = value;
  setDraft = setValue;
  const selected = accounts.filter(({ id }) => value.accountIds.includes(id));
  return createElement(
    "div",
    null,
    createElement(ContentEditorFields, {
      client,
      editor: { claimExisting, releaseCurrent: vi.fn() } as unknown as SocialMediaEditor,
      snapshot,
      projectId,
      draft: value,
      onDraft: setValue,
      channel,
      onChannel: setChannel,
      aiStopped: false,
      creators: {},
      boards: {},
      onNavigate: vi.fn(),
    }),
    createElement(EditorAdvanced, { draft: value, onDraft: setValue, disabled: false }),
    createElement(PlatformPreviews, {
      client,
      accounts: selected,
      channel,
      draft: value,
      problems: [],
    }),
  );
}

/** Settles the mocked Host answers, whose results React Query delivers on its own timers. */
async function flush() {
  await act(async () => {
    for (let turn = 0; turn < 4; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  });
}
async function render(patch: Partial<ContentDraft> = {}, projectId = "p1") {
  act(() =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(Harness, { initial: { ...emptyDraft(), ...patch }, projectId }),
      ),
    ),
  );
  await flush();
}
const body = () => document.body.textContent ?? "";
const button = (label: string) =>
  [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.textContent?.trim() === label || item.getAttribute("aria-label") === label,
  );
const tab = (name: string) =>
  [...element.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((item) =>
    item.textContent?.includes(name),
  );
const field = (label: string) => {
  const id = [...document.body.querySelectorAll("label")].find(
    (item) => item.textContent?.trim() === label,
  )?.htmlFor;
  return document.getElementById(id ?? "") as HTMLTextAreaElement | HTMLInputElement;
};
async function click(target: HTMLElement | undefined) {
  expect(target).toBeDefined();
  act(() => target!.click());
  await flush();
}
async function type(target: HTMLTextAreaElement | HTMLInputElement, value: string) {
  const prototype =
    target instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  act(() => {
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(target, value);
    target.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await flush();
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  handlers = { "sets.list": () => [], "signatures.list": () => [] };
  request.mockClear();
  claimExisting.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  element.remove();
  vi.unstubAllGlobals();
});

describe("text per channel", () => {
  it("detaches one channel, keeps it apart from shared edits, and asks before dropping it", async () => {
    await render({ text: "Shared", accountIds: ["x1", "x2"] });
    await click(tab("Studio x2"));
    expect((field("Post") as HTMLTextAreaElement).readOnly).toBe(true);
    await click(button("Edit for this channel"));
    await type(field("Post"), "Only x2");
    expect(element.querySelectorAll("article.content-preview")).toHaveLength(1);
    expect(element.querySelector("article.content-preview")?.textContent).toContain("Only x2");
    await click(tab("All channels"));
    await type(field("Post"), "Shared again");
    expect(draft).toMatchObject({ text: "Shared again", overrides: { x2: { text: "Only x2" } } });
    const previews = [...element.querySelectorAll("article.content-preview")];
    expect(previews.map((item) => item.textContent)).toEqual([
      expect.stringContaining("Shared again"),
      expect.stringContaining("Only x2"),
    ]);

    await click(tab("Studio x2"));
    await click(button("Use shared text"));
    expect(draft.overrides).toEqual({ x2: { text: "Only x2" } });
    const dialog = document.body.querySelector('[role="alertdialog"], [role="dialog"]')!;
    await click(
      [...dialog.querySelectorAll("button")].find((item) => item.textContent === "Use shared text"),
    );
    expect(draft.overrides).toEqual({});
  });

  it("keeps media that was attached while the question was open", async () => {
    await render({
      text: "Shared",
      accountIds: ["x1", "x2"],
      overrides: { x2: { text: "Only x2" } },
    });
    await click(tab("Studio x2"));
    await click(button("Use shared text"));
    const media = [
      { localId: "a", name: "a.png", media: { kind: "image" as const, uploadId: "a" } },
    ];
    act(() => setDraft((current) => ({ ...current, media })));
    const dialog = document.body.querySelector('[role="alertdialog"], [role="dialog"]')!;
    await click(
      [...dialog.querySelectorAll("button")].find((item) => item.textContent === "Use shared text"),
    );
    expect(draft).toMatchObject({ overrides: {}, media });
  });

  it("warns that the own text of an Instagram Story is not saved", async () => {
    const warning = "The text written for Studio ig is not saved";
    const story = { ig: { instagram: { format: "story" as const } } };
    const own = { overrides: { ig: { text: "Only here" } }, platform: story };
    await render({ text: "Shared", accountIds: ["x1", "ig"], ...own });
    expect(body()).toContain(warning);
    await click(tab("Studio ig"));
    expect(body()).toContain(warning);
    act(() => setDraft((current) => ({ ...current, platform: {} })));
    expect(body()).not.toContain(warning);
    expect((field("Post") as HTMLTextAreaElement).value).toBe("Only here");
  });
});

describe("AI adaptation", () => {
  it("shows each suggestion and failure, and only an accepted one becomes the channel's text", async () => {
    handlers["campaigns.adapt"] = () => ({
      variants: [{ accountId: "x1", text: "Short for x1" }],
      failed: [{ accountId: "x2", reason: "Model refused" }],
    });
    await render({ text: "Shared", accountIds: ["x1", "x2"] });
    await click(button("Adapt for each channel"));
    expect(request).toHaveBeenCalledWith("campaigns.adapt", {
      projectId: "p1",
      accountIds: ["x1", "x2"],
      text: "Shared",
    });
    expect(body()).toContain("X · Studio x2: AI could not adapt the text.");
    expect(draft.overrides).toEqual({});
    await click(button("Use this text"));
    expect(draft).toMatchObject({ text: "Shared", overrides: { x1: { text: "Short for x1" } } });
  });

  it("drops an answer that arrives after the text changed", async () => {
    let answer!: (value: unknown) => void;
    handlers["campaigns.adapt"] = () => new Promise((resolve) => (answer = resolve));
    await render({ text: "Before", accountIds: ["x1"] });
    await click(button("Adapt for each channel"));
    await type(field("Post"), "After");
    answer({ variants: [{ accountId: "x1", text: "Stale" }], failed: [] });
    await flush();
    expect(body()).not.toContain("Stale");
    expect(body()).toContain("The post changed, so the suggestions were dropped.");
    expect(button("Use this text")).toBeUndefined();
  });
});

describe("first comment", () => {
  it("names the accounts that get none and shows it in the previews of the others", async () => {
    await render({ text: "Shared", accountIds: ["x1", "x3"] });
    await type(field("First comment"), "Link in bio");
    expect(draft.firstComment).toBe("Link in bio");
    const [paid, free] = [...element.querySelectorAll("article.content-preview")];
    expect(paid!.textContent).toContain("Link in bio");
    expect(free!.textContent).not.toContain("Link in bio");
    expect(body()).toContain("Not added on X · Studio x3: Enable a paid X API product");
  });
});

describe("open slots", () => {
  const at = [
    new Date(2099, 0, 5, 9).getTime(),
    new Date(2099, 0, 5, 13).getTime(),
    new Date(2099, 0, 5, 18).getTime(),
  ];
  const slots = () => [
    ...element.querySelectorAll<HTMLButtonElement>('[aria-label="Next open slots"] button'),
  ];

  it("offers the Host's next times and says whose they are when the accounts share none", async () => {
    handlers["slots.next"] = () => ({ slots: at.map((time) => ({ at: time, shared: false })) });
    await render({ when: "later", accountIds: ["x1", "x2"] });
    expect(request).toHaveBeenCalledWith("slots.next", { accountIds: ["x1", "x2"], count: 3 });
    await vi.waitFor(() => expect(slots()).toHaveLength(3));
    expect(body()).toContain("these are the times of Studio x1");
    await click(slots()[1]);
    expect(draft.scheduledAt).toBe("2099-01-05T13:00");
  });

  it("asks again for the slots every time they are shown, because the last one may be taken", async () => {
    let free = at;
    handlers["slots.next"] = () => ({ slots: free.map((time) => ({ at: time, shared: true })) });
    await render({ when: "later", accountIds: ["x1"] });
    await vi.waitFor(() => expect(slots()).toHaveLength(3));
    act(() => setDraft((current) => ({ ...current, when: "now" })));
    await flush();
    free = at.slice(1);
    act(() => setDraft((current) => ({ ...current, when: "later" })));
    await flush();
    await vi.waitFor(() => expect(slots()).toHaveLength(2));
  });

  it("keeps the rest of the editor working on a Host without posting times", async () => {
    await render({ text: "Shared", when: "later", accountIds: ["x1"] });
    await vi.waitFor(() => expect(body()).toContain("Could not load the next open slots."));
    await type(field("Post"), "Still editable");
    expect(draft.text).toBe("Still editable");
  });
});

describe("sets and signatures", () => {
  const set: PostSet = {
    id: "s1",
    name: "Launch set",
    accountIds: ["x2", "gone"],
    platform: { x2: { x: { communityId: "42" } } },
    createdAt: 1,
    updatedAt: 1,
  };
  const signature: PostSignature = {
    id: "g1",
    name: "Team",
    text: "- The team",
    autoAdd: true,
    createdAt: 1,
    updatedAt: 1,
  };

  it("applies the accounts and options of a set, keeps the text and reports a missing account", async () => {
    handlers["sets.list"] = () => [set];
    await render({ text: "Typed", accountIds: ["x1"], overrides: { x1: { text: "Mine" } } });
    await chooseSelect(selectTrigger(element, "Account set"), "Launch set");
    expect(draft).toMatchObject({
      text: "Typed",
      overrides: { x1: { text: "Mine" } },
      accountIds: ["x2"],
      platform: { x2: { x: { communityId: "42" } } },
    });
    expect(body()).toContain("Accounts of this set that are no longer available: 1");
  });

  it("saves the chosen accounts under a name", async () => {
    handlers["sets.save"] = (input) => ({ ...set, ...input, id: "s2" });
    await render({ text: "Typed", accountIds: ["x1"] });
    await click(button("Save as set"));
    await type(field("Set name"), "Daily");
    await click(button("Save"));
    expect(request).toHaveBeenCalledWith("sets.save", {
      name: "Daily",
      accountIds: ["x1"],
      platform: {},
      projectId: "p1",
    });
  });

  it("adds an automatic signature to a new post once and leaves a saved post alone", async () => {
    handlers["signatures.list"] = () => [signature];
    await render({ text: "Hello" });
    expect(draft.text).toBe("Hello\n\n- The team");
    await chooseSelect(selectTrigger(element, "Signature"), "None");
    await flush();
    expect(draft.text).toBe("Hello");

    act(() => root.unmount());
    root = createRoot(element);
    await render({ text: "Saved", campaignId: "c1" });
    expect(draft.text).toBe("Saved");
    await chooseSelect(selectTrigger(element, "Signature"), "Team");
    expect(draft.text).toBe("Saved\n\n- The team");
  });

  it("replaces the present signature with the one of the set", async () => {
    const brand = { ...signature, id: "g2", name: "Brand", text: "- The brand", autoAdd: false };
    handlers["signatures.list"] = () => [signature, brand];
    handlers["sets.list"] = () => [{ ...set, signatureId: "g2" }];
    await render({ text: "Hello" });
    expect(draft.text).toBe("Hello\n\n- The team");
    await chooseSelect(selectTrigger(element, "Account set"), "Launch set");
    expect(draft.text).toBe("Hello\n\n- The brand");
  });
});

describe("media library", () => {
  it("attaches a saved file under its own claim and adds an attached file to the library", async () => {
    handlers["library.list"] = () => ({
      items: [
        {
          id: "l1",
          name: "Clip",
          media: { kind: "video", uploadId: "u1" },
          source: "clip",
          tags: [],
          createdAt: 1,
          durationSeconds: 12,
        },
      ],
    });
    handlers["library.add"] = () => ({});
    await render({
      accountIds: ["x1"],
      media: [{ localId: "a", name: "a.png", media: { kind: "image", uploadId: "a" } }],
    });
    await click(button("Library"));
    await flush();
    await click(button("Attach Clip"));
    expect(claimExisting).toHaveBeenCalledWith("u1");
    expect(draft.media[1]).toMatchObject({
      media: { kind: "video", uploadId: "u1" },
      probe: { durationSeconds: 12 },
    });
    await click(button("Done"));
    await click(button("Add a.png to library"));
    expect(request).toHaveBeenCalledWith("library.add", {
      name: "a.png",
      media: { kind: "image", uploadId: "a" },
      source: "upload",
      projectId: "p1",
    });
  });

  it("attaches one file at a time", async () => {
    let finish!: () => void;
    claimExisting.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    handlers["library.list"] = () => ({
      items: ["u1", "u2"].map((id) => ({
        id,
        name: id,
        media: { kind: "image", uploadId: id },
        source: "upload",
        tags: [],
        createdAt: 1,
      })),
    });
    await render({ accountIds: ["x1"] });
    await click(button("Library"));
    await click(button("Attach u1"));
    const off = () => button("Attach u2")!.getAttribute("aria-disabled") === "true";
    expect(off()).toBe(true);
    await click(button("Attach u2"));
    expect(claimExisting).toHaveBeenCalledTimes(1);
    finish();
    await flush();
    expect(off()).toBe(false);
    expect(draft.media.map((item) => item.localId)).toEqual(["u1"]);
  });
});

describe("repeat", () => {
  it("offers a preset with its next three dates and keeps the gaps for Custom", async () => {
    await render({ when: "later", scheduledAt: "2099-01-05T14:30" });
    await click(
      [...element.querySelectorAll<HTMLElement>("button, summary")].find((item) =>
        item.textContent?.includes("More options"),
      ),
    );
    await chooseSelect(selectTrigger(element, "Repeat"), "Every week");
    expect(draft.repeat.every).toBe("week");
    expect(body()).toMatch(/Next posts: .*5.*12.*19/);
    expect(body()).not.toContain("Shortest gap (minutes)");
    await chooseSelect(selectTrigger(element, "Repeat"), "Custom");
    expect(body()).toContain("Shortest gap (minutes)");
    expect(body()).not.toContain("Next posts:");
  });
});
