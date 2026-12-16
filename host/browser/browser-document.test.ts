import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { browserDocument, browserOrigin, chromeDocument } from "./browser-document";
import type { Cdp } from "../social/social-browser";

const origin = "https://example.test";
const yes = async () => true;
const no = async () => false;
function fixture(
  pull: (index: number) => Buffer | null = (index) =>
    index === 0 ? Buffer.from("%PDF-test") : null,
) {
  let index = 0;
  const send = vi.fn(async (method: string, params?: Record<string, unknown>): Promise<unknown> => {
    switch (method) {
      case "Target.getTargets":
        return { targetInfos: [{ type: "page", targetId: "tab", url: origin + "/private" }] };
      case "Target.attachToTarget":
        return { sessionId: "binding" };
      case "Page.getFrameTree":
        return {
          frameTree: { frame: { id: "frame", loaderId: "first", url: origin + "/private" } },
        };
      case "Page.createIsolatedWorld":
        return { executionContextId: 7 };
      case "Runtime.evaluate":
        expect(params?.contextId).toBe(7);
        if (String(params?.expression).includes("secret=abc")) {
          expect(params?.returnByValue).toBe(false);
          return { result: { objectId: "reader" } };
        }
        return {
          result: {
            value: {
              text: "Document",
              links: [{ name: "Case", href: origin + "/doc?secret=abc" }],
            },
          },
        };
      case "Runtime.callFunctionOn":
        expect(params?.objectId).toBe("reader");
        if (String(params?.functionDeclaration).includes("cancel")) return {};
        return { result: { value: pull(index++)?.toString("base64") ?? null } };
      case "Runtime.releaseObject":
        return {};
      default:
        throw new Error(method);
    }
  });
  const close = vi.fn();
  return { send, close, connect: vi.fn(async () => ({ send, close }) as unknown as Cdp) };
}
it("requires exact origin, approval and current authority before Chrome connects", async () => {
  const { connect } = fixture();
  for (const value of [
    "http://example.test",
    origin + "/path",
    "https://user:pass@example.test",
    "file:///tmp/",
  ])
    expect(() => browserOrigin(value)).toThrow();
  await expect(chromeDocument(origin, yes, no, {}, connect)).rejects.toThrow("not approved");
  await expect(
    chromeDocument(
      origin,
      vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false),
      yes,
      {},
      connect,
    ),
  ).rejects.toThrow();
  expect(connect).not.toHaveBeenCalled();
});
it("rejects ambiguous tabs, detaches and never changes the user's page", async () => {
  const { send, close, connect } = fixture();
  const page = { type: "page", url: origin + "/case" };
  send.mockResolvedValueOnce({ targetInfos: [page, page] });
  await expect(chromeDocument(origin, yes, yes, {}, connect)).rejects.toThrow("one open");
  expect(send).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalled();
});
it("keeps signed URLs private and saves only a current link under a generated name", async () => {
  const { send, close, connect } = fixture();
  const snapshot = await chromeDocument(origin, yes, yes, {}, connect);
  expect(JSON.stringify(snapshot)).not.toContain("secret");
  if (!("links" in snapshot)) throw new Error("Expected links");
  const linkId = snapshot.links[0].linkId;
  const root = await mkdtemp(join(tmpdir(), "browser-download-"));
  try {
    await expect(browserDocument({ send }, origin, yes, { root, linkId: "stale" })).rejects.toThrow(
      "changed",
    );
    const saved = await chromeDocument(origin, yes, yes, { root, linkId }, connect);
    if (!("path" in saved)) throw new Error("Expected a saved file");
    expect(saved.path).toMatch(/document-.*\.pdf$/);
    expect(await readFile(saved.path!, "utf8")).toBe("%PDF-test");
    expect(close).toHaveBeenCalledTimes(2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("streams beyond ten MiB, including a split PDF header", async () => {
  const root = await mkdtemp(join(tmpdir(), "browser-large-"));
  const part = Buffer.alloc(192 * 1024, 7);
  const { send } = fixture((i) =>
    i === 0 ? Buffer.from("%P") : i === 1 ? Buffer.from("DF-") : i < 60 ? part : null,
  );
  try {
    const saved = await browserDocument({ send }, origin, yes, {
      root,
      selector: "a",
      href: origin + "/doc?secret=abc",
    });
    if (!("bytes" in saved)) throw new Error("Expected downloaded bytes");
    expect(saved.bytes).toBe(5 + 58 * part.length);
    if (!("path" in saved)) throw new Error("Expected a saved file");
    expect(saved.path).toMatch(/\.pdf$/);
    expect(await readdir(root)).toHaveLength(1);
    const data = await readFile(saved.path!);
    expect(data.subarray(0, 5).toString()).toBe("%PDF-");
    expect(data.length).toBe(saved.bytes);
    expect(data.at(-1)).toBe(7);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
it.each(["interruption", "revocation", "empty"])(
  "discards incomplete files on %s and releases the stream",
  async (reason) => {
    const root = await mkdtemp(join(tmpdir(), "browser-partial-"));
    let allowed = true;
    const { send } = fixture((i) => {
      if (reason === "empty") return null;
      if (i === 0) {
        if (reason === "revocation") allowed = false;
        return Buffer.from("start");
      }
      throw new Error("interrupted");
    });
    try {
      await expect(
        browserDocument({ send }, origin, async () => allowed, {
          root,
          selector: "a",
          href: origin + "/doc?secret=abc",
        }),
      ).rejects.toThrow(
        reason === "revocation" ? "expired" : reason === "empty" ? "Empty" : "interrupted",
      );
      expect(await readdir(root)).toEqual([]);
      expect(send).toHaveBeenCalledWith("Runtime.releaseObject", { objectId: "reader" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
