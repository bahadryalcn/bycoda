// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SocialAccount, SocialCampaign, SocialJob } from "../../model/social";
import {
  ContentList,
  campaignState,
  latestPublishJobs,
  type ContentListProps,
} from "./ContentList";

let element: HTMLDivElement;
let root: Root;

const accounts = [
  { id: "x1", platform: "x", name: "Studio X" },
  { id: "l1", platform: "linkedin", name: "Studio LinkedIn" },
] as unknown as SocialAccount[];

function campaign(
  id: string,
  name: string,
  accountId: string,
  patch: Partial<SocialCampaign> = {},
): SocialCampaign {
  return {
    id,
    name,
    projectIds: ["p1"],
    revision: 1,
    paused: false,
    createdAt: 1,
    variants: [{ accountId, text: name, media: [], scheduledAt: 1_800_000_000_000, factIds: [] }],
    ...patch,
  };
}

function job(
  campaignId: string,
  status: SocialJob["status"],
  scheduledAt: number,
  kind: SocialJob["kind"] = "publish",
): SocialJob {
  return {
    id: `${campaignId}-${status}-${scheduledAt}`,
    campaignId,
    kind,
    status,
    scheduledAt,
    accountId: ["c3", "c4"].includes(campaignId) ? "l1" : "x1",
    payload: { text: "", media: [] },
  } as unknown as SocialJob;
}

const draftPost = campaign("c1", "Draft idea", "x1");
const queuedPost = campaign("c2", "Queued post", "x1");
const sentPost = campaign("c3", "Sent post", "l1");
const failedPost = campaign("c4", "Failed post", "l1");
const jobs = [job("c2", "queued", 10), job("c3", "succeeded", 10), job("c4", "failed", 10)];

function render(patch: Partial<ContentListProps> = {}) {
  const props: ContentListProps = {
    campaigns: [draftPost, queuedPost, sentPost, failedPost],
    jobs,
    accounts,
    accountFilter: "",
    statusFilter: "all",
    onAccountFilter: vi.fn(),
    onStatusFilter: vi.fn(),
    onOpen: vi.fn(),
    ...patch,
  };
  act(() => root.render(createElement(ContentList, props)));
  return props;
}

const names = () =>
  [...element.querySelectorAll(".content-row-name")].map((item) => item.textContent);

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

it("distinguishes accounts still loading from those absent in a loaded list", () => {
  render({ accounts: undefined });
  expect(element.textContent).not.toContain("Removed account");
  render({ accounts: [accounts[0]!] });
  expect(element.textContent).toContain("Studio X");
  expect(element.textContent).toContain("Removed account");
  render();
  expect(element.textContent).toContain("Studio LinkedIn");
  expect(element.textContent).not.toContain("Removed account");
});

describe("campaignState", () => {
  it("keeps a filtered account's state separate from the whole campaign", () => {
    expect(campaignState(draftPost, latestPublishJobs([]), "partial", "x1")).toBe("unknown");
    expect(campaignState(sentPost, latestPublishJobs(jobs), "partial", "l1")).toBe("succeeded");
  });
  it("is the status of the newest publish job of that campaign", () => {
    const state = campaignState(
      queuedPost,
      latestPublishJobs([
        job("c2", "failed", 5),
        job("c2", "queued", 9),
        job("c3", "succeeded", 99),
      ]),
    );
    expect(state).toBe("queued");
  });

  it("ignores replies and messages of the same campaign", () => {
    expect(
      campaignState(
        queuedPost,
        latestPublishJobs([job("c2", "succeeded", 50, "reply"), job("c2", "queued", 5)]),
      ),
    ).toBe("queued");
  });

  it("uses the Host's state for a post whose jobs are not among the loaded ones", () => {
    expect(campaignState(draftPost, latestPublishJobs([]), "succeeded")).toBe("succeeded");
    expect(campaignState(draftPost, latestPublishJobs([]), "partial")).toBe("partial");
    expect(campaignState(draftPost, latestPublishJobs([]), "draft")).toBe("draft");
  });

  it("is Draft with no jobs, and Paused when a campaign without jobs is paused", () => {
    expect(campaignState(draftPost, latestPublishJobs([]))).toBe("draft");
    expect(campaignState({ ...draftPost, paused: true }, latestPublishJobs([]))).toBe("paused");
  });

  it("keeps the first loaded job when two publish jobs share the newest time", () => {
    const first = job("c2", "failed", 10);
    const second = job("c2", "queued", 10);
    expect(campaignState(queuedPost, latestPublishJobs([first, second]))).toBe("failed");
    expect(campaignState(queuedPost, latestPublishJobs([second, first]))).toBe("queued");
  });

  it("reads the newest job from a map built in one pass over many jobs", () => {
    const loaded = [
      job("c2", "succeeded", 1),
      job("c3", "failed", 2),
      job("c2", "queued", 30),
      job("c3", "review", 7),
      job("c2", "failed", 20),
    ];
    const latest = latestPublishJobs(loaded);
    expect(latest.get("c2")?.status).toBe("queued");
    expect(latest.get("c3")?.status).toBe("review");
    expect(campaignState(queuedPost, latest)).toBe("queued");
  });
});

describe("ContentList", () => {
  it("shows the successful count and the unknown account without reusing an earlier failure", () => {
    const post = campaign("mixed", "Mixed", "x1", {
      variants: [...draftPost.variants, ...failedPost.variants],
    });
    const sent = job("mixed", "succeeded", 42);
    const earlier = {
      ...job("mixed", "failed", 48),
      accountId: "l1",
      dedupeKey: "campaign:mixed:0:l1",
    };
    render({ campaigns: [post], jobs: [sent, earlier], campaignStates: { mixed: "partial" } });
    expect(element.textContent).toContain("1 of 2 sent");
    expect(element.textContent).toContain("Status unavailable");
    expect(element.querySelector(".content-row")?.textContent).not.toContain("Failed");
  });

  it("lists every saved post by name with its state", () => {
    render();
    expect(names()).toEqual(["Queued post", "Failed post", "Draft idea", "Sent post"]);
    const rows = [...element.querySelectorAll('.content-row-meta [role="img"]')];
    expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual([
      "Late",
      "Failed",
      "Draft",
      "Sent",
    ]);
  });

  it.each([
    ["draft", ["Draft idea"]],
    ["scheduled", ["Queued post"]],
    ["sent", ["Sent post"]],
    ["failed", ["Failed post"]],
  ] as const)("filters by the %s status", (statusFilter, expected) => {
    render({ statusFilter });
    expect(names()).toEqual(expected);
  });

  it("keeps cancelled posts out of Failed and paused posts in Draft", () => {
    render({
      statusFilter: "failed",
      campaigns: [queuedPost, { ...draftPost, id: "c5", name: "Paused idea", paused: true }],
      jobs: [job("c2", "cancelled", 10)],
    });
    expect(names()).toEqual([]);
    render({
      statusFilter: "cancelled",
      campaigns: [queuedPost],
      jobs: [job("c2", "cancelled", 10)],
    });
    expect(names()).toEqual(["Queued post"]);
    render({
      statusFilter: "draft",
      campaigns: [{ ...draftPost, id: "c5", name: "Paused idea", paused: true }],
      jobs: [],
    });
    expect(names()).toEqual(["Paused idea"]);
  });

  it("groups only complete pages and orders upcoming and past posts by delivery time", () => {
    const later = Date.now() + 7_200_000;
    const page = {
      campaigns: [
        sentPost,
        campaign("later", "Later", "x1"),
        failedPost,
        queuedPost,
        campaign("recent", "Recent", "x1"),
        draftPost,
      ],
      jobs: [
        job("c3", "succeeded", 10),
        job("later", "queued", later),
        job("c4", "failed", 20),
        job("c2", "queued", later - 3_600_000),
        job("recent", "succeeded", 30),
      ],
    };
    render({ ...page, more: true });
    expect(element.querySelector("h3")).toBeNull();
    expect(names()[0]).toBe("Sent post");
    render({ ...page, more: true, statusFilter: "scheduled" });
    expect(names()).toEqual(["Later", "Queued post"]);
    render(page);
    expect([...element.querySelectorAll("h3")].map((item) => item.textContent)).toEqual([
      "Needs attention",
      "Upcoming",
      "Drafts",
      "Past posts",
    ]);
    expect(names()).toEqual([
      "Failed post",
      "Queued post",
      "Later",
      "Draft idea",
      "Recent",
      "Sent post",
    ]);
    render({ ...page, statusFilter: "sent" });
    expect(names()).toEqual(["Recent", "Sent post"]);
  });

  it("marks only the open row, without repeating the only project", () => {
    const projects = new Map([
      ["p1", "Acme Web"],
      ["p2", "Studio"],
    ]);
    for (const post of [sentPost, failedPost]) {
      render({ selectedId: post.id, projects });
      const selected = element.querySelectorAll('.content-row[aria-current="true"]');
      expect(selected).toHaveLength(1);
      expect(selected[0]?.querySelector(".content-row-name")?.textContent).toBe(post.name);
      expect(element.textContent).not.toContain("Acme Web");
    }
  });

  it("filters by account", () => {
    render({ accountFilter: "l1" });
    expect(names()).toEqual(["Failed post", "Sent post"]);
  });

  it("keeps review work discoverable under Needs review", () => {
    render({
      statusFilter: "review",
      campaigns: [queuedPost, sentPost],
      jobs: [job("c2", "review", 10), job("c3", "succeeded", 10)],
    });
    expect(names()).toEqual(["Queued post"]);
  });

  it("combines the account and status filters and says when nothing matches", () => {
    render({ accountFilter: "l1", statusFilter: "scheduled" });
    expect(names()).toEqual([]);
    expect(element.textContent).toContain("No posts match these filters.");
  });

  it("reports the chosen filters and the opened post", async () => {
    const props = render();
    const choose = async (label: string, option: string) => {
      await act(async () =>
        element.querySelector<HTMLButtonElement>('button[aria-label^="' + label + ':"]')!.click(),
      );
      const node = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((item) =>
        item.textContent?.includes(option),
      );
      expect(node).toBeDefined();
      await act(async () => node!.click());
    };
    await choose("Status", "Failed");
    expect(props.onStatusFilter).toHaveBeenCalledWith("failed");
    await choose("Account", "Studio LinkedIn");
    expect(props.onAccountFilter).toHaveBeenCalledWith("l1");
    act(() => element.querySelectorAll<HTMLButtonElement>(".content-row")[0]!.click());
    expect(props.onOpen).toHaveBeenCalledWith("c2");
  });

  it("routes repeating posts to their Rules list even when no posts match", () => {
    const onRepeats = vi.fn();
    render({ campaigns: [], onRepeats });
    act(() =>
      [...element.querySelectorAll("button")]
        .find((button) => button.textContent === "Repeating posts")!
        .click(),
    );
    expect(onRepeats).toHaveBeenCalledOnce();
  });
});

it("filters a multi-account post by each matching job and displays mixed outcomes", () => {
  const campaign = {
    ...queuedPost,
    variants: [...queuedPost.variants, { ...queuedPost.variants[0]!, accountId: "l1" }],
  };
  const jobs = [job("c2", "failed", 10), { ...job("c2", "succeeded", 20), accountId: "l1" }];
  render({ campaigns: [campaign], jobs, accountFilter: "x1", statusFilter: "failed" });
  expect(names()).toEqual(["Queued post"]);
  expect(element.querySelector('.content-row-meta [aria-label="Failed"]')).not.toBeNull();
  expect(element.querySelector('.content-row-meta [aria-label="Sent"]')).toBeNull();
  render({ campaigns: [campaign], jobs });
  expect(element.querySelector('.content-row-meta [aria-label="Failed"]')).not.toBeNull();
  expect(element.querySelector('.content-row-meta [aria-label="Sent"]')).not.toBeNull();
});

it("shows image thumbnails, project badges, and inspects all posts with direct draft edit", () => {
  const withMedia = campaign("c-media", "Hero launch", "x1", {
    projectIds: ["p1"],
    variants: [
      {
        accountId: "x1",
        text: "Hero launch text",
        media: [{ kind: "image", url: "https://cdn.example.test/thumb.png" }],
        scheduledAt: 1_800_000_000_000,
        factIds: [],
      },
    ],
  });
  const onOpen = vi.fn();
  const onEdit = vi.fn();
  render({
    campaigns: [withMedia, { ...queuedPost, projectIds: ["p2"] }],
    jobs: [job("c2", "queued", 10)],
    projects: new Map([
      ["p1", "Acme Web"],
      ["p2", "Studio"],
    ]),
    onOpen,
    onEdit,
  });
  expect(
    element.querySelector<HTMLImageElement>("img.content-row-thumb")?.getAttribute("src"),
  ).toBe("https://cdn.example.test/thumb.png");
  expect(element.textContent).toContain("Acme Web");
  const rows = element.querySelectorAll<HTMLButtonElement>("button.content-row");
  act(() => rows[1]!.click());
  expect(onOpen).toHaveBeenCalledWith("c-media");
  act(() => rows[0]!.click());
  expect(onOpen).toHaveBeenCalledWith("c2");
  act(() =>
    [...element.querySelectorAll("button")]
      .find((button) => button.textContent === "Edit post")!
      .click(),
  );
  expect(onEdit).toHaveBeenCalledWith("c-media");
});
