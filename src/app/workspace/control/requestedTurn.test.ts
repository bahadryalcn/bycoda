import { beforeEach, expect, it, vi } from "vitest";
import { newSession, type Session } from "../../../features/sessions/model/session";
import { resetSessionsStore, setSessions } from "../../../features/sessions/model/sessionsStore";
import { appRequestCommandId } from "../../../shared/lib/id/appRequestId";

const host = vi.hoisted(() => ({ record: vi.fn(), read: vi.fn() }));
vi.mock("./appRequest", () => ({
  readAppRequest: host.record,
  readStartedSession: host.read,
}));

import { watchRequestedTurn } from "./requestedTurn";

let chat: Session;
let blocks: object[];
const change = (patch: Partial<Session>) =>
  setSessions((sessions) => sessions.map((entry) => ({ ...entry, ...patch })));

beforeEach(async () => {
  chat = newSession("codex", "/shop");
  resetSessionsStore([chat]);
  blocks = [
    {
      id: await appRequestCommandId(chat.id, "request"),
      role: "user",
      text: "Fix 1 failed CI check",
    },
  ];
  host.record.mockReset().mockResolvedValue({ receipt: { runId: "run" } });
  host.read.mockReset().mockImplementation(async () => ({
    status: "running",
    runId: "run",
    session: { id: chat.id, blocks },
  }));
});

it("reports the end once, from the Host's copy", async () => {
  const ended = vi.fn();
  watchRequestedTurn(chat, "request", ended);
  await vi.waitFor(() => expect(host.read).toHaveBeenCalledOnce());
  change({ busy: true });
  expect(host.read).toHaveBeenCalledOnce();
  expect(ended).not.toHaveBeenCalled();

  host.read.mockRejectedValueOnce(new Error("offline"));
  change({ busy: false });
  await vi.waitFor(() => expect(host.read).toHaveBeenCalledTimes(2));
  // The end arrives with a later change of the idle chat.
  await new Promise((resolve) => setTimeout(resolve));
  host.read.mockResolvedValue({
    status: "idle",
    runId: "run",
    session: { id: chat.id, blocks: [...blocks, { id: "a", role: "assistant", text: "Fixed" }] },
  });
  change({ title: "Fix CI" });
  await vi.waitFor(() => expect(ended).toHaveBeenCalledExactlyOnceWith("completed"));
  change({ title: "Later" });
  await new Promise((resolve) => setTimeout(resolve));
  expect(ended).toHaveBeenCalledOnce();
});
