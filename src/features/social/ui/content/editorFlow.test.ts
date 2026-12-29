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
import { ContentEditor } from "./ContentEditor";
import { emptyDraft, type ContentDraft } from "./contentDraft";

// The whole editor on a fake Host: what the owner clicks and what the draft then holds.
let element: HTMLDivElement;
let root: Root;
let draft: ContentDraft;
let setDraft: Dispatch<SetStateAction<ContentDraft>>;
let handlers: Record<string, (input: Record<string, unknown>) => unknown>;
const onNavigate = vi.fn();
const onRefresh = vi.fn(async () => undefined);
const request = vi.fn(async (action: string, input: Record<string, unknown> = {}) => {
  if (!handlers[action]) throw new Error("Unsupported social operation.");
  return handlers[action](input);
});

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
    grants: { p1: ["draft", "publish"] },
    createdAt: 1,
    ...patch,
  }) as unknown as SocialAccount;
const accounts = [
  account("x1", "x"),
  account("x2", "x"),
  account("x3", "x", { xApiProduct: undefined }),
  account("ig", "instagram"),
  account("yt", "youtube"),
  account("fb", "facebook", { accountType: "page" }),
  account("li", "linkedin", { grants: { p1: ["read"] } }),
];
const snapshot = {
  accounts,
  jobs: [],
  campaigns: [],
  profiles: [],
  sendingEnabled: true,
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

function Harness({ initial }: { initial: ContentDraft }) {
  const [value, setValue] = useState(initial);
  const [client] = useState(() => ({ request }) as unknown as SocialClient);
  draft = value;
  setDraft = setValue;
  return createElement(ContentEditor, {
    client,
    editor: {} as SocialMediaEditor,
    snapshot,
    projectId: "p1",
    shell: { hostOnline: true, unreachable: false, aiStopped: false },
    draft: value,
    onDraft: setValue,
    onRefresh,
    onSaved: vi.fn(),
    onDone: vi.fn(),
    onClose: vi.fn(),
    onNavigate,
  });
}

/** Settles the fake Host's answers, which React Query delivers on its own timers, and one frame. */
async function flush() {
  await act(async () => {
    for (let turn = 0; turn < 4; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });
}
async function render(patch: Partial<ContentDraft> = {}) {
  act(() =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(Harness, { initial: { ...emptyDraft(), ...patch } }),
      ),
    ),
  );
  await flush();
}
const body = () => document.body.textContent ?? "";
const named = <T extends HTMLElement = HTMLElement>(selector: string, label: string) =>
  [...document.body.querySelectorAll<T>(selector)].find(
    (item) => item.textContent?.trim() === label || item.getAttribute("aria-label") === label,
  );
const button = (label: string) => named<HTMLButtonElement>("button", label);
const item = (label: string) => named('[role="menuitem"], [role="menuitemradio"]', label);
const radio = (label: string) =>
  named("label", label)?.querySelector<HTMLInputElement>('input[type="radio"]') ?? undefined;
const tab = (name: string) =>
  [...document.body.querySelectorAll<HTMLElement>('[role="tab"]')].find((node) =>
    node.textContent?.includes(name),
  );
const field = (label: string) => {
  const id = [...document.body.querySelectorAll("label")].find(
    (node) => node.textContent?.trim().replace(/\*$/, "").trim() === label,
  )?.htmlFor;
  return (id ? document.getElementById(id) : named("textarea, input", label)) as
    | HTMLTextAreaElement
    | HTMLInputElement;
};
const previews = () => [...document.body.querySelectorAll("article.content-preview")];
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
const add = async (label: string) => {
  await click(button("Add"));
  await click(item(label));
};
const adapt = async () => {
  await click(button("AI"));
  await click(item("Adapt for each account"));
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  handlers = { "sets.list": () => [], "signatures.list": () => [] };
  request.mockClear();
  onNavigate.mockClear();
  onRefresh.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  element.remove();
  vi.unstubAllGlobals();
});

describe("choosing accounts", () => {
  it("adds and removes accounts, and leads from a closed one to its page", async () => {
    await render();
    await click(button("Choose accounts"));
    const box = (name: string) =>
      [...document.body.querySelectorAll("label")]
        .find((node) => node.textContent?.includes(name))!
        .querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await click(box("Studio x1"));
    await click(box("Studio x2"));
    await click(box("Studio x1"));
    expect(draft.accountIds).toEqual(["x2"]);
    expect(box("Studio li").disabled).toBe(true);
    expect(body()).toContain("No access to this project");
    await click(button("Open Studio li"));
    expect(onNavigate).toHaveBeenCalledWith("accounts", { accountId: "li" });
  });

  it("shows a chosen account that is gone, so it can be removed", async () => {
    await render({ accountIds: ["x1", "gone"] });
    await click(button("Accounts"));
    const gone = [...document.body.querySelectorAll("label")].find((node) =>
      node.textContent?.includes("Account no longer available"),
    );
    await click(gone!.querySelector("input")!);
    expect(draft.accountIds).toEqual(["x1"]);
  });
});

describe("from a reason to its answer", () => {
  it("opens the account's tab and puts the keyboard on the missing answer", async () => {
    await render({
      text: "Hello",
      accountIds: ["x1", "yt"],
      media: [{ localId: "v", name: "v.mp4", media: { kind: "video", uploadId: "v" } }],
    });
    expect(body()).toContain("Needs: Privacy, Made for kids");
    await click(button("Show"));
    expect(tab("Studio yt")!.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement?.getAttribute("aria-label")).toMatch(/^Privacy/);
    await chooseSelect(selectTrigger(document.body, "Privacy"), "Public");
    await flush();
    await click(button("Show"));
    expect(document.activeElement).toBe(radio("Yes"));
    await click(radio("No"));
    expect(draft.platform.yt?.youtube).toMatchObject({ privacy: "public", madeForKids: false });
    expect(body()).not.toContain("Needs:");
  });

  it("opens the account choice when no account is chosen", async () => {
    await render({ text: "Hello" });
    await click(button("Show"));
    expect(named('[role="dialog"]', "Accounts")).toBeDefined();
  });
});

describe("text per account", () => {
  it("detaches one account, keeps it apart from shared edits, and asks before dropping it", async () => {
    await render({ text: "Shared", accountIds: ["x1", "x2"] });
    await click(tab("Studio x2"));
    expect((field("Post") as HTMLTextAreaElement).readOnly).toBe(true);
    await click(button("Write its own text"));
    await type(field("Post"), "Only x2");
    expect(previews().map((node) => node.textContent)).toEqual([
      expect.stringContaining("Only x2"),
    ]);
    await click(tab("All"));
    await type(field("Post"), "Shared again");
    expect(draft).toMatchObject({ text: "Shared again", overrides: { x2: { text: "Only x2" } } });
    expect(previews().map((node) => node.textContent)).toEqual([
      expect.stringContaining("Shared again"),
      expect.stringContaining("Only x2"),
    ]);

    await click(tab("Studio x2"));
    await click(button("Use shared text"));
    expect(draft.overrides).toEqual({ x2: { text: "Only x2" } });
    // Media attached while the question is open must survive the answer.
    const media = [
      { localId: "a", name: "a.png", media: { kind: "image" as const, uploadId: "a" } },
    ];
    act(() => setDraft((current) => ({ ...current, media })));
    const dialog = [...document.body.querySelectorAll('[role="alertdialog"], [role="dialog"]')].at(
      -1,
    )!;
    await click(
      [...dialog.querySelectorAll("button")].find((node) => node.textContent === "Use shared text"),
    );
    expect(draft).toMatchObject({ overrides: {}, media });
  });

  it("warns that the own text of an Instagram Story is not saved", async () => {
    const warning = "The text written for Studio ig is not saved";
    await render({
      text: "Shared",
      accountIds: ["x1", "ig"],
      overrides: { ig: { text: "Only here" } },
      platform: { ig: { instagram: { format: "story" } } },
    });
    expect(body()).toContain(warning);
    await click(tab("Studio ig"));
    expect(body()).toContain(warning);
    act(() => setDraft((current) => ({ ...current, platform: {} })));
    expect(body()).not.toContain(warning);
    expect(field("Post").value).toBe("Only here");
  });
});

describe("AI adaptation", () => {
  it("puts each suggestion on its account's card, and only an accepted one changes the post", async () => {
    handlers["campaigns.adapt"] = () => ({
      variants: [{ accountId: "x1", text: "Short for x1" }],
      failed: [{ accountId: "x2", reason: "Model refused" }],
    });
    await render({ text: "Shared", accountIds: ["x1", "x2"] });
    await adapt();
    expect(request).toHaveBeenCalledWith("campaigns.adapt", {
      projectId: "p1",
      accountIds: ["x1", "x2"],
      text: "Shared",
    });
    const [first, second] = previews();
    expect(first!.textContent).toContain("Short for x1");
    expect(second!.textContent).toContain("AI could not adapt the text.");
    expect(draft.overrides).toEqual({});
    await click(button("Use"));
    expect(draft).toMatchObject({ text: "Shared", overrides: { x1: { text: "Short for x1" } } });
  });

  it("drops an answer that arrives after the text changed", async () => {
    let answer!: (value: unknown) => void;
    handlers["campaigns.adapt"] = () => new Promise((resolve) => (answer = resolve));
    await render({ text: "Before", accountIds: ["x1"] });
    await adapt();
    await type(field("Post"), "After");
    answer({ variants: [{ accountId: "x1", text: "Stale" }], failed: [] });
    await flush();
    expect(body()).not.toContain("Stale");
    expect(body()).toContain("The post changed, so the suggestions were dropped.");
  });
});

it("adds a first comment on request and names the accounts that get none", async () => {
  await render({ text: "Shared", accountIds: ["x1", "x3"] });
  await add("First comment");
  await type(field("First comment"), "Link in bio");
  expect(draft.firstComment).toBe("Link in bio");
  const [paid, free] = previews();
  expect(paid!.textContent).toContain("Link in bio");
  expect(free!.textContent).not.toContain("Link in bio");
  expect(body()).toContain("Not added on X, Studio x3: Enable a paid X API product");
  await click(button("Remove first comment"));
  expect(draft.firstComment).toBe("");
});

describe("the time", () => {
  const at = [9, 13, 18].map((hour) => new Date(2099, 0, 5, hour).getTime());
  const slots = () => [
    ...document.body.querySelectorAll<HTMLButtonElement>('[aria-label="Next open slots"] button'),
  ];

  it("proposes the first open slot, offers the next ones and says whose they are", async () => {
    handlers["slots.next"] = () => ({ slots: at.map((time) => ({ at: time, shared: false })) });
    await render({ text: "Hi", accountIds: ["x1", "x2"] });
    await click(radio("Later"));
    await vi.waitFor(() => expect(slots()).toHaveLength(3));
    expect(draft.scheduledAt).toBe("2099-01-05T09:00");
    expect(body()).toContain("these are the times of Studio x1");
    await click(slots()[1]);
    expect(draft.scheduledAt).toBe("2099-01-05T13:00");
  });

  it("asks again each time, because the last slot may be taken", async () => {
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

  it("says that no time is chosen, and keeps working on a Host without posting times", async () => {
    await render({ text: "Shared", accountIds: ["x1"] });
    await click(radio("Later"));
    await vi.waitFor(() => expect(body()).toContain("Could not load the next open slots."));
    expect(previews()[0]!.textContent).toContain("No time chosen");
    expect(body()).not.toContain("Invalid Date");
    await type(field("Post"), "Still editable");
    expect(draft.text).toBe("Still editable");
  });
});

describe("a repeating post", () => {
  it("shows its next three dates, and the gaps only for Custom", async () => {
    await render({
      text: "Hi",
      accountIds: ["fb"],
      when: "later",
      scheduledAt: "2099-01-05T14:30",
    });
    await click(radio("Repeat"));
    expect(draft.repeat.every).toBe("week");
    expect(draft.scheduledAt).toBe("2099-01-05T14:30");
    expect(body()).toMatch(/Next posts: .*5.*12.*19/);
    expect(body()).not.toContain("Shortest gap (minutes)");
    await chooseSelect(selectTrigger(document.body, "How often"), "Custom");
    expect(body()).toContain("Shortest gap (minutes)");
    expect(body()).not.toContain("Next posts:");
    await click(radio("Now"));
    expect(draft.repeat.every).toBe("off");
  });

  it("stays one while it is edited", async () => {
    await render({
      text: "Hi",
      accountIds: ["fb"],
      program: { id: "program", revision: 2 },
      repeat: { every: "day", minMinutes: 60, maxMinutes: 60, totalPosts: 3 },
    });
    expect(body()).toContain("Edit repeating post");
    expect(radio("Now")).toBeUndefined();
  });

  it("says that every post was sent, and leads to the number of posts", async () => {
    await render({
      text: "Hi",
      accountIds: ["fb"],
      projectIds: ["p1"],
      program: { id: "program", revision: 2, sent: 3 },
      repeat: { every: "day", minMinutes: 60, maxMinutes: 60, totalPosts: 3 },
    });
    const reason = "All 3 posts were sent. Raise the number of posts to continue.";
    expect(body()).toContain(reason);
    expect(button("Save turned off")!.disabled).toBe(true);
    expect(button("Save and turn on")!.disabled).toBe(true);
    await click(button("Show"));
    await vi.waitFor(() => expect(document.activeElement).toBe(field("Number of posts")));
    await type(field("Number of posts"), "4");
    expect(body()).not.toContain(reason);
    expect(button("Save turned off")!.disabled).toBe(false);
  });

  it("keeps the text and refreshes the accounts after an access change during review", async () => {
    const program = { id: "program", revision: 3, approval: { steps: [] } };
    const stored = {
      program,
      occurrences: [
        { id: "first", programRevision: 3, revision: 1, targets: [{ accountId: "li" }] },
      ],
    };
    handlers["programs.configure"] = () => program;
    for (const step of ["generate", "status", "pause", "edit", "approve"])
      handlers["programs." + step] = () => stored;
    handlers["rules.access"] = () => [
      { projectId: "p1", accountId: "li", add: ["draft", "publish"] },
    ];
    handlers["programs.activate"] = () => {
      throw new Error("RULE_ACCESS_CHANGED");
    };
    await render({
      text: "Original words",
      accountIds: ["li"],
      projectIds: ["p1"],
      repeat: { every: "day", minMinutes: 60, maxMinutes: 60, totalPosts: 3 },
    });
    await click(button("Save and turn on"));
    expect(body()).toContain("p1 may also use Studio li");
    expect(body()).toContain("The project keeps this access when the repeating post is off.");
    await click(button("Allow and turn on"));
    expect(onRefresh).toHaveBeenCalledOnce();
    expect(body()).toContain("The post or its access changed. Check the accounts and try again.");
    expect(draft.text).toBe("Original words");
    expect(draft.program).toMatchObject({ id: "program", revision: 3 });
    expect(button("Save and turn on")?.disabled).toBe(false);
  });

  it("saves an edit as a new version of the same post, turned off", async () => {
    const configure = vi.fn(() => ({ id: "program", revision: 3 }));
    handlers["programs.configure"] = configure;
    const stored = {
      program: { id: "program", revision: 3 },
      occurrences: [
        { id: "first", programRevision: 3, revision: 1, targets: [{ accountId: "fb" }] },
      ],
    };
    for (const step of ["generate", "status", "edit"]) handlers[`programs.${step}`] = () => stored;
    await render({
      text: "Hi",
      accountIds: ["fb"],
      projectIds: ["p1"],
      program: { id: "program", revision: 2 },
      repeat: { every: "day", minMinutes: 60, maxMinutes: 60, totalPosts: 3 },
    });
    act(() => setDraft((current) => ({ ...current, text: "Hi again" })));
    await click(button("Save turned off"));
    expect(configure).toHaveBeenCalledTimes(1);
    expect(configure).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "program",
        expectedRevision: 2,
        config: expect.objectContaining({
          brief: expect.objectContaining({ description: "Hi again" }),
        }),
      }),
    );
    const writes = request.mock.calls.map(([action]) => action);
    expect(writes).not.toContain("programs.activate");
    expect(writes.filter((action) => action === "programs.configure")).toHaveLength(1);
  });
});

describe("the reason beside Publish", () => {
  it.each([
    ["Studio Instagram", "Studio Instagram: "],
    ["Studio", "Instagram, Studio: "],
  ])("names the account %s once", async (name, expected) => {
    const instagram = accounts.find((item) => item.id === "ig")!;
    const before = instagram.name;
    instagram.name = name;
    try {
      await render({ text: "Hi", accountIds: ["ig"] });
      const reason = document.getElementById(
        button("Publish")!.getAttribute("aria-describedby")!,
      )!.textContent!;
      expect(reason.startsWith(expected)).toBe(true);
    } finally {
      instagram.name = before;
    }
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
  const sign = async (name: string) => {
    await click(button("Add"));
    await click(
      [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((node) =>
        node.textContent?.includes("Signature"),
      ),
    );
    await click(item(name));
  };

  it("applies the accounts and options of a set, keeps the text and reports a missing account", async () => {
    handlers["sets.list"] = () => [set];
    await render({ text: "Typed", accountIds: ["x1"], overrides: { x1: { text: "Mine" } } });
    await click(button("Accounts"));
    await click(button("Launch set"));
    expect(draft).toMatchObject({
      text: "Typed",
      overrides: { x1: { text: "Mine" } },
      accountIds: ["x2"],
      platform: { x2: { x: { communityId: "42" } } },
    });
    expect(button("Launch set")!.getAttribute("aria-pressed")).toBe("true");
    expect(body()).toContain("Accounts of this set that are no longer available: 1");
  });

  it("saves the chosen accounts under a name", async () => {
    handlers["sets.save"] = (input) => ({ ...set, ...input, id: "s2" });
    await render({ text: "Typed", accountIds: ["x1"] });
    await click(button("Accounts"));
    await click(button("Save this choice as a set…"));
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
    await sign("None");
    expect(draft.text).toBe("Hello");

    act(() => root.unmount());
    root = createRoot(element);
    await render({ text: "Saved", campaignId: "c1" });
    expect(draft.text).toBe("Saved");
    await sign("Team");
    expect(draft.text).toBe("Saved\n\n- The team");
  });

  it("replaces the present signature with the one of the set", async () => {
    const brand = { ...signature, id: "g2", name: "Brand", text: "- The brand", autoAdd: false };
    handlers["signatures.list"] = () => [signature, brand];
    handlers["sets.list"] = () => [{ ...set, signatureId: "g2" }];
    await render({ text: "Hello" });
    expect(draft.text).toBe("Hello\n\n- The team");
    await click(button("Choose accounts"));
    await click(button("Launch set"));
    expect(draft.text).toBe("Hello\n\n- The brand");
  });
});
