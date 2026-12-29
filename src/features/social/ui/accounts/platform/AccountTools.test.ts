// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SocialAccount, SocialSnapshot } from "../../../model/social";
import type { SocialClient } from "../../../model/socialClient";
import { AccountTools, hasAccountTools } from "./AccountTools";

const page = {
  id: "a",
  executorId: "here",
  connected: true,
  accountType: "page",
  platform: "facebook",
  connection: "browser",
  name: "Studio",
  accessApproved: true,
  platformId: "1",
  grants: {},
} as unknown as SocialAccount;
const snapshot = { executorId: "here", capabilities: {} } as unknown as SocialSnapshot;
let root: Root;
let element: HTMLDivElement;
let cache: QueryClient;
const client = {
  request: vi.fn(async () => []),
  browserProfileRead: vi.fn(async () => ({ name: "Studio", website: "", bio: "" })),
} as unknown as SocialClient;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => {
  act(() => root.unmount());
  cache.clear();
  element.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function show(
  account: SocialAccount,
  host = client,
  youtubeSection?: "videos",
  onNavigate?: () => void,
) {
  await act(async () =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: cache },
        createElement(AccountTools, {
          client: host,
          account,
          snapshot,
          projects: [],
          hostOnline: true,
          onChanged: vi.fn(),
          youtubeSection,
          onNavigate,
        }),
      ),
    ),
  );
}
function button(label: string) {
  const found = [...element.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === label && !b.closest('[hidden], [style*="display: none"]'),
  );
  if (!found) throw Error("No button: " + label);
  return found;
}
const press = async (label: string) => act(async () => button(label).click());
function type(input: HTMLInputElement, text: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("keeps drafts through Back, restores focus and resets across computers", async () => {
  await show(page);
  expect(element.textContent).not.toContain("Messages and followers");
  const row = button("Edit profile");
  await press("Edit profile");
  type(element.querySelector("input")!, "New studio");
  await press("Back");
  expect(document.activeElement).toBe(row);
  await press("Edit profile");
  expect(element.querySelector("input")!.value).toBe("New studio");
  await show(page, { ...client });
  await press("Edit profile");
  expect(element.querySelector("input")!.value).toBe("");
  expect(client.request).not.toHaveBeenCalled();
});
it("opens Videos directly and exposes quota separately for API accounts", async () => {
  await show({ ...page, platform: "youtube", connection: "oauth" }, client, "videos");
  expect(element.querySelector(".social-tool-head")?.textContent).toContain("Videos");
  await press("Back");
  expect(button("Quota usage")).toBeTruthy();
  expect(button("Playlists")).toBeTruthy();
  expect(element.textContent).not.toContain("Community posts");
});
it("sends results navigation once with the selected account", async () => {
  const navigate = vi.fn();
  await show(
    { ...page, platform: "linkedin", connection: "oauth", accountType: "organization" },
    client,
    undefined,
    navigate,
  );
  await press("Analytics");
  expect(navigate).toHaveBeenCalledWith("posts", { view: "results", accountId: "a" });
  expect(client.request).not.toHaveBeenCalled();
});
it("keeps Instagram browser edits until explicit discard", async () => {
  await show({ ...page, platform: "instagram" });
  expect(element.textContent).not.toContain("New message");
  await press("Edit profile");
  await press("Read Instagram profile");
  type(element.querySelector("input")!, "New studio");
  await press("Back");
  await press("Edit profile");
  expect(element.querySelector("input")!.value).toBe("New studio");
  await press("Discard changes");
  expect(element.querySelector("input")!.value).toBe("Studio");
});
it("groups Instagram browser actions separately from saving a profile draft", async () => {
  const browserWorkflowBegin = vi.fn(async () => ({ status: "awaiting_owner" }));
  const host = { ...client, browserWorkflowBegin } as unknown as SocialClient;
  await show({ ...page, platform: "instagram" }, host);
  await press("Edit profile");
  await press("Read Instagram profile");
  type(element.querySelector("input")!, "New studio");
  const settings = "Open Instagram profile settings";
  const professional = "Switch to professional account";
  const group = button(settings).closest("fieldset");
  expect(group?.querySelector("legend")?.textContent).toBe("Instagram in browser");
  expect(group?.contains(button(professional))).toBe(true);
  expect(group?.contains(button("Save Instagram profile"))).toBe(false);
  await press(settings);
  await press(professional);
  expect(browserWorkflowBegin.mock.calls).toEqual([
    ["a", "instagram-profile"],
    ["a", "instagram-professional"],
  ]);
  expect(element.querySelector("input")!.value).toBe("New studio");
});
it("separates review, message history and creation from TikTok moderation", async () => {
  await show({ ...page, platform: "tiktok" });
  for (const label of [
    "TikTok changes",
    "Direct messages",
    "New message",
    "Manage comments",
    "Manage posts",
    "Follow or unfollow",
    "Reply to LIVE comment",
  ])
    expect(button(label)).toBeTruthy();
  expect(client.request).not.toHaveBeenCalled();
  await press("Manage posts");
  expect(button("Queue for review")).toBeTruthy();
  expect(client.request).not.toHaveBeenCalledWith("tiktok.changes.list", expect.anything());
  await press("Back");
  await press("TikTok changes");
  expect(client.request).toHaveBeenCalledWith("tiktok.changes.list", { accountId: "a" });
  expect(() => button("Queue for review")).toThrow();
});
it("honours local browser and delete capability gates", () => {
  expect(hasAccountTools({ ...page, executorId: "other" }, snapshot, true)).toBe(false);
  expect(
    hasAccountTools({ ...page, platform: "reddit", accessApproved: false }, snapshot, true),
  ).toBe(false);
  expect(hasAccountTools({ ...page, platform: "reddit" }, snapshot, true)).toBe(true);
  expect(
    hasAccountTools(
      { ...page, platform: "telegram", accountType: "channel", connection: "token" },
      snapshot,
      true,
    ),
  ).toBe(false);
  expect(
    hasAccountTools({ ...page, platform: "instagram", connection: "oauth" }, snapshot, true),
  ).toBe(false);
});
it("keeps the selected Community post text editable and clears its target", async () => {
  const row = { id: "post-id", text: "Demo release", status: "published" };
  const host = { request: vi.fn(async () => ({ items: [row] })) } as unknown as SocialClient;
  await show({ ...page, platform: "youtube" }, host);
  await press("Community posts");
  await press("Load");
  await vi.waitFor(async () => {
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    });
    expect(element.textContent).toContain("Demo release");
  });
  const target = [...element.querySelectorAll("button")].find((node) =>
    node.textContent?.includes("Demo release"),
  );
  expect(target).toBeTruthy();
  await act(async () => target?.click());
  expect(element.querySelector("textarea")?.value).toBe("Demo release");
  await press("Clear");
  expect(element.querySelector("textarea")?.value).toBe("");
});

it("separates all X handoffs from paid actions and Enterprise analytics", async () => {
  const x = { ...page, platform: "x" as const };
  await show({ ...x, connected: false });
  expect(element.querySelectorAll(".social-tool-list button")).toHaveLength(12);
  expect(button("Spaces help")).toBeTruthy();
  await show(x);
  expect(button("Manage posts")).toBeTruthy();
  expect(() => button("Manage accounts by ID")).toThrow();
  await show({ ...x, connection: "oauth", xApiProduct: "pay-per-use" });
  expect(button("Manage accounts by ID")).toBeTruthy();
  expect(button("Spaces")).toBeTruthy();
  expect(() => button("Analytics")).toThrow();
  await show({ ...x, connection: "oauth", xApiProduct: "enterprise" });
  expect(button("Analytics")).toBeTruthy();
  expect(client.request).not.toHaveBeenCalled();
});

it("keeps uncertain TikTok changes inspectable without another apply", async () => {
  const host = {
    request: vi.fn(async () => [
      {
        id: "review",
        state: "unknown",
        at: 10000,
        change: { kind: "privacy.update", patch: { privateAccount: true } },
      },
    ]),
  } as unknown as SocialClient;
  await show({ ...page, platform: "tiktok" }, host);
  await press("TikTok changes");
  await vi.waitFor(async () => {
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    });
    expect(element.textContent).toContain("Check TikTok");
  });
  expect(element.textContent).toContain("Private account");
  expect(button("Dismiss")).toBeTruthy();
  expect(() => button("Review and apply")).toThrow();
  expect(host.request).toHaveBeenCalledTimes(1);
});

it("does not show a late profile read in a different Instagram account", async () => {
  let resolve!: (profile: { name: string }) => void;
  const host = {
    browserProfileRead: () =>
      new Promise<{ name: string }>((done) => {
        resolve = done;
      }),
  } as unknown as SocialClient;
  await show({ ...page, platform: "instagram" }, host);
  await press("Edit profile");
  await press("Read Instagram profile");
  await show({ ...page, id: "b", platform: "instagram", platformId: "2" }, host);
  await press("Edit profile");
  await act(async () => resolve({ name: "First profile" }));
  expect(element.querySelector("input")).toBeNull();
  expect(button("Read Instagram profile")).toBeTruthy();
});
