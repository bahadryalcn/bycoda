import type { PinterestBoard } from "../../../src/features/social/model/social";
import { SocialPlatformError } from "../../../src/integrations/social/adapter";
import type { SocialActionModule } from "../core/social-actions";
import { exact, str } from "../core/social-helpers";

/** 100 boards a page: enough for every real account, and a bound for the rest. */
const MAX_PAGES = 5;

export type PinterestBoards = { boards: PinterestBoard[]; partial: boolean };

export const pinterestActions: SocialActionModule = {
  "pinterest.boards.list": {
    ownerOnly: false,
    readOnly: true,
    tool: true,
    async run(ctx, input): Promise<PinterestBoards> {
      exact(input, ["accountId"]);
      const account = await ctx.service.access(
        ctx.principal,
        str(input.accountId, "account"),
        "draft",
      );
      if (account.platform !== "pinterest") throw new Error("Choose a Pinterest account.");
      ctx.service.capability(account, "publish");
      const adapter = ctx.service.adapterFor(account);
      if (!adapter.pinterestBoards) throw new SocialPlatformError("unsupported");
      const credential = await ctx.service.credentialFor(account.id);
      if (!credential || (credential.expiresAt !== undefined && credential.expiresAt <= ctx.now()))
        throw new SocialPlatformError("expired");
      const boards: PinterestBoard[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < MAX_PAGES; page++) {
        const result = await adapter.pinterestBoards(account, credential.accessToken, cursor);
        boards.push(...result.boards);
        cursor = result.next;
        if (!cursor) break;
      }
      return { boards, partial: cursor !== undefined };
    },
  },
};
