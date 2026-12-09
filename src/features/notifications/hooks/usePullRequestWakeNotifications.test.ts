import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PullRequestRefreshSnapshot } from "../../../shared/model/host-contracts/pull-requests";

const lead = vi.fn(async () => true);
vi.mock("../../../platform/tauri/workspaceWindows", () => ({ isLeadWindow: () => lead() }));
vi.mock("../../connections/public/connections", () => ({
  remoteSessionFor: (shellId: string) => (shellId === "shell-remote" ? "host-remote" : undefined),
}));
vi.mock("../../connections/public/localHost", () => ({
  localHostSessionRow: (id: string) =>
    id === "listed" ? { cwd: "/repo/listed", projectId: "p", summary: {} } : undefined,
}));
const notify = vi.fn(async (_input: unknown) => true);
vi.mock("../model/notifications", () => ({
  notifyPullRequestWake: (input: unknown) => notify(input),
}));

import type { Session } from "../../sessions";
import { announcePullRequestWakes } from "./usePullRequestWakeNotifications";

type Notice = PullRequestRefreshSnapshot["notices"][number];

function notice(
  seq: number,
  sessionId: string,
  outcome: "failed" | "completed" = "failed",
): Notice {
  return {
    seq,
    at: 1_000 + seq,
    sessionId,
    notification: {
      version: 1,
      linkId: `link-${seq}`,
      ref: { host: "github.com", repo: "acme/app", number: seq },
      url: `https://github.com/acme/app/pull/${seq}`,
      outcome,
      summary: "",
      events:
        outcome === "failed"
          ? [{ kind: "checks-failed", failed: [{ name: "lint" }] }]
          : [{ kind: "merged" }],
      ...(outcome === "completed" ? { stopped: "merged" as const } : {}),
    },
  };
}

const sessions = [
  { id: "open", cwd: "/repo/open" },
  { id: "shell-remote", cwd: "remote://host/repo" },
  { id: "focused", cwd: "/repo/focused" },
] as Session[];

beforeEach(() => {
  vi.clearAllMocks();
  lead.mockResolvedValue(true);
});

describe("announcePullRequestWakes", () => {
  it("announces each woken conversation except the focused one, in the app language", async () => {
    await announcePullRequestWakes(
      [
        notice(1, "open"),
        notice(2, "host-remote", "completed"),
        notice(3, "focused"),
        notice(5, "unknown"),
      ],
      sessions,
      "focused",
    );
    expect(notify.mock.calls.map(([input]) => input)).toEqual([
      {
        session: { id: "open", cwd: "/repo/open" },
        title: "acme/app #1",
        body: "#1: checks failed · lint",
        url: "https://github.com/acme/app/pull/1",
        failed: true,
        occurredAt: 1_001,
      },
      {
        session: { id: "shell-remote", cwd: "remote://host/repo" },
        title: "acme/app #2",
        body: "#2: merged, stopped watching",
        url: "https://github.com/acme/app/pull/2",
        failed: false,
        occurredAt: 1_002,
      },
    ]);
  });

  it("finds a conversation that is not open through the Host's index", async () => {
    await announcePullRequestWakes([notice(4, "listed")], sessions, undefined);
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ session: { id: "listed", cwd: "/repo/listed" } }),
    );
  });

  it("skips the focused remote conversation by its Host session id", async () => {
    await announcePullRequestWakes([notice(2, "host-remote")], sessions, "shell-remote");
    expect(notify).not.toHaveBeenCalled();
  });

  it("announces a finished review guide for its project, with no conversation", async () => {
    const guide = (seq: number): Notice => {
      const { sessionId: _none, ...rest } = notice(seq, "");
      return {
        ...rest,
        notification: { ...rest.notification, linkId: `review-guide:${seq}`, outcome: "completed" },
      };
    };
    await announcePullRequestWakes([guide(6)], sessions, "focused", ["/repo/open"]);
    expect(notify).toHaveBeenCalledExactlyOnceWith({
      cwd: "/repo/open",
      title: "acme/app #6",
      body: "Review guide ready",
      url: "https://github.com/acme/app/pull/6",
      failed: false,
      occurredAt: 1_006,
    });
    notify.mockClear();
    // Without a checkout of the project there is nothing to name it by.
    await announcePullRequestWakes([guide(7)], sessions, undefined, []);
    expect(notify).not.toHaveBeenCalled();
  });

  it("leaves announcing to the lead window", async () => {
    lead.mockResolvedValue(false);
    await announcePullRequestWakes([notice(1, "open")], sessions, undefined);
    expect(notify).not.toHaveBeenCalled();
  });
});
