// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toLocalDateTime } from "../../../../shared/ui/DateTimePicker";
import type { SocialScreenProps } from "../shell/screens";
import { ContentScreen } from "./ContentScreen";

// The editor and the media-claim hook have their own tests; this file covers the screen states.
const editorProps = vi.hoisted(
  (): {
    current?: {
      projectId?: string;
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
  ContentProgramReview: ({ id }: { id: string }) =>
    createElement("div", { "data-testid": "program-review" }, id),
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
const account = { id: "x1", platform: "x", name: "Studio", grants: { p1: ["draft"] } };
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
    expect(element.textContent).toContain("Acme Web");
  });

  it("shows published posts, delivery receipts and platform manager links in Published view", () => {
    const onNavigate = vi.fn();
    const publishedJob = {
      id: "j-pub",
      kind: "publish",
      campaignId: "c1",
      status: "succeeded",
      accountId: "x1",
      scheduledAt: Date.now() - 60_000,
      dispatchedAt: Date.now() - 30_000,
      url: "https://x.com/studio/status/123",
      delivery: { status: "delivered", at: Date.now() - 20_000 },
      payload: { text: "Hello", media: [] },
    };
    const ytAccount = {
      id: "yt1",
      platform: "youtube",
      name: "Studio YT",
      connected: true,
      connection: "oauth",
      grants: { p1: ["read", "publish"] },
    };
    const fbAccount = {
      id: "fb1",
      platform: "facebook",
      name: "Studio FB",
      connected: true,
      connection: "oauth",
      grants: { p1: ["read", "publish"] },
    };
    state.data = {
      snapshot: { ...snapshot, accounts: [account, ytAccount, fbAccount], jobs: [publishedJob] },
      programs: [],
      loading: false,
      refetch: vi.fn(),
    };
    render(props({ onNavigate }));
    act(() => buttonWith("Published")?.click());
    expect(element.textContent).toContain("Launch week");
    expect(element.textContent).toContain("delivered");
    act(() => buttonWith("YouTube videos")?.click());
    expect(onNavigate).toHaveBeenCalledWith("accounts", {
      accountId: "yt1",
      youtubeSection: "videos",
    });
    act(() => buttonWith("Facebook posts")?.click());
    expect(onNavigate).toHaveBeenCalledWith("accounts", { accountId: "fb1" });
  });

  it("opens PostInspector when target specifies a campaignId and closes back to posts", () => {
    render(props({ target: { campaignId: "c1" } }));
    expect(element.querySelector(".content-inspector")).not.toBeNull();
    expect(element.textContent).toContain("Launch week");
    expect(element.textContent).toContain("Targets & delivery");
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
    expect(element.textContent).not.toContain("Post not found");
    state.data = {
      ...state.data,
      plannedLoading: false,
      plannedDrafts: [{ ...campaign, id: "old", name: "Old post" }],
    };
    render({ ...screen });
    expect(element.querySelector(".content-inspector")?.textContent).toContain("Old post");
  });

  it("switches views and opens the editor from structured navigation targets", () => {
    render(props({ target: { view: "list" } }));
    expect(element.querySelector(".content-rows")).not.toBeNull();
    render(props({ target: { openNew: true } }));
    expect(element.querySelector('[data-testid="editor"]')).not.toBeNull();
  });

  it("shows one sentence, one primary action and Fill with AI when there are no posts", () => {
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
    buttonWith("Fill with AI")?.click();
    expect(onNavigate).toHaveBeenCalledWith("command", { prompt: "Plan this week's posts" });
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
          at: at(11, 14, 30),
          accountIds: ["x1"],
          platforms: ["x"],
          status: "planned",
        },
      ],
    };
    const request = vi.fn(async () => ({
      program: { approval: { mode: "semi", steps: ["publish"] } },
      occurrences: [{ id: "o1", scheduledAt: at(12, 15) }],
    }));
    render(withRequest(request));
    await drop(3);
    expect(request).toHaveBeenCalledWith("programs.reschedule", {
      id: "pr1",
      occurrenceId: "o1",
      scheduledAt: at(12, 14, 30),
    });
    expect(element.textContent).toContain("Approve the new time in the program review.");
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
    expect(element.textContent).toContain("Drafts and program posts are not shown.");
  });
});
