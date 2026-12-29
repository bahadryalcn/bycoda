import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ClipJob } from "../../model/publishingKit";
import type { SocialClient } from "../../model/socialClient";
import { kitKey } from "../content/useContentKit";
import { clipJobActive } from "./clipsModel";

const RUNNING_REFRESH_MS = 2_000;
const IDLE_REFRESH_MS = 30_000;

/** Clip jobs of one project, read often only while one of them is running. */
export function useClipJobs(client: SocialClient, projectId: string | undefined, active: boolean) {
  const queryClient = useQueryClient();
  const queryKey = kitKey(client, "clips.list", projectId);
  const jobs = useQuery({
    queryKey,
    queryFn: async () => {
      const before = queryClient.getQueryData<ClipJob[]>(queryKey);
      const next = await client.request<ClipJob[]>("clips.list", projectId ? { projectId } : {});
      if (!Array.isArray(next)) throw new Error("Unsupported social operation");
      const running = new Set(before?.filter(clipJobActive).map((job) => job.id));
      // New clips are library items, so an open library picker must read them.
      if (next.some((job) => job.clips.length && !clipJobActive(job) && running.has(job.id)))
        void queryClient
          .invalidateQueries({ queryKey: kitKey(client, "library.list", projectId) })
          .catch(() => undefined);
      return next;
    },
    enabled: active,
    refetchInterval: ({ state }) =>
      state.data?.some(clipJobActive) && !state.error ? RUNNING_REFRESH_MS : IDLE_REFRESH_MS,
    retry: false,
  });
  /** Shows a job the Host just returned without waiting for the next read, scoped to its origin. */
  const show = (job: ClipJob, origin?: { client: SocialClient; projectId?: string }) => {
    const targetKey = origin ? kitKey(origin.client, "clips.list", origin.projectId) : queryKey;
    queryClient.setQueryData<ClipJob[]>(targetKey, (current = []) =>
      current.some(({ id }) => id === job.id)
        ? current.map((other) => (other.id === job.id ? job : other))
        : [job, ...current],
    );
    void queryClient.invalidateQueries({ queryKey: targetKey }).catch(() => undefined);
  };
  return { jobs, show };
}
