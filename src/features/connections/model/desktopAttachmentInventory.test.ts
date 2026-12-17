// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import { setComposerAttachments } from "../../sessions/model/draftCache";
import { AttachmentOwnership } from "./attachmentOwnership";
import {
  desktopAttachmentInventory,
  globalDesktopAttachmentInventory,
} from "./desktopAttachmentInventory";
import { savePendingRemoteCommand } from "./remoteOutbox";

const host = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("../public/localHost", () => ({ localHostRequest: host.request }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: () => false }));
const database = vi.hoisted(() => ({ unavailable: false, onRead: vi.fn() }));
vi.mock("./remoteOutboxDatabase", async (original) => ({
  ...(await original<typeof import("./remoteOutboxDatabase")>()),
  readOutboxDatabasePage: async () => {
    if (database.unavailable) throw new Error("storage unavailable");
    database.onRead();
    return { values: [], revision: 0 };
  },
  readOutboxDatabaseRecord: async () => ({ revision: 0 }),
}));
const file = (id: string) => ({
  id,
  name: id,
  kind: "file" as const,
  mimeType: "text/plain",
  size: 1,
});
/** Answers the two Host reads the inventory makes. */
const answer = (drafts: unknown, queues: unknown) =>
  host.request.mockImplementation(async (method: string) =>
    method === "composerDrafts.list" ? { drafts, revision: 1 } : { queues },
  );
const scope = () =>
  new AttachmentOwnership(
    JSON.stringify(["composer", "shell", "main"]),
    "inventory",
    async () => {},
  );
const inventory = () =>
  desktopAttachmentInventory(scope(), "machine", "host", "shell", "project", "queue");
beforeEach(() => {
  database.unavailable = false;
  localStorage.clear();
  vi.clearAllMocks();
  setComposerAttachments("shell", []);
  setComposerAttachments("other", []);
});

it("holds attachment cleanup when durable outbox storage is unavailable", async () => {
  database.unavailable = true;
  answer([], { queue: [] });
  await expect(inventory()).rejects.toThrow("storage unavailable");
});

it("rebuilds the draft and queue references from the Host's saved drafts and queues", async () => {
  answer(
    [
      { sessionId: "shell", draft: { attachments: [file("draft")] } },
      { sessionId: "other", draft: { attachments: [file("elsewhere")] } },
    ],
    { queue: ["queued"] },
  );
  expect(await inventory()).toEqual({ draft: ["draft"], pending: [], "queue:queue": ["queued"] });
  expect(host.request).toHaveBeenCalledWith("queues.attachmentIds", { sessionIds: ["queue"] });
  expect(host.request).toHaveBeenCalledWith("composerDrafts.list", {
    scope: "attachments",
    sessionId: "shell",
  });
});

it("counts a draft edit still waiting in this window as a reference", async () => {
  answer([], {});
  setComposerAttachments("shell", [file("typed-not-saved") as never]);
  expect((await inventory()).draft).toEqual(["typed-not-saved"]);
});

it("keeps the files of unsent messages, of the tab and of its chat", async () => {
  answer(
    [
      { sessionId: "unsent:one:shell", draft: { attachments: [file("tab")] } },
      { sessionId: "unsent:two:chat", draft: { attachments: [file("chat")] } },
      { sessionId: "unsent:three:chat", draft: { attachments: [file("second")] } },
      { sessionId: "unsent:relay-four:chat", draft: { relay: {} } },
      { sessionId: "unsent:five:other", draft: { attachments: [file("elsewhere")] } },
    ],
    {},
  );
  const { draft } = await desktopAttachmentInventory(
    scope(),
    "machine",
    "host",
    "shell",
    "project",
    "queue",
    "chat",
  );
  expect(draft).toEqual(["tab", "chat", "second"]);
});

it.each([
  [null, {}],
  [[{ sessionId: "shell", draft: null }], {}],
  [[{ sessionId: "shell", draft: { attachments: "x" } }], {}],
  [[{ sessionId: "shell", draft: { attachments: [{ id: 42 }] } }], {}],
  [[{ sessionId: "shell", draft: { attachments: [{ id: "x".repeat(129) }] } }], {}],
  [[], null],
  [[], []],
  [[], { queue: null }],
  [[], { queue: [{ id: "lossy" }] }],
  [[], { queue: [""] }],
])("never treats a malformed Host answer as absence: %j %j", async (drafts, queues) => {
  answer(drafts, queues);
  await expect(inventory()).rejects.toThrow();
});

it.each(["chat", "global"])(
  "keeps newly claimed files while the %s inventory waits for the outbox",
  async (kind) => {
    answer([], {});
    database.onRead.mockImplementationOnce(() => setComposerAttachments("shell", [file("new")]));
    const sources = await (kind === "chat"
      ? inventory()
      : globalDesktopAttachmentInventory("shell", "host"));
    expect(sources.draft).toContain("new");
  },
);

it("preserves claims when a Host read fails", async () => {
  host.request.mockRejectedValue(new Error("Host unreachable"));
  const held = scope();
  await held.acquire("draft", ["file"]);
  await expect(
    desktopAttachmentInventory(held, "machine", "host", "shell", "project", "queue"),
  ).rejects.toThrow("Host unreachable");
});

it("combines the Host's references with pending requests from every project of the same host", async () => {
  answer([{ sessionId: "any", draft: { attachments: [file("saved-draft")] } }], {
    any: ["saved-queue"],
  });
  savePendingRemoteCommand(
    "other-project",
    "host",
    {
      type: "send",
      commandId: "global-pending",
      sessionId: "other-session",
      text: "waiting",
      attachments: [file("pending-other-project")],
    },
    "other-shell",
  );
  const sources = await globalDesktopAttachmentInventory("current-shell", "host");
  expect(sources.draft).toContain("saved-draft");
  expect(sources.queues).toEqual(["saved-queue"]);
  expect(sources.pending).toEqual(["pending-other-project"]);
  expect(host.request).toHaveBeenCalledWith("queues.attachmentIds", {});
});
