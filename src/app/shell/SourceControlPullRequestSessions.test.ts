// @vitest-environment happy-dom
import { act, createElement, useContext } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { SessionSummary } from "../../features/sessions/data/sessionStore";
import {
  PullRequestSessionsContext,
  type PullRequestSessions,
} from "../../features/source-control/ui/PullRequestSessionsContext";

vi.mock("../../features/connections/public/useRemoteSessionBinding", () => ({
  useRemoteSessionBindings: () => ({
    sessionFor: (id: string) => (id === "tab" ? "host-session" : undefined),
  }),
}));
vi.mock("../../features/pull-requests/public/sessionBadge", async (original) => ({
  ...(await original<object>()),
  useProjectPullRequestSummaries: () =>
    new Map([["host-session", [{ repo: "Bycoda/Bycoda", number: 7 }]]]),
}));

import { SourceControlPullRequestSessions } from "./SourceControlPullRequestSessions";

const session = (id: string, extra: object = {}) =>
  ({ id, cwd: "/repo", title: id, harness: "codex", ...extra }) as unknown as SessionSummary;
const pr = (number: number) => ({ kind: "pr", repo: "bycoda/bycoda", number, url: "" });

it("finds the sessions of a pull request by either link and puts waiting ones first", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let value: PullRequestSessions | null = null;
  const Probe = () => {
    value = useContext(PullRequestSessionsContext);
    return null;
  };
  const repair = vi.fn(async () => {});
  const root = createRoot(document.createElement("div"));
  await act(async () =>
    root.render(
      createElement(SourceControlPullRequestSessions, {
        cwd: "/repo",
        sessions: [
          session("finished", { linkedWorkItem: pr(7) }),
          session("tab"),
          session("asks", { linkedWorkItem: pr(7) }),
          session("archived", { linkedWorkItem: pr(7), archived: true }),
          session("other", { linkedWorkItem: pr(8) }),
        ],
        busyIds: new Set(["tab"]),
        approvalIds: new Set(["asks"]),
        onOpenSession: () => {},
        onRepairChecks: repair,
        children: createElement(Probe),
      }),
    ),
  );
  const shell = value as PullRequestSessions | null;
  const ref = { repo: "bycoda/bycoda", number: 7 };
  expect(shell!.linked(ref).map(({ id, status }) => [id, status])).toEqual([
    ["asks", "approval"],
    ["tab", "working"],
    ["finished", "done"],
  ]);
  const request = { text: "", prompt: "", target: { ...ref, headOid: "a", checks: [] } };
  await shell!.repair!.onStart({ ...ref, title: "PR", url: "https://x" }, request, "tab");
  expect(repair).toHaveBeenCalledWith(
    expect.objectContaining({ kind: "pr", projectPath: "/repo", number: 7 }),
    request,
    "tab",
  );
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});
