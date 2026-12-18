// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SocialAccount, SocialCampaign, SocialJob } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { PostInspector, type PostInspectorProps } from "./PostInspector";

const openExternal = vi.hoisted(() => vi.fn(async (_url: string) => undefined));
vi.mock("../../../../platform/tauri/openExternal", () => ({ openExternal }));

const confirmDialog = vi.hoisted(() => vi.fn(async () => true));
vi.mock("../../../../shared/ui/ConfirmDialog", () => ({
  useConfirm: () => ({ confirm: confirmDialog, dialog: null }),
}));

let element: HTMLDivElement;
let root: Root;

const now = new Date(2026, 10, 13, 12, 0).getTime();

const accounts = [
  { id: "x1", platform: "x", name: "@studio_x", connected: true, grants: { p1: ["publish"] } },
  {
    id: "ig1",
    platform: "instagram",
    name: "@studio_ig",
    connected: true,
    grants: { p1: ["publish"] },
  },
] as unknown as SocialAccount[];

const campaign: SocialCampaign = {
  id: "camp-42",
  name: "Autumn release",
  projectIds: ["p1"],
  revision: 4,
  paused: false,
  createdAt: now - 3_600_000,
  variants: [
    {
      accountId: "x1",
      text: "Hello X followers",
      link: "https://example.test/release",
      media: [{ kind: "image", url: "https://cdn.example.test/x-shot.png", alt: "Release hero" }],
      scheduledAt: now - 1_800_000,
      factIds: [],
    },
    {
      accountId: "ig1",
      text: "Hello Instagram community",
      media: [
        { kind: "image", url: "https://cdn.example.test/ig-1.png", alt: "Slide 1" },
        { kind: "image", url: "https://cdn.example.test/ig-2.png", alt: "Slide 2" },
      ],
      scheduledAt: now - 1_800_000,
      factIds: [],
    },
  ],
};

function makeJob(patch: Partial<SocialJob>): SocialJob {
  return {
    id: "j-x",
    operationId: "op-1",
    dedupeKey: "dk-1",
    accountId: "x1",
    projectIds: ["p1"],
    provider: "x",
    campaignId: "camp-42",
    kind: "publish",
    payload: { text: "Hello X followers", media: [] },
    status: "succeeded",
    scheduledAt: now - 1_800_000,
    dispatchedAt: now - 1_200_000,
    attempts: 1,
    createdAt: now - 2_400_000,
    actorId: "owner",
    ...patch,
  };
}

function renderInspector(patch: Partial<PostInspectorProps> = {}) {
  const request = vi.fn(async () => ({}));
  const props: PostInspectorProps = {
    client: { request } as unknown as SocialClient,
    campaign,
    jobs: [
      makeJob({
        id: "j-x",
        accountId: "x1",
        status: "succeeded",
        url: "https://x.com/studio_x/status/99",
        delivery: { status: "delivered", at: now - 1_000_000 },
      }),
      makeJob({
        id: "j-ig",
        accountId: "ig1",
        provider: "instagram",
        status: "failed",
        error: "Rate limit exceeded",
      }),
    ],
    accounts,
    projects: new Map([["p1", "Acme Studio"]]),
    shellState: { hostOnline: true, unreachable: false, aiStopped: false },
    canEditProject: true,
    onBack: vi.fn(),
    onEdit: vi.fn(),
    onChanged: vi.fn(),
    ...patch,
  };
  act(() => root.render(createElement(PostInspector, props)));
  return { props, request };
}

function buttonWith(label: string) {
  return [...element.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === label,
  );
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  openExternal.mockClear();
  confirmDialog.mockClear();
  confirmDialog.mockResolvedValue(true);
});

afterEach(() => {
  act(() => root.unmount());
  element.remove();
  vi.unstubAllGlobals();
});

describe("PostInspector", () => {
  it("switches channel tabs, shows previews, per-channel error and opens lightbox on thumbnail click", () => {
    renderInspector();
    expect(element.textContent).toContain("Autumn release");
    expect(element.textContent).toContain("Hello X followers");
    expect(element.textContent).not.toContain("Publishing failed for this channel.");

    // Switch to the Instagram channel tab.
    const igTab = [...element.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((tab) =>
      tab.textContent?.includes("@studio_ig"),
    );
    expect(igTab).toBeDefined();
    act(() => igTab!.click());
    expect(element.textContent).toContain("Hello Instagram community");
    expect(element.textContent).toContain("Publishing failed for this channel.");

    // Open ImageLightbox from thumbnail strip.
    const thumbButton = element.querySelector<HTMLButtonElement>('button[aria-label="Slide 1"]');
    expect(thumbButton).not.toBeNull();
    act(() => thumbButton!.click());
    expect(document.querySelector('[role="dialog"][aria-label*="Slide 1"]')).not.toBeNull();
  });

  it("displays delivery targets with external links, details and chronological history timeline", () => {
    renderInspector();
    expect(element.textContent).toContain("Targets & delivery");
    expect(element.textContent).toContain("delivered");
    expect(element.textContent).toContain("camp-42");
    expect(element.textContent).toContain("Acme Studio");
    expect(element.textContent).toContain("Post created");
    expect(element.textContent).toContain("Published");
    expect(element.textContent).toContain("Publishing failed");
    expect(element.textContent).toContain("Delivery status: delivered");

    const openPost = buttonWith("Open post");
    expect(openPost).toBeDefined();
    act(() => openPost!.click());
    expect(openExternal).toHaveBeenCalledWith("https://x.com/studio_x/status/99");
  });

  it("retries failed jobs and refreshes data", async () => {
    const { props, request } = renderInspector();
    const retry = buttonWith("Retry");
    expect(retry).toBeDefined();
    await act(async () => retry!.click());
    expect(request).toHaveBeenCalledWith("jobs.retry", { id: "j-ig" });
    expect(props.onChanged).toHaveBeenCalledTimes(1);
  });

  it("confirms and cancels queued jobs and supports Back and unlocked Edit post", async () => {
    const { props, request } = renderInspector({
      jobs: [makeJob({ id: "j-q", accountId: "x1", status: "queued" })],
    });
    // Locked because a queued job exists.
    const lockedEdit = buttonWith("Edit post");
    expect(lockedEdit!.getAttribute("aria-disabled")).toBe("true");

    const cancel = buttonWith("Cancel");
    expect(cancel).toBeDefined();
    await act(async () => cancel!.click());
    expect(confirmDialog).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith("jobs.cancel", { id: "j-q" });
    expect(props.onChanged).toHaveBeenCalledTimes(1);

    // Unlocked when only failed/cancelled jobs exist.
    const unlocked = renderInspector({
      jobs: [makeJob({ id: "j-f", accountId: "x1", status: "failed", error: "Timeout" })],
    });
    const edit = buttonWith("Edit post");
    expect(edit!.getAttribute("aria-disabled")).toBeNull();
    act(() => edit!.click());
    expect(unlocked.props.onEdit).toHaveBeenCalledWith(campaign);

    act(() => buttonWith("Back")!.click());
    expect(unlocked.props.onBack).toHaveBeenCalledTimes(1);
  });
});
