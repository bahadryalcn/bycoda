import { createHook } from "node:async_hooks";
import { expect, it, vi } from "vitest";
import {
  downloadPreview,
  bindRemoteAttachmentReaders,
  PREVIEW_BUDGET_BYTES,
  withRemoteAttachmentPreviews,
} from "./remoteAttachmentPreviews";
import type { HostSession } from "./protocol";

const uploadId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const snapshot = (): HostSession => ({
  projectId: "project",
  revision: 1,
  updatedAt: 0,
  status: "idle",
  session: {
    id: "session",
    cwd: "/repo",
    harness: "codex",
    model: "codex:test",
    modelSettings: {},
    runtimeMode: "supervised",
    title: "Image",
    blocks: [
      {
        id: "turn",
        role: "user",
        text: "Look",
        attachments: [
          {
            id: uploadId(1),
            name: "shot.png",
            mimeType: "image/png",
            kind: "image",
            size: 5,
            path: "/host/image",
          },
        ],
      },
    ],
  },
});

it.each(["report.pdf", "report.xlsx", "report.csv", "demo.mp4"])(
  "binds %s before first display without downloading it",
  async (name) => {
    const value = snapshot();
    value.session.blocks[0].attachments![0] = {
      id: uploadId(2),
      name,
      kind: "file",
      mimeType: "application/octet-stream",
      size: 5,
      path: "/host/private/opaque-id",
    };
    const read = vi.fn(async () => ({ offset: 5, size: 5, data: btoa("owner") }));
    const bound = bindRemoteAttachmentReaders(`first-${name}`, value, read);
    const attachment = bound.session.blocks[0].attachments![0];
    expect(attachment.loadPreview).toBeTypeOf("function");
    expect(attachment.path).toBe("/host/private/opaque-id");
    expect(read).not.toHaveBeenCalled();
    expect(bindRemoteAttachmentReaders(`first-${name}`, bound, read)).toBe(bound);
    const ready = await withRemoteAttachmentPreviews(`first-${name}`, bound, undefined, read);
    expect(read).not.toHaveBeenCalled();
    expect(await ready.session.blocks[0].attachments![0].loadPreview!()).toBe(btoa("owner"));
    expect(read).toHaveBeenCalledWith({ sessionId: "session", id: uploadId(2), offset: 0 });
  },
);

it.each(["demo.mp4", "demo.GIF"])("requests large %s only on explicit open", async (name) => {
  const value = snapshot();
  const file = value.session.blocks[0].attachments![0];
  const size = 32 * 1024 * 1024;
  Object.assign(file, { name, size });
  const read = vi.fn().mockRejectedValue(new Error("test reader reached"));
  const bound = bindRemoteAttachmentReaders(name, value, read);
  expect(read).not.toHaveBeenCalled();
  await expect(bound.session.blocks[0].attachments![0].loadPreview!()).rejects.toThrow(
    "test reader reached",
  );
  expect(read).toHaveBeenCalledOnce();
});

it("rejects oversized document metadata without invoking the host reader", async () => {
  const value = snapshot();
  value.session.blocks[0].attachments![0] = {
    id: "too-large",
    name: "report.pdf",
    kind: "file",
    mimeType: "application/pdf",
    size: 25 * 1024 * 1024 + 1,
    path: "/host/large.pdf",
  };
  const read = vi.fn();
  const bound = bindRemoteAttachmentReaders("large-document", value, read);
  await expect(bound.session.blocks[0].attachments![0].loadPreview!()).rejects.toThrow(
    "maximum 25 MB",
  );
  expect(read).not.toHaveBeenCalled();
});

it("rejects a chunk larger than its declared bytes before base64 decoding", async () => {
  const value = snapshot();
  value.session.blocks[0].attachments![0] = {
    id: uploadId(3),
    name: "report.pdf",
    kind: "file",
    mimeType: "application/pdf",
    size: 5,
    path: "/host/report.pdf",
  };
  const read = vi.fn(async () => ({ offset: 5, size: 5, data: "a".repeat(200) }));
  const bound = bindRemoteAttachmentReaders("bad-document", value, read);
  const decode = vi.spyOn(globalThis, "atob");
  try {
    await expect(bound.session.blocks[0].attachments![0].loadPreview!()).rejects.toThrow(
      "Invalid image transfer",
    );
    expect(decode).not.toHaveBeenCalled();
  } finally {
    decode.mockRestore();
  }
});

it("keeps simultaneous same-named documents isolated by owning machine", async () => {
  const value = snapshot();
  value.session.blocks[0].attachments![0] = {
    id: uploadId(4),
    name: "report.pdf",
    kind: "file",
    mimeType: "application/pdf",
    size: 5,
    path: "/same/report.pdf",
  };
  const macRead = vi.fn(async () => ({ offset: 5, size: 5, data: btoa("mac!!") }));
  const linuxRead = vi.fn(async () => ({ offset: 5, size: 5, data: btoa("linux") }));
  const mac = bindRemoteAttachmentReaders("document-mac", value, macRead);
  const linux = bindRemoteAttachmentReaders("document-linux", value, linuxRead);
  const results = await Promise.all([
    mac.session.blocks[0].attachments![0].loadPreview!(),
    linux.session.blocks[0].attachments![0].loadPreview!(),
  ]);
  expect(results).toEqual([btoa("mac!!"), btoa("linux")]);
  expect(macRead).toHaveBeenCalledOnce();
  expect(linuxRead).toHaveBeenCalledOnce();
});

it("downloads generated images through the session chunk reader and reuses them", async () => {
  const value = snapshot();
  value.session.blocks = [
    {
      id: "generated",
      role: "image",
      text: "",
      image: {
        path: `/host/attachments/${uploadId(5)}`,
        name: "result.png",
        mimeType: "image/png",
        size: 3,
      },
    },
  ];
  const read = vi.fn(async () => ({ offset: 3, size: 3, data: btoa("png") }));
  const first = await withRemoteAttachmentPreviews("generated-machine", value, undefined, read);
  expect(read).toHaveBeenCalledWith({
    sessionId: "session",
    id: "generated",
    offset: 0,
  });
  expect(first.session.blocks[0].image?.data).toBe(btoa("png"));
  const next = await withRemoteAttachmentPreviews("generated-machine", value, first, read);
  expect(next.session.blocks[0].image?.data).toBe(btoa("png"));
  expect(read).toHaveBeenCalledTimes(1);
});

it("reopens image previews from chunks and reuses bytes on subsequent syncs", async () => {
  const read = vi.fn(async ({ offset }: { offset: number }) =>
    offset === 0
      ? { offset: 3, size: 5, data: btoa("abc") }
      : { offset: 5, size: 5, data: btoa("de") },
  );
  const first = await withRemoteAttachmentPreviews("machine", snapshot(), undefined, read);
  expect(first.session.blocks[0].attachments?.[0].data).toBe(btoa("abcde"));
  expect(read).toHaveBeenCalledTimes(2);
  const next = await withRemoteAttachmentPreviews("machine", snapshot(), first, read);
  expect(next.session.blocks[0].attachments?.[0].data).toBe(btoa("abcde"));
  expect(read).toHaveBeenCalledTimes(2);
});

it("promotes an opened preview ahead of queued prefetches without a second read", async () => {
  const order: number[] = [];
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const start = (i: number, manual = false) =>
    downloadPreview(
      "priority",
      "chat",
      { id: uploadId(i), size: 1, path: "/file" },
      async () => {
        order.push(i);
        if (i < 3) await held;
        return { data: "YQ==", offset: 1, size: 1 };
      },
      manual,
    );
  const work = [start(1), start(2), start(3), start(4), start(4, true)];
  release();
  await Promise.all(work);
  expect(order).toEqual([1, 2, 4, 3]);
});

it("does not spend the next page's preview budget on known missing images", async () => {
  const value = snapshot();
  const file = value.session.blocks[0].attachments![0];
  value.session.blocks[0].attachments = Array.from({ length: 33 }, (_, i) => ({
    ...file,
    id: uploadId(i),
  }));
  const read = vi.fn(async () => {
    throw new Error("Attachment file is missing on this machine.");
  });
  await withRemoteAttachmentPreviews("budget", value, undefined, read);
  expect(read).toHaveBeenCalledTimes(32);
  await withRemoteAttachmentPreviews("budget", value, undefined, read);
  expect(read).toHaveBeenCalledTimes(33);
});

it("leaves unavailable previews on demand across syncs and can retry after restoration", async () => {
  const value = snapshot();
  const file = value.session.blocks[0].attachments![0];
  file.deferPreview = true;
  const read = vi
    .fn()
    .mockRejectedValueOnce(new Error("Attachment file is missing on this machine."))
    .mockResolvedValue({ data: btoa("saved"), size: 5, offset: 5 });
  const bound = await withRemoteAttachmentPreviews("legacy", value, undefined, read);
  const reader = bound.session.blocks[0].attachments![0].loadPreview!;
  expect(read).not.toHaveBeenCalled();
  await expect(reader()).rejects.toThrow("missing");
  await withRemoteAttachmentPreviews("legacy", value, bound, read);
  expect(read).toHaveBeenCalledOnce();
  expect(await reader()).toBe(btoa("saved"));
});

it("keeps the transcript available when an image is missing", async () => {
  const value = snapshot();
  const read = vi.fn(async () => {
    throw new Error("Image no longer available");
  });
  const result = await withRemoteAttachmentPreviews("machine", value, undefined, read);
  expect(result.session.blocks[0].text).toBe(value.session.blocks[0].text);
  expect(result.session.blocks[0].attachments?.[0].loadPreview).toBeTypeOf("function");
});

it("asks once for an image the Host answered it does not hold", async () => {
  vi.useFakeTimers();
  try {
    // The native layer forwards the Host refusal as text, as an Error or a bare string.
    const read = vi.fn(async (): Promise<never> => {
      throw "Host rejected request: Attachment file is missing on this machine.";
    });
    let known: HostSession | undefined;
    for (let i = 0; i < 3; i++) {
      known = await withRemoteAttachmentPreviews("gone-machine", snapshot(), known, read);
      // Longer than the longest transport backoff.
      vi.advanceTimersByTime(600_000);
    }
    expect(read).toHaveBeenCalledTimes(1);
    // A fresh snapshot of the same file (a new sync, a remounted view) does not ask again.
    const fresh = await withRemoteAttachmentPreviews("gone-machine", snapshot(), undefined, read);
    await expect(fresh.session.blocks[0].attachments![0].loadPreview!()).rejects.toThrow(
      "missing on its machine",
    );
    expect(read).toHaveBeenCalledTimes(1);
    // The same file on another machine is a different key.
    await withRemoteAttachmentPreviews("other-machine", snapshot(), undefined, read);
    expect(read).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it("preserves legacy metadata and embedded images without requesting an impossible Host read", async () => {
  const value = snapshot();
  const file = value.session.blocks[0].attachments![0];
  file.id = "desktop-local";
  value.session.blocks[0].attachments!.push({ ...file, id: "pasted", data: btoa("saved") });
  const read = vi.fn();
  const bound = await withRemoteAttachmentPreviews("legacy-machine", value, undefined, read);
  const [missing, saved] = bound.session.blocks[0].attachments!;
  expect(saved.data).toBe(btoa("saved"));
  expect(missing.name).toBe(file.name);
  await expect(missing.loadPreview!()).rejects.toThrow("missing on its machine");
  expect(await withRemoteAttachmentPreviews("legacy-machine", bound, bound, read)).toBe(bound);
  expect(read).not.toHaveBeenCalled();
});

it("settles a snapshot whose only unloaded images are missing on the Host", async () => {
  vi.useFakeTimers();
  try {
    const read = vi.fn(async (): Promise<never> => {
      throw new Error("Attachment file is missing on this machine.");
    });
    const first = await withRemoteAttachmentPreviews(
      "settled-machine",
      snapshot(),
      undefined,
      read,
    );
    vi.advanceTimersByTime(600_000);
    // No retry is pending, so the snapshot is returned as is instead of being walked again.
    expect(await withRemoteAttachmentPreviews("settled-machine", first, first, read)).toBe(first);
    expect(read).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it("backs off a missing image across unchanged syncs", async () => {
  vi.useFakeTimers();
  try {
    const read = vi.fn(async () => {
      throw new Error("missing");
    });
    let known: HostSession | undefined;
    for (let i = 0; i < 5; i++)
      known = await withRemoteAttachmentPreviews("backoff-machine", snapshot(), known, read);
    expect(read).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(30_001);
    await withRemoteAttachmentPreviews("backoff-machine", snapshot(), known, read);
    expect(read).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it("preserves the entire snapshot identity on unchanged successful previews", async () => {
  const read = vi.fn(async () => ({ offset: 5, size: 5, data: btoa("abcde") }));
  const ready = await withRemoteAttachmentPreviews("identity-machine", snapshot(), undefined, read);
  const again = await withRemoteAttachmentPreviews("identity-machine", ready, ready, read);
  expect(again).toBe(ready);
  expect(again.session.blocks[0]).toBe(ready.session.blocks[0]);
  expect(read).toHaveBeenCalledTimes(1);
});

it("keeps unchanged failed previews stable until their retry becomes due", async () => {
  vi.useFakeTimers();
  try {
    const read = vi.fn(async () => {
      throw new Error("missing");
    });
    const failed = await withRemoteAttachmentPreviews(
      "retry-stable-machine",
      snapshot(),
      undefined,
      read,
    );
    expect(await withRemoteAttachmentPreviews("retry-stable-machine", failed, failed, read)).toBe(
      failed,
    );
    vi.advanceTimersByTime(30_001);
    await withRemoteAttachmentPreviews("retry-stable-machine", failed, failed, read);
    expect(read).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it("limits concurrent reads and favors recent previews within the byte budget", async () => {
  const value = snapshot();
  const template = value.session.blocks[0].attachments![0];
  value.session.blocks[0].attachments = Array.from({ length: 6 }, (_, i) => ({
    ...template,
    id: uploadId(i + 10),
  }));
  let active = 0;
  let peak = 0;
  const read = vi.fn(async () => {
    peak = Math.max(peak, ++active);
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
    active--;
    return { offset: 5, size: 5, data: btoa("abcde") };
  });
  await withRemoteAttachmentPreviews("bounded-machine", value, undefined, read);
  expect(peak).toBe(2);
  const oldData = "already downloaded";
  value.session.blocks[0].attachments = Array.from({ length: 3 }, (_, i) => ({
    ...template,
    id: uploadId(i + 20),
    size: PREVIEW_BUDGET_BYTES / 2,
    data: oldData,
  }));
  const bounded = await withRemoteAttachmentPreviews("bounded-machine", value, undefined, read);
  expect(bounded.session.blocks[0].attachments!.map((file) => file.data)).toEqual([
    undefined,
    oldData,
    oldData,
  ]);
});

async function countPromiseInits<T>(
  run: () => Promise<T>,
): Promise<{ result: T; promises: number }> {
  let promises = 0;
  const hook = createHook({
    init(_asyncId, type) {
      if (type === "PROMISE") promises++;
    },
  });
  hook.enable();
  try {
    const result = await run();
    return { result, promises };
  } finally {
    hook.disable();
  }
}

function largeTextSnapshot(blockCount: number, sessionId = "large-session"): HostSession {
  return {
    projectId: "project",
    revision: 1,
    updatedAt: 0,
    status: "idle",
    session: {
      id: sessionId,
      cwd: "/repo",
      harness: "codex",
      model: "codex:test",
      modelSettings: {},
      runtimeMode: "supervised",
      title: "Large",
      blocks: Array.from({ length: blockCount }, (_, i) => ({
        id: `b-${i}`,
        role: i % 2 === 0 ? ("user" as const) : ("assistant" as const),
        text: `message ${i}`,
      })),
    },
  };
}

it("avoids per-block Promise churn on large no-attachment snapshots", async () => {
  const value = largeTextSnapshot(6522, "no-attachments-large");
  const read = vi.fn();
  expect(bindRemoteAttachmentReaders("no-attachments-machine", value, read)).toBe(value);
  const first = await countPromiseInits(() =>
    withRemoteAttachmentPreviews("no-attachments-machine", value, undefined, read),
  );
  expect(first.result).toBe(value);
  expect(read).not.toHaveBeenCalled();
  expect(first.promises).toBeLessThan(20);

  const repeat = await countPromiseInits(() =>
    withRemoteAttachmentPreviews("no-attachments-machine", first.result, first.result, read),
  );
  expect(repeat.result).toBe(value);
  expect(repeat.promises).toBeLessThan(20);
});

it("keeps Promise overhead O(downloads) on large sparse-attachment snapshots and reuses cache without Promises", async () => {
  const buildSparse = (revision: number) => {
    const value = largeTextSnapshot(6522, "sparse-large");
    value.revision = revision;
    value.session.blocks[10] = {
      id: "b-10",
      role: "user",
      text: "first image",
      attachments: [
        {
          id: uploadId(101),
          name: "one.png",
          mimeType: "image/png",
          kind: "image",
          size: 3,
          path: "/host/one.png",
        },
      ],
    };
    value.session.blocks[3000] = {
      id: "b-3000",
      role: "user",
      text: "pdf doc",
      attachments: [
        {
          id: uploadId(102),
          name: "doc.pdf",
          mimeType: "application/pdf",
          kind: "file",
          size: 3,
          path: "/host/doc.pdf",
        },
      ],
    };
    value.session.blocks[6500] = {
      id: "b-6500",
      role: "user",
      text: "second image",
      attachments: [
        {
          id: uploadId(103),
          name: "two.png",
          mimeType: "image/png",
          kind: "image",
          size: 3,
          path: "/host/two.png",
        },
      ],
    };
    return value;
  };

  const read = vi.fn(async ({ id }: { id: string }) => ({
    offset: 3,
    size: 3,
    data: btoa(id.endsWith("101") ? "one" : id.endsWith("102") ? "pdf" : "two"),
  }));

  const firstInput = buildSparse(1);
  const first = await countPromiseInits(() =>
    withRemoteAttachmentPreviews("sparse-machine", firstInput, undefined, read),
  );
  expect(first.result.session.blocks[10]!.attachments![0]!.data).toBe(btoa("one"));
  expect(first.result.session.blocks[6500]!.attachments![0]!.data).toBe(btoa("two"));
  expect(first.result.session.blocks[3000]!.attachments![0]!.loadPreview).toBeTypeOf("function");
  expect(first.result.session.blocks[0]).toBe(firstInput.session.blocks[0]);
  expect(read).toHaveBeenCalledTimes(2);
  expect(first.promises).toBeLessThan(100);

  // Subsequent sync with a new snapshot reuses cached bytes synchronously without per-block Promises.
  const secondInput = buildSparse(2);
  const second = await countPromiseInits(() =>
    withRemoteAttachmentPreviews("sparse-machine", secondInput, first.result, read),
  );
  expect(second.result.session.blocks[10]!.attachments![0]!.data).toBe(btoa("one"));
  expect(second.result.session.blocks[6500]!.attachments![0]!.data).toBe(btoa("two"));
  expect(second.result.session.blocks[0]).toBe(secondInput.session.blocks[0]);
  expect(read).toHaveBeenCalledTimes(2);
  expect(second.promises).toBeLessThan(20);
  expect(await second.result.session.blocks[3000]!.attachments![0]!.loadPreview!()).toBe(
    btoa("pdf"),
  );
});

it("optimizes large generated-image snapshots, preserves identity and enforces budget", async () => {
  const buildGenerated = (revision: number) => {
    const value = largeTextSnapshot(6522, "generated-large");
    value.revision = revision;
    value.session.blocks[20] = {
      id: "gen-1",
      role: "image",
      text: "",
      image: {
        path: `/host/attachments/${uploadId(201)}`,
        name: "g1.png",
        mimeType: "image/png",
        size: 3,
      },
    };
    value.session.blocks[6510] = {
      id: "gen-2",
      role: "image",
      text: "",
      image: {
        path: `/host/attachments/${uploadId(202)}`,
        name: "g2.png",
        mimeType: "image/png",
        size: 3,
      },
    };
    return value;
  };

  const read = vi.fn(async ({ id }: { id: string }) => ({
    offset: 3,
    size: 3,
    data: btoa(id === "gen-1" ? "gg1" : "gg2"),
  }));

  const firstInput = buildGenerated(1);
  const first = await countPromiseInits(() =>
    withRemoteAttachmentPreviews("gen-large-machine", firstInput, undefined, read),
  );
  expect(first.result.session.blocks[20]!.image?.data).toBe(btoa("gg1"));
  expect(first.result.session.blocks[6510]!.image?.data).toBe(btoa("gg2"));
  expect(first.result.session.blocks[0]).toBe(firstInput.session.blocks[0]);
  expect(read).toHaveBeenCalledTimes(2);
  expect(first.promises).toBeLessThan(100);

  // New snapshot reuses cached generated image bytes without extra reads or per-block Promises.
  const secondInput = buildGenerated(2);
  const second = await countPromiseInits(() =>
    withRemoteAttachmentPreviews("gen-large-machine", secondInput, first.result, read),
  );
  expect(second.result.session.blocks[20]!.image?.data).toBe(btoa("gg1"));
  expect(second.result.session.blocks[6510]!.image?.data).toBe(btoa("gg2"));
  expect(second.result.session.blocks[0]).toBe(secondInput.session.blocks[0]);
  expect(read).toHaveBeenCalledTimes(2);
  expect(second.promises).toBeLessThan(20);

  // Already-hydrated generated-image snapshot preserves exact identity even without `known`.
  const hydratedAgain = await countPromiseInits(() =>
    withRemoteAttachmentPreviews("gen-large-machine", first.result, undefined, read),
  );
  expect(hydratedAgain.result).toBe(first.result);
  expect(hydratedAgain.promises).toBeLessThan(20);

  // Budget eviction drops older generated image bytes while keeping a working deferred reader.
  const budgetSnap = largeTextSnapshot(3, "generated-budget");
  const oldData = "already-downloaded-generated";
  budgetSnap.session.blocks = Array.from({ length: 3 }, (_, i) => ({
    id: `gen-budget-${i}`,
    role: "image" as const,
    text: "",
    image: {
      path: `/host/attachments/${uploadId(210 + i)}`,
      name: `b-${i}.png`,
      mimeType: "image/png",
      size: PREVIEW_BUDGET_BYTES / 2,
      data: oldData,
    },
  }));
  const budgetRead = vi.fn(async () => ({
    offset: 3,
    size: 3,
    data: btoa("abc"),
  }));
  const bounded = await withRemoteAttachmentPreviews(
    "gen-budget-machine",
    budgetSnap,
    undefined,
    budgetRead,
  );
  expect(bounded.session.blocks.map((block) => block.image?.data)).toEqual([
    undefined,
    oldData,
    oldData,
  ]);
  expect(bounded.session.blocks[0]!.image?.loadPreview).toBeTypeOf("function");

  // Evicted generated image can still be loaded explicitly via its deferred reader.
  const evictSnap = largeTextSnapshot(3, "generated-evict-manual");
  evictSnap.session.blocks = [
    {
      id: "gen-evict-old",
      role: "image",
      text: "",
      image: {
        path: `/host/attachments/${uploadId(220)}`,
        name: "old.png",
        mimeType: "image/png",
        size: 3,
        data: oldData,
      },
    },
    {
      id: "gen-evict-mid",
      role: "image",
      text: "",
      image: {
        path: `/host/attachments/${uploadId(221)}`,
        name: "mid.png",
        mimeType: "image/png",
        size: PREVIEW_BUDGET_BYTES / 2,
        data: oldData,
      },
    },
    {
      id: "gen-evict-new",
      role: "image",
      text: "",
      image: {
        path: `/host/attachments/${uploadId(222)}`,
        name: "new.png",
        mimeType: "image/png",
        size: PREVIEW_BUDGET_BYTES / 2,
        data: oldData,
      },
    },
  ];
  const evicted = await withRemoteAttachmentPreviews(
    "gen-evict-machine",
    evictSnap,
    undefined,
    budgetRead,
  );
  expect(evicted.session.blocks[0]!.image?.data).toBeUndefined();
  expect(await evicted.session.blocks[0]!.image?.loadPreview!()).toBe(btoa("abc"));
  expect(budgetRead).toHaveBeenCalledWith({
    sessionId: "generated-evict-manual",
    id: "gen-evict-old",
    offset: 0,
  });
});

it("settles missing generated images without retrying and preserves hidden-path reads", async () => {
  vi.useFakeTimers();
  try {
    const build = (path: string) => {
      const value = snapshot();
      value.session.blocks = [
        {
          id: "gen-missing",
          role: "image",
          text: "",
          image: {
            path,
            name: "missing.png",
            mimeType: "image/png",
            size: 3,
          },
        },
      ];
      return value;
    };
    const missingRead = vi.fn(async (): Promise<never> => {
      throw new Error("Attachment file is missing on this machine.");
    });
    const settled = await withRemoteAttachmentPreviews(
      "gen-missing-machine",
      build(`/host/attachments/${uploadId(230)}`),
      undefined,
      missingRead,
    );
    vi.advanceTimersByTime(600_000);
    expect(
      await withRemoteAttachmentPreviews("gen-missing-machine", settled, settled, missingRead),
    ).toBe(settled);
    expect(missingRead).toHaveBeenCalledTimes(1);

    const hiddenRead = vi.fn(async () => ({ offset: 3, size: 3, data: btoa("hid") }));
    const hidden = await withRemoteAttachmentPreviews(
      "gen-hidden-machine",
      build(""),
      undefined,
      hiddenRead,
    );
    expect(hidden.session.blocks[0]!.image?.data).toBe(btoa("hid"));
    expect(hiddenRead).toHaveBeenCalledWith({
      sessionId: "session",
      id: "gen-missing",
      offset: 0,
    });
  } finally {
    vi.useRealTimers();
  }
});

it("updates attachments without losing them on a block that also carries a generated image", async () => {
  const value = snapshot();
  value.session.blocks = [
    {
      id: "mixed-block",
      role: "user",
      text: "Both",
      attachments: [
        {
          id: uploadId(301),
          name: "att.png",
          mimeType: "image/png",
          kind: "image",
          size: 3,
          path: "/host/att.png",
        },
      ],
      image: {
        path: `/host/attachments/${uploadId(302)}`,
        name: "gen.png",
        mimeType: "image/png",
        size: 3,
        data: btoa("pre"),
      },
    },
  ];
  const read = vi.fn(async () => ({ offset: 3, size: 3, data: btoa("att") }));
  const result = await withRemoteAttachmentPreviews("mixed-machine", value, undefined, read);
  expect(result.session.blocks[0]!.attachments![0]!.data).toBe(btoa("att"));
  expect(result.session.blocks[0]!.image?.data).toBe(btoa("pre"));
  expect(read).toHaveBeenCalledOnce();
});
