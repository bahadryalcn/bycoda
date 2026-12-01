import { beforeEach, expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({
  chats: new Set<string>(),
  created: new Set<string>(),
  creating: new Set<string>(),
  tasks: new Set<string>(),
  discard: vi.fn(),
  confirm: vi.fn(),
}));
vi.mock("../../../features/connections/model/connections", () => ({
  remoteSessionFor: (id: string) => (seen.chats.has(id) ? "chat" : undefined),
}));
vi.mock("../../../features/connections/model/remoteCreateIntent", () => ({
  remoteCreateIntent: (id: string) => (seen.creating.has(id) ? { shellId: id } : undefined),
}));
vi.mock("../../../features/connections/model/sessionExecutionBinding", () => ({
  hostSessionBinding: ({ id }: { id: string }) => ({ created: seen.created.has(id) }),
}));
vi.mock("../../../features/connections/model/keptTasks", () => ({
  hasRunningTask: (id: string) => seen.tasks.has(id),
  discardRunningTasks: seen.discard,
}));
vi.mock("../../../shared/model/appConfirm", () => ({ confirmInApp: seen.confirm }));

import { beginSend } from "../../../features/connections/model/sendInProgress";
import { hasUnsentRows, markUnsentRow } from "../../../features/sessions/model/draftCache";
import { clearLostUnsent, closeUnlessUnsent, panesLosingUnsent } from "./unsentClose";

const tabs = ["blank", "bound", "local", "creating", "unsent"];
beforeEach(() => {
  seen.chats = new Set(["bound"]);
  seen.created = new Set(["local"]);
  seen.creating = new Set(["creating"]);
  seen.tasks = new Set();
  seen.discard.mockReset();
  seen.confirm.mockReset();
  for (const id of ["bound", "local", "unsent"]) markUnsentRow(`unsent:message:${id}`, true);
});

it("finds only panes whose message cannot be reached again", () => {
  expect(panesLosingUnsent(tabs)).toEqual(["creating", "unsent"]);
});

it("asks first, keeps everything on Cancel, and deletes only what is lost", async () => {
  const close = vi.fn(() => true);
  seen.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  closeUnlessUnsent(["unsent", "bound"], close);
  await vi.waitFor(() => expect(seen.confirm).toHaveBeenCalledTimes(1));
  await Promise.resolve();
  expect([close.mock.calls.length, hasUnsentRows("unsent")]).toEqual([0, true]);
  closeUnlessUnsent(["unsent", "bound"], close);
  await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  expect([hasUnsentRows("unsent"), hasUnsentRows("bound")]).toEqual([false, true]);
});

it("deletes nothing when the pane could not be closed after the question", async () => {
  seen.confirm.mockResolvedValue(true);
  const close = vi.fn(() => false);
  closeUnlessUnsent(["unsent"], close);
  await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  expect(hasUnsentRows("unsent")).toBe(true);
});

it("keeps the messages of a chat that was created while the pane closed", () => {
  seen.chats.add("unsent");
  clearLostUnsent(["unsent"]);
  expect(hasUnsentRows("unsent")).toBe(true);
});

it("asks again when another pane becomes unsent during the question", async () => {
  const close = vi.fn(() => true);
  seen.confirm
    .mockImplementationOnce(async () => {
      seen.creating.add("blank");
      return true;
    })
    .mockResolvedValueOnce(false);
  closeUnlessUnsent(["unsent", "blank"], close);
  await vi.waitFor(() => expect(seen.confirm).toHaveBeenCalledTimes(2));
  expect(close).not.toHaveBeenCalled();
  closeUnlessUnsent(["bound"], close);
  expect(close).toHaveBeenCalledTimes(1);
});

it("asks about a message that is being prepared", () => {
  const end = beginSend("blank");
  expect(panesLosingUnsent(["blank"])).toEqual(["blank"]);
  end();
  expect(panesLosingUnsent(["blank"])).toEqual([]);
});

it("asks about a running /task, and gives it up only after the tab has closed", async () => {
  seen.tasks = new Set(["blank", "bound"]);
  expect(panesLosingUnsent(["blank", "bound"])).toEqual(["blank"]);
  seen.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const close = vi.fn(() => {
    expect(seen.discard).not.toHaveBeenCalled();
    return true;
  });
  closeUnlessUnsent(["blank"], close);
  await vi.waitFor(() => expect(seen.confirm).toHaveBeenCalledTimes(1));
  await Promise.resolve();
  expect(seen.discard).not.toHaveBeenCalled();
  closeUnlessUnsent(["blank"], close);
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(seen.discard).toHaveBeenCalledExactlyOnceWith("blank");
  expect(seen.confirm.mock.calls[0]![0].message).toContain("may still start a chat or create");
});
