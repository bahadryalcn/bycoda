// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

type DataState = {
  snapshot?: unknown;
  programs: unknown[];
  loading: boolean;
  programsLoading?: boolean;
  error?: unknown;
  refetch: () => void;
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
    const refetch = vi.fn();
    state.data = {
      snapshot: undefined,
      programs: [],
      loading: false,
      error: new Error("offline"),
      refetch,
    };
    render(props());
    expect(element.textContent).toContain("Could not load posts.");
    buttonWith("Try again")?.click();
    expect(refetch).toHaveBeenCalled();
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

  it("opens the editor preloaded with shifted scheduledAt when a calendar post is dropped on a future day", () => {
    vi.useFakeTimers();
    const now = new Date(2026, 10, 11, 10, 0).getTime(); // Wednesday Nov 11
    vi.setSystemTime(now);
    const originalAt = new Date(2026, 10, 11, 14, 30).getTime();
    const scheduledCampaign = {
      ...campaign,
      variants: [
        { accountId: "x1", text: "Hello", media: [], scheduledAt: originalAt, factIds: [] },
      ],
    };
    const scheduledJob = {
      ...farJob,
      scheduledAt: originalAt,
    };
    state.data = {
      snapshot: { ...snapshot, campaigns: [scheduledCampaign] },
      programs: [],
      loading: false,
      refetch: vi.fn(),
      scheduledJobs: [scheduledJob],
      scheduledCampaigns: [scheduledCampaign],
    } as DataState;
    try {
      render(props());
      const entryHost = element.querySelector<HTMLElement>(".content-chip-host")!;
      // Thursday Nov 12 is index 3 (week starts Monday Nov 9).
      const thursdayCell = element.querySelectorAll<HTMLElement>(".content-day")[3]!;
      const dragData = new Map<string, string>();
      const makeDragEvent = (type: string) => {
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperty(event, "dataTransfer", {
          value: {
            effectAllowed: "",
            dropEffect: "",
            setData: (key: string, val: string) => dragData.set(key, val),
            getData: (key: string) => dragData.get(key) ?? "",
          },
        });
        return event;
      };
      act(() => {
        entryHost.dispatchEvent(makeDragEvent("dragstart"));
      });
      act(() => {
        thursdayCell.dispatchEvent(makeDragEvent("dragover"));
        thursdayCell.dispatchEvent(makeDragEvent("drop"));
      });
      expect(element.querySelector('[data-testid="editor"]')).not.toBeNull();
      expect(editorProps.current?.draft?.campaignId).toBe("c1");
      expect(editorProps.current?.draft?.when).toBe("later");
      expect(editorProps.current?.draft?.scheduledAt).toBe("2026-11-12T14:30");
    } finally {
      vi.useRealTimers();
    }
  });
});
