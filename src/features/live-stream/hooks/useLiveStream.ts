import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  LiveStreamLiveStatus,
  LiveStreamStatus,
} from "../../../shared/model/host-contracts/live-stream";
import { liveStreamRequest } from "../model/liveStreamClient";

const statusKey = ["liveStream.status"];
const reportKey = ["liveStream.report"];
const liveStatusKey = ["liveStream.live.status"];
const liveAccountsKey = ["liveStream.live.accounts"];
const commandKey = ["liveStream.command"];

type LiveStreamAction =
  | "connect"
  | "disconnect"
  | "demo"
  | "obs-setup"
  | "obs-start"
  | "obs-stop"
  | "obs-credentials"
  | "euler-key";
type LiveStreamCommand = {
  action: LiveStreamAction;
  request: () => Promise<LiveStreamStatus>;
  applied?: (result: LiveStreamStatus) => void;
};
type LiveCommand = {
  action: "live-start" | "live-stop";
  requestLive: () => Promise<LiveStreamLiveStatus>;
};
type Command = LiveStreamCommand | LiveCommand;

/**
 * Live streaming queries and serialized Host commands.
 * When `active` is false, background polling pauses while cached session state stays intact so
 * switching tabs never drops a running live session or broadcast.
 */
export function useLiveStream(active = true) {
  const cache = useQueryClient();
  const busy = useIsMutating({ mutationKey: commandKey }) > 0;
  const mutation = useMutation<void, Error, Command>({
    mutationKey: commandKey,
    retry: false,
    mutationFn: async (command) => {
      if ("requestLive" in command) {
        cache.setQueryData(liveStatusKey, await command.requestLive());
      } else {
        const { request, applied } = command;
        const result = await request();
        cache.setQueryData(statusKey, result);
        applied?.(result);
      }
    },
    onMutate: async () => {
      await Promise.all([
        cache.cancelQueries({ queryKey: statusKey }),
        cache.cancelQueries({ queryKey: liveStatusKey }),
      ]);
    },
    onSettled: async () => {
      await Promise.all([
        cache.invalidateQueries({ queryKey: statusKey }),
        cache.invalidateQueries({ queryKey: reportKey }),
        cache.invalidateQueries({ queryKey: liveStatusKey }),
      ]);
    },
  });
  const status = useQuery({
    queryKey: statusKey,
    queryFn: () => liveStreamRequest("liveStream.status", {}),
    enabled: active,
    refetchInterval: !active || busy ? false : 1_500,
    refetchOnWindowFocus: active && !busy,
    retry: false,
  });
  const report = useQuery({
    queryKey: reportKey,
    queryFn: () => liveStreamRequest("liveStream.report", {}),
    enabled: active && !!status.data,
    refetchInterval: !active || busy ? false : 6_000,
    retry: false,
  });
  const live = useQuery({
    queryKey: liveStatusKey,
    queryFn: () => liveStreamRequest("liveStream.live.status", {}),
    enabled: active,
    refetchInterval: !active || busy ? false : 1_500,
    refetchOnWindowFocus: active && !busy,
    retry: false,
  });
  const accounts = useQuery({
    queryKey: liveAccountsKey,
    queryFn: () => liveStreamRequest("liveStream.live.accounts", {}),
    enabled: active,
    refetchInterval: active ? 30_000 : false,
    retry: false,
  });
  const selected = (action: Command["action"]) => mutation.variables?.action === action;
  const feedback = {
    busy,
    pending: (action: Command["action"]) => selected(action) && mutation.isPending,
    succeeded: (action: Command["action"]) => selected(action) && mutation.isSuccess,
    error: (...actions: Command["action"][]) =>
      mutation.error && actions.some(selected) ? mutation.error.message : undefined,
    run: (command: Command) => {
      if (cache.isMutating({ mutationKey: commandKey }) === 0) mutation.mutate(command);
    },
    clear: () => {
      if (!mutation.isPending) mutation.reset();
    },
  };
  return { status, report, live, accounts, feedback };
}

export type LiveStreamFeedback = ReturnType<typeof useLiveStream>["feedback"];
export type LiveStreamLiveQuery = ReturnType<typeof useLiveStream>["live"];
export type LiveStreamAccountsQuery = ReturnType<typeof useLiveStream>["accounts"];
