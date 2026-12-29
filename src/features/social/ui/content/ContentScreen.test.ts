// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toLocalDateTime } from "../../../../shared/ui/DateTimePicker";
import type { SocialScreenProps } from "../shell/screens";
import { ContentScreen } from "./ContentScreen";
import { buildPublishedEntries } from "./publishedEntries";
import { ChangeTimeDialog } from "./ChangeTimeDialog";
import { SnapchatContentList } from "./SnapchatContentList";

// The editor and the media-claim hook have their own tests; this file covers the screen states.
const editorProps = vi.hoisted(
  (): {
    current?: {
      projectId?: string;
      onDone: (outcome: "program" | "repeating", id?: string) => void;
      projects?: { id: string; name: string }[];
      onProjectChange?: (projectId: string) => void;
      draft?: { campaignId?: string; when?: string; scheduledAt?: string };
      onDraft?: (update: (current: Record<string, unknown>) => Record<string, unknown>) => void;
    };
  } => ({}),
);
vi.mock("./ContentEditor", () => ({
  ContentEditor: (props: NonNullable<typeof editorProps.current>) => {
    editorProps.current = props;
    return createElement("div", { "data-testid": "editor" });
  },
}));
vi.mock("../../hooks/useSocialMediaEditor", () => ({
  useSocialMediaEditor: () => ({}),
}));
vi.mock("./ContentProgramReview", () => ({
  ContentProgramReview: ({ id, occurrenceId }: { id: string; occurrenceId?: string }) =>
    createElement("div", { "data-testid": "program-review", "data-occurrence": occurrenceId }, id),
}));

type DataState = {
  snapshot?: unknown;
  programs: unknown[];
  loading: boolean;
  programsLoading?: boolean;
  error?: unknown;
  refetch: () => unknown;
  [key: string]: unknown;
};
const state: { data: DataState } = { data: { programs: [], loading: false, refetch: () => {} } };
const useContentData = vi.hoisted(() => vi.fn());
vi.mock("./useContentData", () => ({
  useContentData,
}));

let element: HTMLDivElement;
let root: Root;

const shellState = { hostOnline: true, unreachable: false, aiStopped: false };
const account = {
  connected: true,
  id: "x1",
  platform: "x",
  name: "Studio",
  grants: { p1: ["draft"] },
};
const campaign = {
  id: "c1",
  name: "Launch week",
  projectIds: ["p1"],
  revision: 1,
  paused: false,
  createdAt: 1,
  variants: [{ accountId: "x1", text: "Hello", media: [], scheduledAt: Date.now(), factIds: [] }],
};
const snapshot = {
  accounts: [account],
  campaigns: [campaign],
  jobs: [],
  profiles: [],
  capabilities: {},
  sendingEnabled: true,
};

function props(patch: Partial<SocialScreenProps> = {}): SocialScreenProps {
  return {
    client: {} as SocialScreenProps["client"],
    machineId: "m1",
    projectId: "p1",
    shellState,
    active: true,
    onNavigate: vi.fn(),
    ...patch,
  } as SocialScreenProps;
}

function render(screen: SocialScreenProps) {
  act(() => root.render(createElement(ContentScreen, screen)));
}

function buttonWith(text: string): HTMLButtonElement | undefined {
  return [...element.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === text,
  );
}

beforeEach(() => {
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  editorProps.current = undefined;
  state.data = { snapshot, programs: [], loading: false, refetch: vi.fn() };
  useContentData.mockImplementation(() => ({
    scheduledJobs: [],
    scheduledCampaigns: [],
    scheduledLoading: false,
    plannedDrafts: [],
    plannedOccurrences: [],
    ...state.data,
  }));
});

afterEach(() => {
  act(() => root.unmount());
  element.remove();
});

describe("ContentScreen states", () => {
  it("shows Snapchat publication status and date before expansion and keeps read-only deletion blocked", async () => {
    const request = vi.fn(async () => ({
      items: [
        { id: "clip", title: "Launch clip", status: "live", createdAt: "2026-11-15T10:00:00Z" },
      ],
      partial: true,
    }));
    act(() =>
      root.render(
        createElement(SnapchatContentList, {
          client: { request } as unknown as SocialScreenProps["client"],
          accounts: [
            {
              ...account,
              id: "snap",
              platform: "snapchat",
              executorId: "here",
              grants: { p1: ["read"] },
            },
          ] as never,
          capabilities: {
            snap: [
              { operation: "profile.read", status: "available" },
              { operation: "delete", status: "available" },
            ],
          } as never,
          executorId: "here",
          projectId: "p1",
          disabled: false,
        }),
      ),
    );
    act(() => element.querySelector("summary")!.click());
    await act(async () => buttonWith("Read publications")!.click());
    expect(request).toHaveBeenCalledWith("snapchat.content.list", {
      accountId: "snap",
      target: "spotlight",
    });
    const summary = [...element.querySelectorAll("summary")].find((el) =>
      el.textContent?.includes("Launch clip"),
    );
    expect(summary?.textContent).toContain("Live");
    expect(summary?.textContent).toContain("Nov");
    expect(element.textContent).toContain("Some Snapchat results are unavailable.");
    act(() => summary!.click());
    expect(buttonWith("Delete")?.getAttribute("aria-disabled")).toBe("true");
  });
  it("keeps the receipt and Back when a linked post is outside the loaded pages", () => {
    state.data.snapshot = {
      ...snapshot,
      campaigns: [],
      jobs: [
        {
          id: "sent",
          kind: "publish",
          status: "succeeded",
          accountId: "x1",
          campaignId: "old",
          url: "https://example.test/receipt",
        },
      ],
    };
    render(props({ target: { campaignId: "old" } }));
    expect(buttonWith("Open post")).toBeDefined();
    act(() => buttonWith("Back")!.click());
    expect(element.querySelector(".content-calendar")).not.toBeNull();
  });

  it.each(["program", "repeating"] as const)("opens the saved repeat by ID after %s", (outcome) => {
    render(props({ target: { openNew: true } }));
    act(() => editorProps.current!.onDone(outcome, "saved-repeat"));
    expect(element.querySelector('[data-testid="program-review"]')?.textContent).toBe(
      "saved-repeat",
    );
  });
  it("shows the exact accounts and distinct original times before combining schedules", () => {
    const at = Date.now() + 3600000;
    act(() =>
      root.render(
        createElement(ChangeTimeDialog, {
          name: "Launch",
          at,
          targets: [
            { name: "Studio", at },
            { name: "Press", at: at + 3600000 },
          ],
          onSubmit: vi.fn(),
          onClose: vi.fn(),
        }),
      ),
    );
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Studio");
    expect(dialog.textContent).toContain("Press");
    expect(dialog.textContent).toContain("These accounts will move to the same time.");
    expect(dialog.textContent).toContain("Choose another time.");
  });

  it.each(["week", "list"])("restores focus to the invoking post in %s", (calendar) => {
    state.data.plannedDrafts = [campaign];
    render(props({ target: { calendar } }));
    const selector = calendar === "week" ? ".content-entry" : ".content-row";
    const entry = element.querySelector<HTMLButtonElement>(selector)!;
    entry.focus();
    act(() => entry.click());
    const back = buttonWith("Back")!;
    expect(document.activeElement).toBe(back);
    act(() => back.click());
    expect(document.activeElement).toBe(element.querySelector(selector));
  });

  it("opens approval for a held first comment even if the original post was sent", async () => {
    state.data.snapshot = {
      ...snapshot,
      jobs: [
        {
          id: "comment",
          kind: "comment",
          accountId: "x1",
          followUp: { source: { kind: "first-comment", campaignId: "c1" } },
          status: "review",
          reviewReason: "awaiting_approval",
        },
      ],
    };
    const request = vi.fn().mockResolvedValue({
      campaign: {
        ...campaign,
        variants: [{ ...campaign.variants[0], firstComment: "Held comment" }],
      },
    });
    const screen = props({
      target: { campaignId: "c1" },
      client: { request } as unknown as SocialScreenProps["client"],
    });
    const cache = new QueryClient();
    await act(async () =>
      root.render(
        createElement(QueryClientProvider, { client: cache }, createElement(ContentScreen, screen)),
      ),
    );
    await vi.waitFor(() => expect(buttonWith("Approve for 1 account")).toBeDefined());
    expect(element.textContent).toContain("Held comment");
    expect(request.mock.calls).toEqual([["campaigns.preview", { id: "c1" }]]);
  });

  it("keeps a held campaign blocked when opened offline until every account can be identified", async () => {
    const preview = {
      ...campaign,
      variants: [...campaign.variants, { ...campaign.variants[0], accountId: "second" }],
    };
    const request = vi.fn(async () => ({ campaign: preview }));
    const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const screen = props({
      target: { view: "calendar", campaignId: "c1", review: true },
      client: { request } as unknown as SocialScreenProps["client"],
    });
    const show = async (online: boolean, accounts?: typeof snapshot.accounts) => {
      state.data.snapshot = accounts && { ...snapshot, accounts };
      await act(async () =>
        root.render(
          createElement(
            QueryClientProvider,
            { client: cache },
            createElement(ContentScreen, {
              ...screen,
              shellState: { ...shellState, hostOnline: online },
            }),
          ),
        ),
      );
    };
    const approve = () => buttonWith("Approve for 2 accounts")!;
    await show(false);
    await vi.waitFor(() => expect(approve()).toBeDefined());
    expect(element.textContent).not.toContain("Removed account");
    expect(approve().getAttribute("aria-disabled")).toBe("true");
    await show(true);
    expect(element.textContent).not.toContain("Removed account");
    expect(approve().getAttribute("aria-disabled")).toBe("true");
    await act(async () => buttonWith("Reload")!.click());
    expect(state.data.refetch).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(approve()).toBeDefined());
    expect(request.mock.calls).toHaveLength(2);
    await show(true, [account]);
    expect(element.textContent).toContain("Removed account");
    expect(approve().getAttribute("aria-disabled")).toBe("true");
    await act(async () => approve().click());
    expect(request).not.toHaveBeenCalledWith("campaigns.approveReviewed", expect.anything());
    await show(true, [account, { ...account, id: "second", name: "Second brand" }]);
    expect(element.textContent).toContain("Second brand");
    expect(buttonWith("Reload")).toBeUndefined();
    expect(approve().getAttribute("aria-disabled")).toBeNull();
    await act(async () => approve().click());
    expect(request).toHaveBeenCalledWith("campaigns.approveReviewed", {
      id: "c1",
      expectedRevision: 1,
    });
  });

  it("reviews the full held campaign outside loaded pages and asks again after a revision conflict", async () => {
    const preview = {
      ...campaign,
      revision: 5,
      variants: [
        {
          ...campaign.variants[0],
          link: "https://example.test/a",
          firstComment: "First comment A",
        },
        {
          ...campaign.variants[0],
          accountId: "other",
          text: "Entire other account caption",
          firstComment: "First comment B",
          media: [{ kind: "image", url: "https://example.test/full.png", alt: "Blue balloon" }],
        },
      ],
    };
    const updated = {
      ...preview,
      revision: 6,
      variants: preview.variants.map((v) => ({ ...v, text: v.text + " changed" })),
    };
    state.data.snapshot = {
      ...snapshot,
      accounts: [account, { ...account, id: "other", name: "Second brand" }],
      campaigns: [],
    };
    const request = vi
      .fn()
      .mockResolvedValueOnce({ campaign: preview })
      .mockRejectedValueOnce(
        new Error("Campaign preview changed. Review the current campaign before approving."),
      )
      .mockResolvedValueOnce({ campaign: updated })
      .mockResolvedValueOnce(updated);
    const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const reviewProps = props({
      target: { view: "calendar", campaignId: "c1", accountId: "x1", review: true },
      client: { request } as unknown as SocialScreenProps["client"],
    });
    await act(async () =>
      root.render(
        createElement(
          QueryClientProvider,
          { client: cache },
          createElement(ContentScreen, reviewProps),
        ),
      ),
    );
    const approve = () => buttonWith("Approve for 2 accounts");
    await vi.waitFor(() => expect(approve()).toBeDefined());
    for (const expected of [
      "Studio",
      "Second brand",
      "Entire other account caption",
      "https://example.test/a",
      "First comment A",
      "First comment B",
      "Blue balloon",
    ])
      expect(element.textContent).toContain(expected);
    const loadImage = () =>
      act(async () => {
        element.querySelector('img[alt="Blue balloon"]')!.dispatchEvent(new Event("load"));
      });
    await loadImage();
    await act(async () => approve()!.click());
    expect(request).toHaveBeenCalledWith("campaigns.approveReviewed", {
      id: "c1",
      expectedRevision: 5,
    });
    await vi.waitFor(() =>
      expect(element.textContent).toContain("Entire other account caption changed"),
    );
    expect(element.textContent).toContain("Review the updated post before approving.");
    expect(request.mock.calls.filter(([op]) => op === "campaigns.approveReviewed")).toHaveLength(1);
    expect(approve()!.getAttribute("aria-disabled")).toBe("true");
    await loadImage();
    await act(async () => approve()!.click());
    expect(request).toHaveBeenLastCalledWith("campaigns.approveReviewed", {
      id: "c1",
      expectedRevision: 6,
    });
    expect(approve()).toBeUndefined();
  });

  it("opens the exact occurrence that needs review instead of the first sample", () => {
    state.data.plannedOccurrences = [
      {
        programId: "repeat",
        occurrenceId: "second",
        status: "review",
        at: Date.now(),
        accountIds: ["x1"],
        platforms: ["x"],
        text: "Review this one",
      },
    ];
    render(props());
    act(() => element.querySelector<HTMLButtonElement>(".content-entry")!.click());
    expect(
      element.querySelector('[data-testid="program-review"]')?.getAttribute("data-occurrence"),
    ).toBe("second");
  });

  it("keeps scheduled jobs visible even when the campaign page is empty", () => {
    state.data.snapshot = { ...snapshot, campaigns: [] };
    state.data.scheduledJobs = [
      {
        id: "j1",
        campaignId: "old",
        accountId: "x1",
        kind: "publish",
        status: "queued",
        scheduledAt: Date.now(),
        payload: { text: "Older campaign", media: [] },
      },
    ];
    render(props());
    expect(element.textContent).toContain("Older campaign");
  });
  it("keeps New post disabled when no project is selected and no projects exist", () => {
    render(props({ projectId: undefined, projects: [] }));
    expect(useContentData).toHaveBeenLastCalledWith(
      expect.anything(),
      undefined,
      true,
      expect.objectContaining({ from: expect.any(Number), to: expect.any(Number) }),
      expect.objectContaining({ from: expect.any(Number), to: expect.any(Number) }),
    );
    const newPost = buttonWith("New post");
    expect(newPost).toBeDefined();
    expect(newPost!.disabled).toBe(true);
    expect(element.textContent).toContain("Choose a project first.");
  });

  it("loads all projects and allows creating a post with a project selector in All projects mode", () => {
    const hostProjects = [
      { id: "p1", name: "Acme Web" },
      { id: "p2", name: "Beta App" },
    ] as never;
    render(props({ projectId: undefined, projects: hostProjects }));
    const newPost = buttonWith("New post");
    expect(newPost).toBeDefined();
    expect(newPost!.disabled).toBe(false);
    act(() => newPost!.click());
    expect(element.querySelector('[data-testid="editor"]')).not.toBeNull();
    expect(editorProps.current?.projectId).toBe("p1");
    expect(editorProps.current?.projects).toEqual(hostProjects);
    expect(editorProps.current?.onProjectChange).toBeTypeOf("function");

    act(() => editorProps.current!.onProjectChange!("p2"));
    expect(editorProps.current?.projectId).toBe("p2");

    act(() => buttonWith("List")?.click());
    expect(element.textContent).toContain("Launch week");
    expect(element.textContent).not.toContain("Acme Web");
  });

  it("scopes receipts to successful accounts and never calls a partial post fully sent", () => {
    const source = {
      ...snapshot,
      campaigns: [
        {
          ...campaign,
          variants: [...campaign.variants, { ...campaign.variants[0], accountId: "ig1" }],
        },
      ],
      campaignStates: { c1: "partial" },
      jobs: [
        {
          accountId: "x1",
          campaignId: "c1",
          kind: "publish",
          status: "succeeded",
          scheduledAt: 123,
          payload: { media: [], text: "Sent to X" },
        },
      ],
    } as unknown as Parameters<typeof buildPublishedEntries>[0];
    const accounts = new Map(source.accounts.map((a) => [a.id, a]));
    expect(buildPublishedEntries(source, accounts)[0]).toMatchObject({
      outcome: "1 of 2 sent",
      platforms: ["x"],
    });
    expect(buildPublishedEntries(source, accounts, "ig1")).toEqual([]);
    expect(buildPublishedEntries({ ...source, jobs: [] }, accounts)[0]?.outcome).toBe(
      "Partly sent",
    );
  });

  it("opens PostInspector when target specifies a campaignId and closes back to posts", () => {
    render(props({ target: { campaignId: "c1" } }));
    expect(element.querySelector(".content-inspector")).not.toBeNull();
    expect(element.textContent).toContain("Launch week");
    expect(element.textContent).toContain("Studio");
    expect(element.querySelector('.content-inspector [role="tab"]')).toBeNull();
    act(() => buttonWith("Back")?.click());
    expect(element.querySelector(".content-inspector")).toBeNull();
    expect(element.querySelector(".content-calendar")).not.toBeNull();
  });

  it("opens the week of a post from a notification and waits for it before saying it is missing", () => {
    const at = new Date(2025, 2, 12, 9).getTime();
    state.data = { ...state.data, plannedLoading: true };
    const screen = props({ target: { campaignId: "old", at } });
    render(screen);
    const range = useContentData.mock.lastCall![3] as { from: number; to: number };
    expect(range.from <= at && at < range.to).toBe(true);
    expect(element.textContent).not.toContain("Post details unavailable");
    state.data = {
      ...state.data,
      plannedLoading: false,
      plannedDrafts: [{ ...campaign, id: "old", name: "Old post" }],
    };
    render({ ...screen });
    expect(element.querySelector(".content-inspector")?.textContent).toContain("Old post");
  });

  it("switches views and opens the editor from structured navigation targets", () => {
    render(props({ target: { calendar: "list" } }));
    expect(element.querySelector(".content-rows")).not.toBeNull();
    render(props({ target: { openNew: true } }));
    expect(element.querySelector('[data-testid="editor"]')).not.toBeNull();
  });

  it("offers setup first at zero accounts and a single creation action once connected", () => {
    state.data = {
      snapshot: { ...snapshot, campaigns: [] },
      programs: [],
      loading: false,
      refetch: vi.fn(),
    };
    const onNavigate = vi.fn();
    render(props({ onNavigate }));
    expect(element.textContent).toContain("No posts yet");
    expect(buttonWith("New post")).toBeDefined();
    state.data.snapshot = { ...snapshot, accounts: [], campaigns: [] };
    render(props({ onNavigate }));
    act(() => buttonWith("Connect account")!.click());
    expect(onNavigate).toHaveBeenCalledWith("accounts", { connect: true });
    expect(buttonWith("New post")).toBeUndefined();
  });

  it("offers a retry when the posts cannot be loaded", () => {
    const retrySnapshot = vi.fn();
    state.data = {
      snapshot: undefined,
      programs: [],
      loading: false,
      error: new Error("offline"),
      refetch: vi.fn(),
      retrySnapshot,
    };
    render(props());
    expect(element.textContent).toContain("Could not load posts.");
    buttonWith("Try again")?.click();
    expect(retrySnapshot).toHaveBeenCalled();
  });

  it("shows loading skeleton while the first read is in flight", () => {
    state.data = { snapshot: undefined, programs: [], loading: true, refetch: vi.fn() };
    render(props());
    expect(element.querySelector('[role="status"][aria-label="Loading posts…"]')).not.toBeNull();
    expect(element.querySelectorAll(".content-day")).toHaveLength(7);
    act(() => buttonWith("Month")?.click());
    expect(element.querySelectorAll(".content-day").length).toBeGreaterThanOrEqual(28);
    act(() => buttonWith("List")?.click());
    expect(element.querySelector(".content-day")).toBeNull();
  });

  it("waits for programs before reporting an empty project", () => {
    state.data = {
      ...state.data,
      snapshot: { ...snapshot, campaigns: [] },
      programsLoading: true,
    };
    render(props());
    expect(element.querySelector('[role="status"][aria-label="Loading posts…"]')).not.toBeNull();
    expect(element.textContent).not.toContain("No posts yet");
  });

  it("switches from the week calendar to the month calendar", () => {
    render(props());
    expect(element.querySelector(".content-calendar")?.getAttribute("data-view")).toBe("week");
    act(() => buttonWith("Month")?.click());
    expect(element.querySelector(".content-calendar")?.getAttribute("data-view")).toBe("month");
  });

  it("lists saved posts by name in the list view", () => {
    render(props());
    act(() => buttonWith("List")?.click());
    expect(element.textContent).toContain("Launch week");
    expect(element.querySelector(".content-rows")).not.toBeNull();
  });

  it("retains calendar position and status filters within their own project", async () => {
    const first = props();
    render(first);
    const range = () => element.querySelector(".content-range-label")?.textContent;
    const thisWeek = range();
    act(() => element.querySelector<HTMLButtonElement>('button[aria-label="Next"]')!.click());
    const nextWeek = range();
    expect(nextWeek).not.toBe(thisWeek);
    act(() => buttonWith("List")?.click());
    await act(async () =>
      element.querySelector<HTMLButtonElement>('button[aria-label^="Status:"]')!.click(),
    );
    const sent = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (option) => option.textContent?.trim() === "Sent",
    );
    await act(async () => sent!.click());
    expect(element.textContent).not.toContain("Launch week");

    render({ ...first, projectId: "p2" });
    expect(range()).toBe(thisWeek);
    act(() => buttonWith("List")?.click());
    expect(element.textContent).toContain("Launch week");

    render(first);
    expect(element.textContent).not.toContain("Launch week");
    act(() => buttonWith("Week")?.click());
    expect(range()).toBe(nextWeek);
  });
});

describe("ContentScreen scheduled range", () => {
  const farJob = {
    id: "far",
    kind: "publish",
    campaignId: "c1",
    status: "queued",
    accountId: "x1",
    scheduledAt: Date.now(),
    payload: { text: "Created long ago, scheduled today" },
  };

  it("draws the posts scheduled in the visible days even when the newest pages hold none of them", () => {
    state.data = {
      snapshot,
      programs: [],
      loading: false,
      refetch: vi.fn(),
      scheduledJobs: [farJob],
      scheduledCampaigns: [campaign],
    } as DataState;
    render(props());
    expect(element.querySelector(".content-calendar")?.textContent).toContain(
      "Created long ago, scheduled today",
    );
  });

  it("shows loading instead of an empty calendar while the visible range is read", () => {
    state.data = {
      snapshot,
      programs: [],
      loading: false,
      refetch: vi.fn(),
      scheduledLoading: true,
    } as DataState;
    render(props());
    expect(element.querySelectorAll(".content-day")).toHaveLength(7);
    expect(element.querySelector(".content-calendar button")).toBeNull();
    expect(element.querySelector('[role="status"][aria-label="Loading…"]')).not.toBeNull();
  });

  it("only surfaces a scheduled range error in calendar views", () => {
    state.data = {
      ...state.data,
      scheduledError: new Error("Scheduled range unavailable"),
    } as DataState;
    render(props());
    expect(element.textContent).toContain("Could not load scheduled posts.");
    act(() => buttonWith("List")?.click());
    expect(element.textContent).not.toContain("Could not load scheduled posts.");
    expect(element.textContent).toContain("Launch week");
  });

  it("offers older pages only in the list, not in the calendar that reads by schedule", () => {
    state.data = {
      snapshot,
      programs: [],
      loading: false,
      refetch: vi.fn(),
      hasMore: true,
      loadMore: vi.fn(),
    } as DataState;
    render(props());
    expect(buttonWith("Load more")).toBeUndefined();
    expect(element.textContent).not.toContain("More posts are available");
    act(() => buttonWith("List")?.click());
    expect(buttonWith("Load more")).toBeDefined();
  });
});

describe("moving a planned post", () => {
  // Wednesday 11 November 2026, 10:00; the week view starts on Monday the 9th.
  const now = new Date(2026, 10, 11, 10, 0).getTime();
  const at = (day: number, hours: number, minutes = 0) =>
    new Date(2026, 10, day, hours, minutes).getTime();
  const planned = (scheduledAt: number) => ({
    ...campaign,
    variants: [{ accountId: "x1", text: "Hello", media: [], scheduledAt, factIds: [] }],
  });
  const queuedJob = (scheduledAt: number, patch = {}) => ({
    id: "j1",
    kind: "publish",
    campaignId: "c1",
    status: "queued",
    accountId: "x1",
    scheduledAt,
    payload: { text: "Hello", media: [] },
    ...patch,
  });
  const loadQueued = (scheduledAt: number, refetch = vi.fn(async () => undefined)) => {
    const post = planned(scheduledAt);
    state.data = {
      snapshot: { ...snapshot, campaigns: [post] },
      programs: [],
      loading: false,
      refetch,
      scheduledJobs: [queuedJob(scheduledAt)],
      scheduledCampaigns: [post],
    };
    return refetch;
  };
  const withRequest = (request: unknown, patch: Partial<SocialScreenProps> = {}) =>
    props({ client: { request } as SocialScreenProps["client"], ...patch });
  const day = (index: number) => element.querySelectorAll<HTMLElement>(".content-day")[index]!;
  const drop = async (index: number) => {
    const data = new Map<string, string>();
    const fire = (target: HTMLElement, type: string) =>
      act(async () => {
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperty(event, "dataTransfer", {
          value: {
            effectAllowed: "",
            dropEffect: "",
            setData: (key: string, value: string) => data.set(key, value),
            getData: (key: string) => data.get(key) ?? "",
          },
        });
        target.dispatchEvent(event);
      });
    await fire(element.querySelector<HTMLElement>(".content-chip-host")!, "dragstart");
    await fire(day(index), "dragover");
    await fire(day(index), "drop");
  };

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("reschedules a dropped queued post once, at the same local time, and offers Undo", async () => {
    loadQueued(at(11, 14, 30));
    const request = vi.fn(async (_action: string, input: { scheduledAt: number }) => ({
      campaign: { ...planned(input.scheduledAt), revision: 2 },
      jobs: [],
    }));
    render(withRequest(request));
    await drop(3);
    expect(request.mock.calls).toEqual([
      [
        "campaigns.reschedule",
        { campaignId: "c1", expectedRevision: 1, scheduledAt: at(12, 14, 30), accountIds: ["x1"] },
      ],
    ]);
    expect(element.querySelector('[data-testid="editor"]')).toBeNull();
    expect(element.textContent).toContain("Moved to");
    await act(async () => buttonWith("Undo")!.click());
    expect(request).toHaveBeenLastCalledWith("campaigns.reschedule", {
      campaignId: "c1",
      expectedRevision: 2,
      scheduledAt: at(11, 14, 30),
      accountIds: ["x1"],
    });
    expect(element.textContent).toContain("Moved back to");
  });

  it("shows the chip on its new day while it is saved and puts it back when the Host refuses", async () => {
    loadQueued(at(11, 14, 30));
    let refuse: (cause: Error) => void = () => undefined;
    const request = vi.fn(() => new Promise((_resolve, reject) => (refuse = reject)));
    render(withRequest(request));
    await drop(3);
    expect(day(3).textContent).toContain("Hello");
    expect(day(2).textContent).not.toContain("Hello");
    await act(async () => refuse(new Error("This post was already sent.")));
    expect(request).toHaveBeenCalledOnce();
    expect(day(2).textContent).toContain("Hello");
    expect(day(3).textContent).not.toContain("Hello");
    expect(element.querySelector('[role="alert"]')?.textContent).toContain(
      "Could not move the post.",
    );
    expect(buttonWith("Undo")).toBeUndefined();
  });

  it("asks for a time instead of choosing one when the dropped time has passed", async () => {
    loadQueued(at(13, 8, 0));
    const request = vi.fn(async () => ({ campaign: planned(0), jobs: [] }));
    render(withRequest(request));
    await drop(2); // Today at 08:00, two hours ago.
    expect(request).not.toHaveBeenCalled();
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain("has already passed");
  });

  it("moves a draft as a new revision that changes only the time, without the editor", async () => {
    const draft = {
      ...planned(at(11, 14, 30)),
      variants: [
        {
          accountId: "x1",
          text: "Hello",
          media: [{ kind: "image", url: "https://cdn.example.test/a.png", alt: "A" }],
          firstComment: "More below",
          link: "https://example.test",
          scheduledAt: at(11, 14, 30),
          factIds: ["f1"],
        },
      ],
    };
    state.data = {
      snapshot: { ...snapshot, campaigns: [draft] },
      programs: [],
      loading: false,
      refetch: vi.fn(async () => undefined),
      plannedDrafts: [draft],
    };
    const request = vi.fn(async (_action: string, _input: unknown) => ({ ...draft, revision: 2 }));
    render(withRequest(request));
    expect(element.querySelector('[data-kind="draft"]')?.textContent).toContain("Draft");
    await drop(3);
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.calls[0]).toEqual([
      "campaigns.create",
      {
        id: "c1",
        expectedRevision: 1,
        name: "Launch week",
        projectIds: ["p1"],
        variants: [{ ...draft.variants[0], scheduledAt: at(12, 14, 30) }],
      },
    ]);
    expect(element.querySelector('[data-testid="editor"]')).toBeNull();
  });

  it("moves a post while another unsaved post is open, but not the one being edited", async () => {
    loadQueued(at(11, 14, 30));
    const request = vi.fn(async () => ({ campaign: planned(at(12, 14, 30)), jobs: [] }));
    render(withRequest(request));
    act(() => buttonWith("New post")!.click());
    act(() => editorProps.current!.onDraft!((current) => ({ ...current, text: "Something else" })));
    await drop(3);
    expect(request).toHaveBeenCalledOnce();
  });

  it("opens a program post in its review and moves it with the program", async () => {
    state.data = {
      snapshot,
      programs: [],
      loading: false,
      refetch: vi.fn(async () => undefined),
      plannedOccurrences: [
        {
          programId: "pr1",
          projectId: "p1",
          programName: "Daily tip",
          occurrenceId: "o1",
          revision: 3,
          at: at(11, 14, 30),
          accountIds: ["x1"],
          platforms: ["x"],
          status: "planned",
        },
      ],
    };
    const request = vi.fn(async () => ({
      program: { approval: { mode: "semi", steps: ["publish"] } },
      occurrences: [{ id: "o1", revision: 4, scheduledAt: at(12, 15) }],
    }));
    render(withRequest(request));
    await drop(3);
    expect(request).toHaveBeenCalledWith("programs.reschedule", {
      id: "pr1",
      occurrenceId: "o1",
      expectedRevision: 3,
      scheduledAt: at(12, 14, 30),
    });
    expect(element.textContent).toContain("Approve the new time in the repeating post review.");
    request.mockRejectedValueOnce(new Error("Occurrence changed. Review the current post."));
    await act(async () => buttonWith("Undo")!.click());
    expect(request).toHaveBeenLastCalledWith("programs.reschedule", {
      id: "pr1",
      occurrenceId: "o1",
      expectedRevision: 4,
      scheduledAt: at(11, 14, 30),
    });
    expect(element.textContent).toContain(
      "This post changed. Review its latest time before moving it again.",
    );
    expect(state.data.refetch).toHaveBeenCalledTimes(2);
    act(() => element.querySelector<HTMLButtonElement>(".content-entry")!.click());
    expect(document.querySelector('[data-testid="program-review"]')?.textContent).toBe("pr1");
  });

  it("changes the time of the inspected post and duplicates it as a new post", async () => {
    loadQueued(at(12, 14, 30));
    render(
      withRequest(
        vi.fn(async () => ({})),
        { target: { campaignId: "c1" } },
      ),
    );
    act(() => buttonWith("Change time")!.click());
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain("Launch week");
    await act(async () =>
      [...dialog!.querySelectorAll("button")]
        .find((button) => button.textContent?.trim() === "Cancel")!
        .click(),
    );
    act(() => element.querySelector<HTMLButtonElement>('[aria-label="More actions"]')!.click());
    act(() =>
      document.querySelector<HTMLElement>('[role="menuitem"][aria-label="Duplicate"]')!.click(),
    );
    expect(editorProps.current?.draft).toMatchObject({
      text: "Hello",
      when: "later",
      scheduledAt: toLocalDateTime(new Date(at(12, 14, 30))),
    });
    expect(editorProps.current?.draft).not.toHaveProperty("campaignId");
    expect(editorProps.current?.draft).not.toHaveProperty("saved");
  });

  it("keeps the calendar and says what is missing on a Host without the planned posts", () => {
    loadQueued(at(11, 14, 30));
    state.data = { ...state.data, plannedUnsupported: true };
    render(props());
    expect(element.querySelectorAll(".content-chip-host")).toHaveLength(1);
    expect(element.textContent).toContain("Drafts and repeating posts are not shown.");
  });
});
