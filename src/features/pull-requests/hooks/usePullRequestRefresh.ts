import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { pullRequestRefresh } from "../model/refreshStream";

/**
 * Starts the window's pull request refresh manager on the app's query client. Mount once in
 * the app shell; every pull request read hook feeds it while mounted.
 */
export function usePullRequestRefresh() {
  const client = useQueryClient();
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Runs the Host refresh subscriptions and the 60 s snapshot poll for this window's query client while the shell is mounted.
  useEffect(() => pullRequestRefresh().start(client), [client]);
}
