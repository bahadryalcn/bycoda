import { afterEach, expect, it, vi } from "vitest";
import type { SocialCampaign } from "../../../src/features/social/model/social";
import { fixture, runCleanups } from "../social-test-support";

afterEach(runCleanups);

const image = [{ kind: "image", uploadId: "0f8fad5b-d9cb-469f-a165-70867728950e" }];

it("reads every board page up to its bound and says when more exist", async () => {
  const s = await fixture();
  const account = await s.account("pinterest");
  const pinterestBoards = vi.fn(async (_account: unknown, token: string, cursor?: string) => {
    expect(token).toBe("synthetic-private-token");
    const page = Number(cursor ?? 0);
    return {
      boards: [{ id: `${page}`, name: `Pano ${page}`, secret: false }],
      next: `${page + 1}`,
    };
  });
  s.adapters.pinterest = { ...s.adapters.pinterest, pinterestBoards };
  const result = await s.call<{ boards: { id: string }[]; partial: boolean }>(
    "pinterest.boards.list",
    { accountId: account.id },
  );
  expect(result.boards.map((board) => board.id)).toEqual(["0", "1", "2", "3", "4"]);
  expect(result.partial).toBe(true);
  expect(JSON.stringify(result)).not.toContain("synthetic-private-token");
});

it("lists boards for Pinterest accounts of the caller's project only", async () => {
  const s = await fixture();
  const threads = await s.account("threads");
  await expect(s.call("pinterest.boards.list", { accountId: threads.id })).rejects.toThrow(
    "Choose a Pinterest account.",
  );
  const other = await s.account("pinterest", [s.b.id]);
  const session = await s.session();
  await expect(
    s.call("pinterest.boards.list", { accountId: other.id }, session.principal),
  ).rejects.toThrow();
});

it("keeps the board and title in the campaign and refuses them elsewhere", async () => {
  const s = await fixture();
  const account = await s.account("pinterest");
  const pinterest = { boardId: "123", boardName: "Moda", title: "Atkı" };
  const create = (accountId: string, options: unknown) =>
    s.call<SocialCampaign>("campaigns.create", {
      name: "Pin",
      projectIds: [s.a.id],
      variants: [
        {
          accountId,
          text: "",
          media: image,
          factIds: [],
          scheduledAt: s.clock.value,
          pinterest: options,
        },
      ],
    });
  const campaign = await create(account.id, pinterest);
  expect(campaign.variants[0]).toMatchObject({ text: "", pinterest });
  await expect(create(account.id, { boardId: "" })).rejects.toThrow("Choose a Pinterest board.");
  const threads = await s.account("threads");
  await expect(create(threads.id, pinterest)).rejects.toThrow("Pinterest account");
});
