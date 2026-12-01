import { expect, it } from "vitest";
import type { HostSessionSummary } from "../../../features/connections/model/protocol";
import type { RemoteRailSession } from "../../../features/connections/model/remoteRailSessions";
import { newListedRequests } from "./useLiveAgentAnnouncements";

const row = (session: Partial<HostSessionSummary> = {}, fresh = true): RemoteRailSession => ({
  project: "remote://env/home/me/shop",
  fresh,
  session: {
    id: "asking",
    projectId: "shop",
    revision: 1,
    runId: "run",
    status: "running",
    updatedAt: 10,
    title: "Shop",
    harness: "claude",
    needsInput: true,
    inputKind: "question",
    widgetContext: { questionPrompt: "Which colour?" },
    ...session,
  },
});
const ids = (rows: RemoteRailSession[]) => rows.map(({ session }) => session.id);

it("announces a request once, the next one again, and nothing after a reconnect", () => {
  const waiting = new Map<string, string>();
  expect(ids(newListedRequests([row()], waiting))).toEqual(["asking"]);
  expect(newListedRequests([row({ updatedAt: 20 })], waiting)).toEqual([]);
  // The link drops: the cached list says nothing, and the same question comes back.
  expect(newListedRequests([row({ needsInput: false }, false)], waiting)).toEqual([]);
  expect(newListedRequests([row()], waiting)).toEqual([]);
  const next = row({ widgetContext: { questionPrompt: "Which size?" } });
  expect(ids(newListedRequests([next], waiting))).toEqual(["asking"]);
});

it("forgets an answered request and skips archived sessions and drafts", () => {
  const waiting = new Map<string, string>();
  newListedRequests([row()], waiting);
  newListedRequests([row({ needsInput: false, inputKind: undefined })], waiting);
  expect(waiting.size).toBe(0);
  expect(ids(newListedRequests([row()], waiting))).toEqual(["asking"]);
  expect(newListedRequests([row({ archived: true })], new Map())).toEqual([]);
  expect(newListedRequests([row({ draft: true })], new Map())).toEqual([]);
});
