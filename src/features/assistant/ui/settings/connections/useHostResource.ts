import { useEffect, useState } from "react";
import {
  describeRemoteError,
  type RemoteErrorView,
} from "../../../../connections/public/remoteFailure";
import { isHostOutdated } from "../../../model/connectionsClient";

export type HostResource<T> = {
  data: T | null;
  loading: boolean;
  /** The Host does not know this request yet. */
  outdated: boolean;
  problem: RemoteErrorView | null;
  reload: () => void;
  /** Replaces the data with a mutation's own reply. */
  set: (data: T) => void;
};

type State<T> = Pick<HostResource<T>, "data" | "loading" | "outdated" | "problem">;

/** One owner-only Host status. A refresh keeps the last confirmed data; the newest read wins. */
export function useHostResource<T>(read: () => Promise<T>): HostResource<T> {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<State<T>>({
    data: null,
    loading: true,
    outdated: false,
    problem: null,
  });
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Reads this Host status while mounted and drops a reply that a newer read or unmount replaced.
  useEffect(() => {
    let current = true;
    read().then(
      (data) => {
        if (current) setState({ data, loading: false, outdated: false, problem: null });
      },
      (cause: unknown) => {
        if (!current) return;
        const outdated = isHostOutdated(cause);
        setState((previous) => ({
          data: previous.data,
          loading: false,
          outdated,
          problem: outdated ? null : describeRemoteError(cause),
        }));
      },
    );
    return () => {
      current = false;
    };
  }, [read, attempt]);
  return {
    ...state,
    reload: () => {
      setState((previous) => ({ ...previous, loading: true, problem: null }));
      setAttempt((value) => value + 1);
    },
    set: (data) => setState({ data, loading: false, outdated: false, problem: null }),
  };
}
