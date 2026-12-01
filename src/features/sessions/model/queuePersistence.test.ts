import { describe, expect, it } from "vitest";
import {
  MAX_PERSISTED_ATTACHMENT_CHARS,
  hasMissingAttachment,
  markMissingAttachments,
  persistableQueue,
  restoreQueuedMessages,
  withoutMissingAttachments,
} from "./queuePersistence";
import type { Attachment, QueuedMessage } from "./session";
import { persistableDraft, restoreDraft, settleRestoredDraft } from "./draftPersistence";
import { MESSAGE_AUTHORS } from "./messageAuthors.test-support";

function file(patch: Partial<Attachment> = {}): Attachment {
  return { id: "f1", name: "a.txt", mimeType: "text/plain", kind: "file", size: 3, ...patch };
}

function message(patch: Partial<QueuedMessage> = {}): QueuedMessage {
  return { id: "q1", text: "hello", attachments: [], ...patch };
}

it("retains original queue intent generations and leaves legacy rows unbound through restart", () => {
  const rows = [message({ authorityGeneration: 2 }), message({ id: "legacy" })];
  const restored = restoreQueuedMessages(persistableQueue(rows));
  expect(restored).toEqual(rows);
  expect(restored[1]).not.toHaveProperty("authorityGeneration");
});

it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "2", null])(
  "fails closed on malformed queue generation %s without silently omitting a retained message",
  (generation) => {
    const rows = [message({ authorityGeneration: generation as number })];
    expect(() => persistableQueue(rows)).toThrow("kept for recovery");
    expect(() => restoreQueuedMessages(rows)).toThrow("kept for recovery");
    expect(rows[0].text).toBe("hello");
  },
);

it("preserves the unknown-delivery hold across persistence and restore", () => {
  const queue = [message({ deliveryUnknown: true })];
  expect(restoreQueuedMessages(persistableQueue(queue))).toEqual(queue);
});

it("keeps the delegation author of a system-authored row through restore", () => {
  const author = { kind: "delegation", runId: "r1", title: "Check", reason: "completion" } as const;
  const queue = [message({ author })];
  expect(restoreQueuedMessages(persistableQueue(queue))).toEqual(queue);
});

it("keeps the approved conversation sender through queue persistence", () => {
  const author = {
    kind: "conversation",
    id: "source",
    name: "Source",
    reason: "message",
    operationId: "approved-request",
  } as const;
  const queue = [message({ author })];
  expect(restoreQueuedMessages(persistableQueue(queue))).toEqual(queue);
});

it("retains Assistant Room follow-up provenance without presenting it as a kickoff", () => {
  const author = {
    kind: "assistant-room",
    threadId: "room",
    name: "Assistant",
    reason: "message",
    operationId: "approved-request",
  } as const;
  const queue = [message({ author })];
  expect(restoreQueuedMessages(persistableQueue(queue))).toEqual(queue);
});

it("keeps every author and never turns an unreadable one into the owner", () => {
  for (const author of MESSAGE_AUTHORS) {
    const queue = [message({ author })];
    expect(restoreQueuedMessages(persistableQueue(queue))).toEqual(queue);
  }
  const unreadable = { ...message(), author: { kind: "unheard of", name: "Shop" } };
  expect(restoreQueuedMessages([unreadable, { ...message(), author: null }])).toEqual([]);
});

it("persists a shared attachment's host identity and does not probe its path on another PC", async () => {
  const saved = persistableQueue([
    message({ attachments: [file({ path: "/host/upload", hostEnvironmentId: "host" })] }),
  ]);
  const restored = restoreQueuedMessages(saved);
  expect(restored[0].attachments[0].hostEnvironmentId).toBe("host");
  const probe = async () => {
    throw new Error("Foreign paths must not be inspected locally");
  };
  expect(await markMissingAttachments(restored, probe)).toBe(restored);
});

it("keeps a file that only the Host has through a save and a restore", async () => {
  const file: Attachment = {
    id: "host-file",
    name: "note.txt",
    mimeType: "text/plain",
    kind: "file",
    size: 5,
    hostEnvironmentId: "shop-host",
  };
  const draft = { text: "Look at this", attachments: [file], mcpTags: [], sourceDraftId: "saved" };
  const restored = restoreDraft(JSON.parse(JSON.stringify(persistableDraft(draft))))!;
  const settled = await settleRestoredDraft(restored, async () => new Set());
  expect(settled).toMatchObject({ dropped: [], draft: { attachments: [file] } });
  // One that was lost before stays lost.
  const lost = persistableDraft({ ...draft, attachments: [{ ...file, missing: true }] });
  expect(lost?.attachments).toMatchObject([{ missing: true }]);
});

describe("persistableQueue", () => {
  it("restores the selected provider account and rejects malformed account IDs", () => {
    const modelTarget = {
      harness: "codex" as const,
      model: "gpt-5",
      modelSettings: {},
      providerAccountId: "account-1",
    };
    expect(
      restoreQueuedMessages(persistableQueue([message({ modelTarget })]))[0].modelTarget,
    ).toEqual(modelTarget);
    expect(
      restoreQueuedMessages([
        message({ modelTarget: { ...modelTarget, providerAccountId: 42 as unknown as string } }),
      ]),
    ).toEqual([]);
  });
  it("restores each row's original model and effort without sharing settings", () => {
    const modelTarget = {
      harness: "codex" as const,
      model: "gpt-5",
      modelSettings: { effort: "high" },
    };
    const saved = persistableQueue([message({ modelTarget })]);
    modelTarget.modelSettings.effort = "low";
    const restored = restoreQueuedMessages(saved);
    expect(restored[0].modelTarget?.modelSettings).toEqual({ effort: "high" });
    expect(
      restoreQueuedMessages([
        {
          ...message(),
          modelTarget: { ...modelTarget, modelSettings: { effort: 123 } },
        },
      ]),
    ).toEqual([]);
    expect(restoreQueuedMessages([message()])).toEqual([message()]);
  });
  it("keeps nothing for an empty queue", () => {
    expect(persistableQueue(undefined)).toBeNull();
    expect(persistableQueue([])).toBeNull();
  });

  it("keeps order, text, intent and cards, and drops object URLs", () => {
    const saved = persistableQueue([
      message({ id: "q2", text: "two", intent: "plan" }),
      message({
        id: "q1",
        attachments: [file({ path: "/tmp/a.txt", previewUrl: "blob:x", copyFromPath: true })],
        handoffCard: { from: "claude", to: "codex", brief: "b" },
      }),
    ]);
    expect(saved?.map((entry) => entry.id)).toEqual(["q2", "q1"]);
    expect(saved?.[0].intent).toBe("plan");
    expect(saved?.[1].handoffCard?.to).toBe("codex");
    expect(saved?.[1].attachments[0]).toEqual(file({ path: "/tmp/a.txt" }));
  });

  it("keeps only the path of a file, and the payload of a small pasted image", () => {
    const saved = persistableQueue([
      message({
        attachments: [
          file({ id: "p", kind: "image", path: "/tmp/p.png", data: "AAAA" }),
          file({ id: "d", kind: "image", data: "BBBB", previewUrl: "blob:y" }),
        ],
      }),
    ]);
    expect(saved?.[0].attachments[0]).not.toHaveProperty("data");
    expect(saved?.[0].attachments[1]).toMatchObject({ id: "d", data: "BBBB" });
    expect(saved?.[0].attachments[1]).not.toHaveProperty("previewUrl");
  });

  it("keeps only a marker for a payload the caller stores elsewhere", () => {
    const saved = persistableQueue([
      message({
        attachments: [
          file({ id: "x", kind: "image", externalPayload: true }),
          file({ id: "y", kind: "image", externalPayload: true, missing: true }),
        ],
      }),
    ]);
    expect(saved?.[0].attachments[0]).toMatchObject({ id: "x", externalPayload: true });
    expect(saved?.[0].attachments[0]).not.toHaveProperty("missing");
    expect(saved?.[0].attachments[1]).toMatchObject({ id: "y", missing: true });
    expect(saved?.[0].attachments[1]).not.toHaveProperty("externalPayload");
  });

  it("marks an attachment that cannot come back instead of dropping it", () => {
    const saved = persistableQueue([
      message({
        attachments: [
          file({ id: "gone", kind: "image" }),
          file({ id: "big", kind: "image", data: "x".repeat(MAX_PERSISTED_ATTACHMENT_CHARS + 1) }),
        ],
      }),
    ]);
    expect(saved?.[0].attachments.map((entry) => entry.missing)).toEqual([true, true]);
  });
});

describe("restoreQueuedMessages", () => {
  it("round-trips what was saved", () => {
    const original = [
      message({ id: "q1", attachments: [file({ path: "/tmp/a.txt" })], intent: "orchestrate" }),
      message({ id: "q2", text: "two" }),
    ];
    const raw = JSON.parse(JSON.stringify(persistableQueue(original)));
    expect(restoreQueuedMessages(raw)).toEqual(original);
  });

  it("drops rows and attachments that do not fit, without throwing", () => {
    expect(restoreQueuedMessages("nope")).toEqual([]);
    const restored = restoreQueuedMessages([
      null,
      { id: 1, text: "bad id" },
      { id: "empty", text: "  ", attachments: [] },
      { id: "ok", text: "kept", attachments: [{ id: "x" }, file({ path: "/p" })], intent: "weird" },
    ]);
    expect(restored).toHaveLength(1);
    expect(restored[0].attachments).toEqual([file({ path: "/p" })]);
    expect(restored[0]).not.toHaveProperty("intent");
  });
});

describe("markMissingAttachments", () => {
  const queue = [
    message({ attachments: [file({ id: "a", path: "/here" }), file({ id: "b", path: "/gone" })] }),
  ];

  it("flags only the paths that no longer exist", async () => {
    const marked = await markMissingAttachments(queue, async () => new Set(["/here"]));
    expect(marked[0].attachments.map((entry) => entry.missing)).toEqual([undefined, true]);
    expect(hasMissingAttachment(marked[0])).toBe(true);
  });

  it("unblocks a restored file while preserving a missing inline attachment", async () => {
    const saved = persistableQueue([
      message({ attachments: [file({ path: "/returned", missing: true })] }),
    ]);
    const restored = restoreQueuedMessages(saved);
    const checked = await markMissingAttachments(restored, async () => new Set(["/returned"]));
    expect(hasMissingAttachment(checked[0])).toBe(false);
    expect(checked[0].attachments[0].path).toBe("/returned");
    const mixed = [
      {
        ...restored[0],
        attachments: [...restored[0].attachments, file({ id: "inline", missing: true })],
      },
    ];
    const rechecked = await markMissingAttachments(mixed, async () => new Set(["/returned"]));
    expect(rechecked[0].attachments.map((entry) => entry.missing)).toEqual([undefined, true]);
  });

  it("keeps attachments untouched when existence cannot be checked", async () => {
    const marked = await markMissingAttachments(queue, async () => {
      throw new Error("offline");
    });
    expect(marked).toBe(queue);
  });

  it("does not ask when nothing is on disk", async () => {
    const plain = [message()];
    let asked = false;
    await markMissingAttachments(plain, async () => {
      asked = true;
      return new Set();
    });
    expect(asked).toBe(false);
  });
});

/** The generated token form: words joined by no-break spaces, then the size. */
const tok = (kind: "Image" | "File", n: number, size = "1 B") =>
  `[${kind}\u00a0${n}\u00a0·\u00a0${size.replace(" ", "\u00a0")}]`;

describe("withoutMissingAttachments", () => {
  it("drops gone files with their tokens and renumbers the rest", () => {
    const edited = withoutMissingAttachments(
      message({
        text: "compare [file1] and [file2]",
        attachments: [file({ id: "a", missing: true }), file({ id: "b", path: "/b" })],
      }),
    );
    expect(edited.attachments.map((entry) => entry.id)).toEqual(["b"]);
    expect(edited.text).toBe(`compare and ${tok("File", 1, "3 B")}`);
  });
});

describe("pasted bytes next to an external-payload marker", () => {
  it("saves the bytes, not only the marker, for file-backed callers", () => {
    const rows = [
      message({ attachments: [file({ kind: "image", data: "AAAA", externalPayload: true })] }),
    ];
    const saved = persistableQueue(rows)![0].attachments[0];
    expect(saved.data).toBe("AAAA");
    expect(saved).not.toHaveProperty("missing");
  });

  it("keeps a marker that has no bytes yet", () => {
    const rows = [message({ attachments: [file({ kind: "image", externalPayload: true })] })];
    expect(persistableQueue(rows)![0].attachments[0]).toMatchObject({ externalPayload: true });
  });
});
