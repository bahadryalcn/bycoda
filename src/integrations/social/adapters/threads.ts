import {
  SocialPlatformError,
  type SocialAccount,
  type SocialAdapter,
  type SocialHttp,
  type SocialJob,
  type SocialSendResult,
} from "../adapter";
import { threadsTextLength } from "../publishingFormats";
import {
  beforePublish,
  certainlyNotPublished,
  contentSignature,
  mediaProcessing,
  publicationParts,
} from "./durable-publish";

const API = "https://graph.threads.com/v1.0";
export const THREADS_TEXT_LIMIT = 500;
export const THREADS_CAROUSEL_MAX = 20;
const LINK_LIMIT = 5;
const CONTAINER_LIFETIME = 24 * 60 * 60_000;

type Preparation = NonNullable<NonNullable<SocialJob["preparation"]>["threadsMedia"]>;

const threadsText = ({ text, link }: SocialJob["payload"]) =>
  [text, link].filter(Boolean).join("\n");

const threadsId = (value: unknown): string => {
  if (typeof value !== "string" || !/^[1-9]\d{0,29}$/.test(value))
    throw new SocialPlatformError("unknown");
  return value;
};

function publicHttps(value: unknown): value is string {
  const parsed = typeof value === "string" && value.length <= 2048 ? URL.parse(value) : null;
  return parsed?.protocol === "https:" && !parsed.username && !parsed.password;
}

/**
 * Documented bounds only; Threads still checks the fetched files. `publicUploads`: the Host adds
 * the public address of an uploaded file when it sends the post.
 */
export function threadsContentIssue(
  job: Pick<SocialJob, "kind" | "payload">,
  publicUploads = false,
): string | undefined {
  const { media } = job.payload;
  if (job.kind !== "publish" && job.kind !== "comment")
    return "Threads accounts publish posts and comment on their own posts only.";
  if (job.kind === "comment" && media.length) return "A Threads comment is text only.";
  if (media.length > THREADS_CAROUSEL_MAX)
    return `Threads accepts up to ${THREADS_CAROUSEL_MAX} images and videos in one post.`;
  if (media.some((item) => item.kind !== "image" && item.kind !== "video"))
    return "Threads accepts images and videos only.";
  if (media.some((item) => !publicHttps(item.url) && !(publicUploads && item.uploadId)))
    return "Threads reads images and videos from public HTTPS addresses.";
  if (media.some((item) => item.alt && item.alt.length > 1000))
    return "Threads alternative text must fit 1000 characters.";
  const text = threadsText(job.payload);
  if (!text.trim() && !media.length) return "Write a Threads post or attach media.";
  if (threadsTextLength(text) > THREADS_TEXT_LIMIT)
    return `Threads text, including links, must fit ${THREADS_TEXT_LIMIT} characters.`;
  if (new Set(text.match(/https?:\/\/\S+/gi)).size > LINK_LIMIT)
    return `Threads accepts up to ${LINK_LIMIT} links in one post.`;
  return undefined;
}

function assertAccount(account: SocialAccount) {
  if (account.platform !== "threads" || account.connection === "browser")
    throw new SocialPlatformError("denied");
  return threadsId(account.platformId);
}

/**
 * Threads publishes in two calls: create a media container, then publish it. Every container ID is
 * saved before the next call, and publishing the same container again returns the existing post.
 */
export function createThreadsAdapter(http: SocialHttp, now = Date.now): SocialAdapter {
  const create = async (path: string, token: string, fields: Record<string, string>) => {
    const { value } = await http.request(`${API}/${path}`, token, {
      method: "POST",
      body: new URLSearchParams(fields),
    });
    return value;
  };
  const containerStatus = async (id: string, token: string): Promise<unknown> =>
    (await http.request(`${API}/${threadsId(id)}?fields=status`, token)).value.status;

  const published = async (value: unknown, token: string): Promise<SocialSendResult> => {
    const platformId = threadsId(value);
    // The post exists now, so a missing address must not change the outcome.
    const link = await http
      .request(`${API}/${platformId}?fields=permalink`, token)
      .then(({ value: post }) => URL.parse(String(post.permalink)))
      .catch(() => null);
    return {
      platformId,
      ...(link && ["https://www.threads.com", "https://www.threads.net"].includes(link.origin)
        ? { url: link.href }
        : {}),
    };
  };

  /** Only a container that Threads itself reports as published is asked for its post again. */
  const existing = async (
    account: SocialAccount,
    state: Preparation,
    token: string,
  ): Promise<SocialSendResult | undefined> => {
    if (!state.submitted || !state.containerId || state.actorId !== account.platformId)
      return undefined;
    if ((await containerStatus(state.containerId, token)) !== "PUBLISHED") return undefined;
    const value = await create(`${assertAccount(account)}/threads_publish`, token, {
      creation_id: threadsId(state.containerId),
    });
    return await published(value.id, token);
  };

  return {
    ignoresPublishedPosts: true,
    async send(account, job, token, _media, checkpoint, beforeSubmit) {
      const actor = assertAccount(account);
      if (job.kind === "comment" && (!job.followUp || !job.payload.postId))
        throw new SocialPlatformError("unsupported");
      if (threadsContentIssue(job)) throw new SocialPlatformError("unsupported");
      const signature = await contentSignature([actor, ...publicationParts(job)]);
      let state: Preparation = job.preparation?.threadsMedia ?? {
        actorId: actor,
        signature,
        startedAt: now(),
      };
      if (state.actorId !== actor || state.signature !== signature)
        throw new SocialPlatformError("denied");
      if (state.submitted) {
        const result = await existing(account, state, token);
        if (!result) throw new SocialPlatformError("unknown");
        return result;
      }
      // Unpublished containers expire after a day; nothing was posted, so preparation starts over.
      if (now() - state.startedAt >= CONTAINER_LIFETIME)
        state = { actorId: actor, signature, startedAt: now() };
      const save = async (next: Preparation) => {
        state = next;
        job.preparation = { ...job.preparation, threadsMedia: state };
        await checkpoint?.(job.preparation);
      };
      const ready = async (id: string) => {
        const status = await containerStatus(id, token);
        if (status === "FINISHED") return;
        if (status === "IN_PROGRESS") throw mediaProcessing(job, now());
        if (status !== "ERROR" && status !== "EXPIRED") throw new SocialPlatformError("unknown");
        // The next try of the owner prepares new containers instead of reading the failed ones.
        await save({ actorId: actor, signature, startedAt: now() });
        throw new SocialPlatformError("rejected");
      };
      const { media, postId } = job.payload;
      const text = threadsText(job.payload);
      const file = (item: (typeof media)[number]) => ({
        media_type: item.kind === "video" ? "VIDEO" : "IMAGE",
        [item.kind === "video" ? "video_url" : "image_url"]: item.url!,
        ...(item.alt ? { alt_text: item.alt } : {}),
      });
      const containerId = await beforePublish(job, now(), async () => {
        if (!state.containerId) {
          const childIds = [...(state.childIds ?? [])];
          if (media.length > 1) {
            for (const item of media.slice(childIds.length)) {
              const value = await create(`${actor}/threads`, token, {
                ...file(item),
                is_carousel_item: "true",
              });
              childIds.push(threadsId(value.id));
              await save({ ...state, childIds: [...childIds] });
            }
            for (const id of childIds) await ready(id);
          }
          const value = await create(`${actor}/threads`, token, {
            ...(media.length > 1
              ? { media_type: "CAROUSEL", children: childIds.join(",") }
              : media.length
                ? file(media[0]!)
                : { media_type: "TEXT" }),
            ...(text ? { text } : {}),
            ...(job.kind === "comment" ? { reply_to_id: threadsId(postId) } : {}),
          });
          await save({ ...state, containerId: threadsId(value.id) });
        }
        await ready(state.containerId!);
        return state.containerId!;
      });
      await save({ ...state, submitted: true });
      let requested = false;
      let value: Record<string, unknown>;
      try {
        await beforeSubmit?.();
        requested = true;
        value = await create(`${actor}/threads_publish`, token, { creation_id: containerId });
      } catch (error) {
        if (certainlyNotPublished(error, requested)) {
          const { submitted: _submitted, ...open } = state;
          await save(open);
        }
        throw error;
      }
      return await published(value.id, token);
    },
    async reconcile(account, job, token) {
      const state = job.preparation?.threadsMedia;
      return state && (await existing(account, state, token));
    },
    async repostOwnPost(account, token, postId, beforeSubmit) {
      assertAccount(account);
      const id = threadsId(postId);
      await beforeSubmit();
      await create(`${id}/repost`, token, {});
      // The prefix keeps the repost apart from the published post itself.
      return { platformId: `repost:${id}` };
    },
    async poll() {
      return { events: [] };
    },
    async getAnalytics(account, token, postIds) {
      assertAccount(account);
      const result: Awaited<ReturnType<NonNullable<SocialAdapter["getAnalytics"]>>> = {};
      for (const postId of postIds) {
        const { value } = await http.request(
          `${API}/${threadsId(postId)}/insights?metric=views,likes,replies,reposts,quotes,shares`,
          token,
        );
        const read = (name: string): number | undefined => {
          const metric = (Array.isArray(value.data) ? value.data : []).find(
            (item: { name?: unknown }) => item?.name === name,
          )?.values?.[0]?.value;
          return Number.isFinite(metric) ? Number(metric) : undefined;
        };
        const passedOn = ["reposts", "quotes", "shares"].map(read);
        const views = read("views");
        const likes = read("likes");
        const comments = read("replies");
        result[postId] = {
          ...(views !== undefined ? { views } : {}),
          ...(likes !== undefined ? { likes } : {}),
          ...(comments !== undefined ? { comments } : {}),
          ...(passedOn.some((count) => count !== undefined)
            ? { shares: passedOn.reduce<number>((sum, count) => sum + (count ?? 0), 0) }
            : {}),
        };
      }
      return result;
    },
  };
}
