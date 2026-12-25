import { useQueries } from "@tanstack/react-query";
import { presentRemoteError } from "../../../connections/public/remoteFailure";
import type { PinterestBoard, SocialAccount } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { socialQueryScope } from "../../model/socialQuery";

export type PinterestBoardsState = {
  boards: PinterestBoard[];
  /** The account has more boards than the Host reads. */
  partial: boolean;
  loading: boolean;
  error?: string;
  reload: () => void;
};

/** The boards of the selected Pinterest accounts, read from Pinterest by the Host. */
export function usePinterestBoards(
  client: SocialClient,
  accounts: SocialAccount[],
  active: boolean,
): Partial<Record<string, PinterestBoardsState>> {
  const pinterest = accounts.filter((account) => account.platform === "pinterest");
  const results = useQueries({
    queries: pinterest.map((account) => ({
      queryKey: [...socialQueryScope(client), "content", "pinterest-boards", account.id],
      queryFn: () =>
        client.request<{ boards: PinterestBoard[]; partial: boolean }>("pinterest.boards.list", {
          accountId: account.id,
        }),
      enabled: active,
      staleTime: 60_000,
      retry: false,
    })),
  });
  return Object.fromEntries(
    pinterest.map((account, index) => {
      const result = results[index];
      const state: PinterestBoardsState = {
        boards: result?.data?.boards ?? [],
        partial: result?.data?.partial ?? false,
        loading: !!result?.isFetching,
        error: result?.error ? presentRemoteError(result.error, { explicit: true }) : undefined,
        reload: () => void result?.refetch().catch(() => undefined),
      };
      return [account.id, state];
    }),
  );
}
