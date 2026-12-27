import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { LibraryItem } from "../../../src/features/social/model/publishingKit";
import type { SocialCampaign } from "../../../src/features/social/model/social";
import { attachClips, closeClips } from "../clips/clip-runtime";
import { cleanups, fixture, runCleanups } from "../social-test-support";
import type { OwnerChatApproval } from "./owner-chat-operations";

afterEach(async () => {
  vi.unstubAllEnvs();
  await runCleanups();
});

const PNG = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.from("pixels")]);

type Outcome = {
  completed: boolean;
  results: { action: string; ok: boolean; uploadId?: string; result?: any; error?: string }[];
};

async function chat() {
  const s = await fixture();
  await s.social.ready;
  attachClips(s.social, {
    store: s.store,
    directory: s.directory,
    findFfmpeg: async () => undefined,
    findFfprobe: async () => undefined,
    openSpeech: () => {
      throw new Error("unused");
    },
  });
  cleanups.push(() => closeClips(s.social));
  const session = await s.session();
  const ask = vi.fn<OwnerChatApproval>(async () => true);
  s.social.ownerChatApproval = ask;
  const files = join(s.directory, "files");
  mkdirSync(files);
  let next = 0;
  const run = async (operations: unknown[], requestId = `request-${next++}`) =>
    await s.call<Outcome>("owner.run", { operations }, session.principal, requestId);
  const campaign = async (accountId: string, media: unknown[] = []) =>
    await s.call<SocialCampaign>(
      "campaigns.create",
      {
        name: "Post",
        projectIds: [s.a.id],
        variants: [
          { accountId, text: "Hello", scheduledAt: s.clock.value + 3_600_000, media, factIds: [] },
        ],
      },
      session.principal,
    );
  return { s, session, ask, run, files, campaign };
}

it("adds a file of this computer that a session can then attach to a post", async () => {
  const { s, session, ask, run, files, campaign } = await chat();
  const account = await s.account();
  const path = join(files, "poster.png");
  writeFileSync(path, PNG);
  const outcome = await run([
    { action: "library.addFile", input: { path, projectId: s.a.id, alt: "Poster" } },
    { action: "library.update", input: { id: "$1.id", tags: ["launch"] } },
  ]);
  expect(outcome.results.map((item) => item.error)).toEqual([undefined, undefined]);
  expect(ask.mock.calls[0][1]).toMatchObject({
    fields: { operations: [{ current: { bytes: PNG.length } }, {}] },
  });
  const { items } = await s.call<{ items: LibraryItem[] }>("library.list", {}, session.principal);
  expect(items).toMatchObject([
    { name: "poster.png", tags: ["launch"], media: { kind: "image", alt: "Poster" } },
  ]);
  const { uploadId } = outcome.results[0];
  const post = await campaign(account.id, [{ kind: "image", uploadId }]);
  expect(post.variants[0].media).toEqual([{ kind: "image", uploadId }]);
  expect(readFileSync(path)).toEqual(PNG);
});

it("accepts a PDF, and refuses other content whatever its name says", async () => {
  const { run, files } = await chat();
  const add = async (name: string, content: string) => {
    writeFileSync(join(files, name), content);
    return (await run([{ action: "library.addFile", input: { path: join(files, name) } }]))
      .results[0];
  };
  expect((await add("menu.pdf", "%PDF-1.7\nbody\n%%EOF\n")).result.media.kind).toBe("document");
  for (const name of ["secret.png", "secret.pdf", "secret.env"])
    expect((await add(name, "API_KEY=1")).ok).toBe(false);
});

it("asks nothing for a missing, relative or network path", async () => {
  const { run, files, ask } = await chat();
  for (const path of [
    join(files, "none.png"),
    "poster.png",
    "\\\\server\\share\\a.png",
    "//s/a.png",
  ])
    await expect(run([{ action: "library.addFile", input: { path } }])).rejects.toThrow();
  expect(ask).not.toHaveBeenCalled();
});

it("refuses a file that changed while the owner was reading, and a direct call", async () => {
  const { s, run, files, ask } = await chat();
  const path = join(files, "poster.png");
  writeFileSync(path, PNG);
  ask.mockImplementationOnce(async () => {
    writeFileSync(path, Buffer.concat([PNG, PNG]));
    return true;
  });
  await expect(run([{ action: "library.addFile", input: { path } }])).rejects.toThrow(
    "changed during approval",
  );
  await expect(s.call("library.addFile", { path })).rejects.toThrow("Choose the file in the app");
});

it("imports people from a file and exports them to a new file without quoting them in chat", async () => {
  const { s, run, files } = await chat();
  const account = await s.account();
  const source = join(files, "people.json");
  writeFileSync(source, JSON.stringify([{ platformId: "42", name: "Ada Example" }]));
  const imported = await run([
    { action: "audience.importFile", input: { path: source, accountId: account.id } },
  ]);
  expect(imported.results[0]).toMatchObject({ ok: true, result: { imported: 1, rejected: [] } });
  const path = join(files, "export.json");
  const operations = [{ action: "people.exportFile", input: { path } }];
  const exported = await run(operations);
  expect(exported.results[0]).toMatchObject({ ok: true, result: { people: 1 } });
  expect(JSON.stringify(exported)).not.toContain("Ada Example");
  expect(JSON.parse(readFileSync(path, "utf8")).people).toMatchObject([{ name: "Ada Example" }]);
  // The owner's existing file is never replaced.
  await expect(run(operations)).rejects.toThrow("already exists");
});

it("returns a preview address once and stores no copy of it", async () => {
  vi.stubEnv("BYCODA_SOCIAL_PUBLIC_MEDIA_BASE_URL", "https://preview.example");
  const { s, session, ask, run, campaign } = await chat();
  const account = await s.account();
  const post = await campaign(account.id);
  const operations = [{ action: "previewLinks.create", input: { campaignId: post.id } }];
  const first = await run(operations, "preview");
  const { url } = first.results[0].result as { url: string };
  expect(url).toMatch(/^https:\/\/preview\.example\/social\/preview\/.{20,}/);
  const token = url.split("/").at(-1)!;
  const again = await run(operations, "preview");
  expect(ask).toHaveBeenCalledOnce();
  expect(again.completed).toBe(true);
  expect(JSON.stringify(again)).not.toContain(token);
  const receipts = await s.store.db.prepare("SELECT value FROM social_receipts").all();
  expect(JSON.stringify(receipts)).not.toContain(token);
  const links = (principal: typeof session.principal) =>
    s.call<unknown[]>(
      "owner.read",
      { action: "previewLinks.list", input: { campaignId: post.id } },
      principal,
    );
  expect(await links(session.principal)).toHaveLength(1);
  await expect(links((await s.session(s.b.id)).principal)).rejects.toThrow();
});

it("reports a missing public address as a failure", async () => {
  vi.stubEnv("BYCODA_SOCIAL_PUBLIC_MEDIA_BASE_URL", undefined);
  const { s, run, campaign } = await chat();
  const post = await campaign((await s.account()).id);
  const outcome = await run([{ action: "previewLinks.create", input: { campaignId: post.id } }]);
  expect(outcome.completed).toBe(false);
  expect(outcome.results[0].error).toContain("public HTTPS address");
});
