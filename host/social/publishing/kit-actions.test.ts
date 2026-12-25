import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import type {
  LibraryItem,
  LibraryListResult,
  PostSet,
  PostSignature,
} from "../../../src/features/social/model/publishingKit";
import { fixture, owner, runCleanups } from "../social-test-support";

afterEach(runCleanups);

const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1]).toString("base64");

describe("account sets and signatures", () => {
  it("shows a session its own and the unscoped records, without foreign accounts", async () => {
    const s = await fixture();
    const own = await s.account();
    const foreign = await s.account("linkedin", [s.b.id]);
    const save = (name: string, projectId: string | undefined, accountIds: string[]) =>
      s.call<PostSet>("sets.save", {
        name,
        ...(projectId ? { projectId } : {}),
        accountIds,
        platform: Object.fromEntries(accountIds.map((id) => [id, { note: id }])),
      });
    await save("Everywhere", undefined, [own.id, foreign.id]);
    await save("Foreign accounts", undefined, [foreign.id]);
    await save("Mine", s.a.id, [own.id]);
    await save("Theirs", s.b.id, [own.id]);
    const { principal } = await s.session();
    const sets = await s.call<PostSet[]>("sets.list", {}, principal);
    expect(sets.map((set) => [set.name, set.accountIds, Object.keys(set.platform)])).toEqual([
      ["Everywhere", [own.id], [own.id]],
      ["Mine", [own.id], [own.id]],
    ]);
    await expect(s.call("sets.list", { projectId: s.b.id }, principal)).rejects.toThrow(
      "another project",
    );
    expect(await s.call<PostSet[]>("sets.list")).toHaveLength(4);
    expect(
      (await s.call<PostSet[]>("sets.list", { projectId: s.b.id })).map((set) => set.name),
    ).toEqual(["Everywhere", "Foreign accounts", "Theirs"]);
  });

  it("keeps names unique within one scope and options bounded", async () => {
    const s = await fixture();
    const account = await s.account();
    const save = (input: Record<string, unknown>) =>
      s.call<PostSet>("sets.save", { accountIds: [account.id], ...input });
    const set = await save({ name: "Launch" });
    await expect(save({ name: "launch" })).rejects.toThrow("already uses this name");
    await save({ name: "Launch", projectId: s.a.id });
    expect(await save({ id: set.id, name: "LAUNCH" })).toMatchObject({
      id: set.id,
      createdAt: set.createdAt,
    });
    await expect(
      save({ name: "Large", platform: { [account.id]: "x".repeat(70_000) } }),
    ).rejects.toThrow("too large");
    await expect(save({ name: "Unknown", accountIds: ["missing"] })).rejects.toThrow("not found");
  });

  it("detaches a deleted signature and refuses one of another project", async () => {
    const s = await fixture();
    const account = await s.account();
    const signature = await s.call<PostSignature>("signatures.save", {
      name: "Team",
      text: "The team",
      projectId: s.a.id,
    });
    const set = await s.call<PostSet>("sets.save", {
      name: "Launch",
      projectId: s.a.id,
      accountIds: [account.id],
      signatureId: signature.id,
    });
    expect(set.signatureId).toBe(signature.id);
    await expect(
      s.call("sets.save", {
        name: "Other",
        projectId: s.b.id,
        accountIds: [account.id],
        signatureId: signature.id,
      }),
    ).rejects.toThrow("another project");
    expect(await s.call("signatures.delete", { id: signature.id })).toEqual({ deleted: true });
    const [left] = await s.call<PostSet[]>("sets.list");
    expect(left).not.toHaveProperty("signatureId");
  });

  it("keeps one automatic signature per scope", async () => {
    const s = await fixture();
    const save = (name: string, projectId?: string) =>
      s.call<PostSignature>("signatures.save", {
        name,
        text: name,
        autoAdd: true,
        ...(projectId ? { projectId } : {}),
      });
    await save("First", s.a.id);
    await save("Second", s.a.id);
    await save("Global");
    const all = await s.call<PostSignature[]>("signatures.list");
    expect(all.filter((item) => item.autoAdd).map((item) => item.name)).toEqual([
      "Global",
      "Second",
    ]);
  });
});

describe("media library", () => {
  it("keeps an upload's file claimed until the item is deleted", async () => {
    const s = await fixture();
    const { uploadId } = await s.social.uploadImage(owner, PNG);
    const claims = async () =>
      (
        await s.store.db
          .prepare(
            "SELECT owner_id FROM social_media_claims WHERE media_id=? AND owner_kind='record:library-item' AND state='active'",
          )
          .all(uploadId)
      ).map((row) => row.owner_id);
    const item = await s.call<LibraryItem>("library.add", {
      name: "Logo",
      media: { kind: "image", uploadId },
      tags: ["brand"],
    });
    expect(await claims()).toEqual([item.id]);
    await s.call("library.update", { id: item.id, name: "Logo 2" });
    expect(await claims()).toEqual([item.id]);
    expect(await s.call("library.delete", { id: item.id })).toEqual({ deleted: true });
    expect(await claims()).toEqual([]);
  });

  it("refuses a missing upload and a link that is not HTTPS", async () => {
    const s = await fixture();
    const add = (media: Record<string, unknown>) => s.call("library.add", { name: "Item", media });
    await expect(add({ kind: "image", uploadId: randomUUID() })).rejects.toThrow(
      "no longer available",
    );
    await expect(add({ kind: "image", url: "http://example.com/a.png" })).rejects.toThrow("HTTPS");
    await expect(add({ kind: "image" })).rejects.toThrow("HTTPS URL or a host upload");
    expect(await s.call("library.list")).toEqual({ items: [] });
  });

  it("pages newest first through a filtered and scoped list", async () => {
    const s = await fixture();
    const add = async (name: string, projectId?: string, kind = "image", tags: string[] = []) => {
      s.clock.value += 1000;
      await s.call("library.add", {
        name,
        media: { kind, url: `https://example.com/${encodeURIComponent(name)}` },
        tags,
        ...(projectId ? { projectId } : {}),
      });
    };
    await add("Banner one");
    await add("Clip", s.a.id, "video");
    await add("Tagged", s.a.id, "image", ["Banner"]);
    await add("Foreign banner", s.b.id);
    await add("Banner two", s.a.id);
    const { principal } = await s.session();
    const list = (input: Record<string, unknown>) =>
      s.call<LibraryListResult>("library.list", input, principal);
    const first = await list({ kind: "image", query: "banner", limit: 2 });
    expect(first.items.map((item) => item.name)).toEqual(["Banner two", "Tagged"]);
    const second = await list({ kind: "image", query: "banner", limit: 2, cursor: first.next });
    expect(second.items.map((item) => item.name)).toEqual(["Banner one"]);
    expect(second.next).toBeUndefined();
  });
});
