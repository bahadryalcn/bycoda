import { queryOptions, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { t } from "../../../../shared/i18n";
import { presentRemoteError } from "../../../connections/public/remoteFailure";
import type {
  LibraryListResult,
  PostSet,
  PostSignature,
  SlotsNextResult,
} from "../../model/publishingKit";
import type { SocialMedia } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { socialQueryScope } from "../../model/socialQuery";

/** Shared by every screen that reads the same publishing kit records. */
export function kitKey(client: SocialClient, method: string, projectId?: string) {
  return [...socialQueryScope(client), "kit", method, projectId ?? ""] as const;
}

/** Why a kit control is unavailable. A Host from before these records rejects the method by name. */
export function kitErrorText(error: unknown): string {
  return String(error).includes("Unsupported social operation")
    ? t("The app and this computer's Host need to be updated together.")
    : presentRemoteError(error, { explicit: true });
}

function records<T>(value: unknown): T[] {
  if (!Array.isArray(value)) throw new Error("Unsupported social operation");
  return value as T[];
}

export function usePostSets(client: SocialClient, projectId?: string) {
  return useQuery({
    queryKey: kitKey(client, "sets.list", projectId),
    queryFn: async () =>
      records<PostSet>(await client.request("sets.list", projectId ? { projectId } : {})),
    staleTime: 30_000,
    retry: false,
  });
}

export function usePostSignatures(client: SocialClient, projectId?: string) {
  return useQuery({
    queryKey: kitKey(client, "signatures.list", projectId),
    queryFn: async () =>
      records<PostSignature>(
        await client.request("signatures.list", projectId ? { projectId } : {}),
      ),
    staleTime: 30_000,
    retry: false,
  });
}

/** The open slots of every project: scheduling, moving or cancelling a post changes them. */
export const nextSlotsKey = (client: SocialClient) =>
  [...socialQueryScope(client), "kit", "slots.next"] as const;

/** The next free posting times the chosen accounts share, never from an earlier read. */
export function nextSlotsQuery(
  client: SocialClient,
  projectId: string | undefined,
  accountIds: string[],
) {
  return queryOptions({
    queryKey: [...nextSlotsKey(client), projectId ?? "", accountIds],
    queryFn: async () => {
      const result = await client.request<SlotsNextResult>("slots.next", { accountIds, count: 3 });
      return records<SlotsNextResult["slots"][number]>(result?.slots);
    },
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
}

export function useNextSlots(
  client: SocialClient,
  projectId: string | undefined,
  accountIds: string[],
  active: boolean,
) {
  return useQuery({
    ...nextSlotsQuery(client, projectId, accountIds),
    enabled: active && accountIds.length > 0,
  });
}

export function useMediaLibrary(
  client: SocialClient,
  input: { projectId?: string; kind?: SocialMedia["kind"]; query: string },
) {
  const { projectId, kind, query } = input;
  return useInfiniteQuery({
    queryKey: [...kitKey(client, "library.list", projectId), kind ?? "", query],
    queryFn: async ({ pageParam }) => {
      const page = await client.request<LibraryListResult>("library.list", {
        ...(projectId ? { projectId } : {}),
        ...(kind ? { kind } : {}),
        ...(query ? { query } : {}),
        ...(pageParam ? { cursor: pageParam } : {}),
        limit: 24,
      });
      return { items: records<LibraryListResult["items"][number]>(page?.items), next: page.next };
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.next,
    retry: false,
  });
}

/** An uploaded picture is private to the Host, so its preview is read as bytes once. */
export function useUploadPreview(client: SocialClient, uploadId: string) {
  return useQuery({
    queryKey: [...kitKey(client, "media-preview"), uploadId],
    queryFn: async () => {
      const { base64, mime } = await client.request<{ base64: string; mime: string }>(
        "programs.media-preview",
        { uploadId },
      );
      return `data:${mime};base64,${base64}`;
    },
    staleTime: Infinity,
    gcTime: 60_000,
    retry: false,
  });
}
