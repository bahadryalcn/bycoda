import { isoTimestamp } from "../../../shared/lib/time/timestamps";
import {
  SocialPlatformError,
  type PinterestBoard,
  type PinterestPublishOptions,
  type SocialAccount,
  type SocialAdapter,
  type SocialHttp,
  type SocialJob,
} from "../adapter";
import {
  beforePublish,
  certainlyNotPublished,
  contentSignature,
  mediaMime,
  mediaProcessing,
  publicationParts,
} from "./durable-publish";

const API = "https://api.pinterest.com/v5";
export const PINTEREST_DESCRIPTION_LIMIT = 800;
export const PINTEREST_TITLE_LIMIT = 100;
const ALT_LIMIT = 500;
const LINK_LIMIT = 2048;
const IMAGE_BYTES = 20 * 1024 * 1024;
const BOARD_PAGE = 100;
/** Pin analytics reach back 90 days at most. */
const ANALYTICS_DAYS = 89;
/** Pinterest makes the cover from this second of the video. */
const COVER_SECOND = 1;

type Preparation = NonNullable<NonNullable<SocialJob["preparation"]>["pinterestPin"]>;

const boardId = (value: unknown): value is string =>
  typeof value === "string" && /^\d{1,30}$/.test(value);
const pinId = (value: unknown): string => {
  if (typeof value !== "string" || !/^\d{1,30}$/.test(value))
    throw new SocialPlatformError("unknown");
  return value;
};

/** Accepts exactly the stored shape; owner text for a wrong value comes from the caller. */
export function parsePinterestPublishOptions(raw: unknown): PinterestPublishOptions {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new Error("Invalid Pinterest options.");
  const { boardId: board, boardName, title, ...rest } = raw as Record<string, unknown>;
  if (Object.keys(rest).length) throw new Error("Unknown Pinterest option.");
  if (!boardId(board)) throw new Error("Choose a Pinterest board.");
  if (boardName !== undefined && (typeof boardName !== "string" || boardName.length > 200))
    throw new Error("Invalid Pinterest board name.");
  if (title !== undefined && (typeof title !== "string" || title.length > PINTEREST_TITLE_LIMIT))
    throw new Error(`Pinterest titles must fit ${PINTEREST_TITLE_LIMIT} characters.`);
  return {
    boardId: board,
    ...(boardName ? { boardName } : {}),
    ...(title?.trim() ? { title: title.trim() } : {}),
  };
}

export function pinterestContentIssue(
  job: Pick<SocialJob, "kind" | "payload">,
): string | undefined {
  const { media, text, link, pinterest } = job.payload;
  if (job.kind !== "publish") return "Pinterest accounts publish Pins only.";
  if (!boardId(pinterest?.boardId)) return "Choose a Pinterest board.";
  if (pinterest.title && pinterest.title.length > PINTEREST_TITLE_LIMIT)
    return `Pinterest titles must fit ${PINTEREST_TITLE_LIMIT} characters.`;
  if (media.length !== 1 || (media[0]!.kind !== "image" && media[0]!.kind !== "video"))
    return "A Pin needs one image or one MP4 video.";
  if (!media[0]!.uploadId || media[0]!.url)
    return "Pinterest needs an uploaded file, not a media address.";
  if (media[0]!.alt && media[0]!.alt.length > ALT_LIMIT)
    return `Pinterest alternative text must fit ${ALT_LIMIT} characters.`;
  if (text.length > PINTEREST_DESCRIPTION_LIMIT)
    return `Pinterest descriptions must fit ${PINTEREST_DESCRIPTION_LIMIT} characters.`;
  if (link && link.length > LINK_LIMIT) return `Pinterest links must fit ${LINK_LIMIT} characters.`;
  return undefined;
}

function assertAccount(account: SocialAccount) {
  if (
    account.platform !== "pinterest" ||
    account.connection === "browser" ||
    !/^[\w-]{1,100}$/.test(account.platformId)
  )
    throw new SocialPlatformError("denied");
  return account.platformId;
}

function imageSource(bytes: Uint8Array) {
  const type = mediaMime(bytes);
  if (!type?.startsWith("image/") || bytes.length > IMAGE_BYTES)
    throw new SocialPlatformError("unsupported");
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  return { source_type: "image_base64", content_type: type, data: btoa(binary) };
}

export function createPinterestAdapter(http: SocialHttp, now = Date.now): SocialAdapter {
  const read = async (path: string, token: string) =>
    (await http.request(`${API}/${path}`, token)).value;
  return {
    ignoresPublishedPosts: true,
    async send(account, job, token, readMedia, checkpoint, beforeSubmit) {
      const actorId = assertAccount(account);
      if (pinterestContentIssue(job)) throw new SocialPlatformError("unsupported");
      const { text, link, pinterest } = job.payload;
      const item = job.payload.media[0]!;
      const signature = await contentSignature([
        actorId,
        ...publicationParts(job),
        pinterest!.boardId,
        pinterest!.title ?? null,
      ]);
      let state: Preparation = job.preparation?.pinterestPin ?? { actorId, signature };
      if (state.actorId !== actorId || state.signature !== signature)
        throw new SocialPlatformError("denied");
      // Pinterest offers no exact check for a lost answer, so the Pin stays with the owner.
      if (state.submitted) throw new SocialPlatformError("unknown");
      const save = async (next: Preparation) => {
        state = next;
        job.preparation = { ...job.preparation, pinterestPin: state };
        await checkpoint?.(job.preparation);
      };
      const videoSource = async () => {
        if (!state.mediaId) {
          const bytes = await readMedia(item.uploadId!);
          if (mediaMime(bytes) !== "video/mp4") throw new SocialPlatformError("unsupported");
          const { value } = await http.json(`${API}/media`, token, { media_type: "video" });
          const mediaId = pinId(value.media_id);
          await http.uploadPinterestVideo(value.upload_url, value.upload_parameters, bytes);
          // Saved only after the whole file arrived; an interrupted upload starts with a new ID.
          await save({ ...state, mediaId });
        }
        const { status } = await read(`media/${pinId(state.mediaId)}`, token);
        if (status === "registered" || status === "processing") throw mediaProcessing(job, now());
        if (status !== "succeeded") {
          await save({ actorId, signature });
          throw new SocialPlatformError(status === "failed" ? "rejected" : "unknown");
        }
        return {
          source_type: "video_id",
          media_id: state.mediaId,
          cover_image_key_frame_time: COVER_SECOND,
        };
      };
      const source = await beforePublish(job, now(), async () =>
        item.kind === "video" ? videoSource() : imageSource(await readMedia(item.uploadId!)),
      );
      await save({ ...state, submitted: true });
      let requested = false;
      try {
        await beforeSubmit?.();
        requested = true;
        const { value } = await http.json(`${API}/pins`, token, {
          board_id: pinterest!.boardId,
          ...(pinterest!.title ? { title: pinterest!.title } : {}),
          ...(text ? { description: text } : {}),
          ...(link ? { link } : {}),
          ...(item.alt ? { alt_text: item.alt } : {}),
          media_source: source,
        });
        const platformId = pinId(value.id);
        return { platformId, url: `https://www.pinterest.com/pin/${platformId}/` };
      } catch (error) {
        if (certainlyNotPublished(error, requested)) {
          const { submitted: _submitted, ...open } = state;
          await save(open);
        }
        throw error;
      }
    },
    async pinterestBoards(account, token, cursor) {
      assertAccount(account);
      const query = new URLSearchParams({ page_size: String(BOARD_PAGE) });
      if (cursor) query.set("bookmark", cursor);
      const value = await read(`boards?${query}`, token);
      const boards = (Array.isArray(value.items) ? value.items : []).flatMap(
        (item: { id?: unknown; name?: unknown; privacy?: unknown }): PinterestBoard[] =>
          boardId(item?.id) && typeof item.name === "string"
            ? [
                {
                  id: item.id,
                  name: item.name.slice(0, 200),
                  secret: item.privacy === "SECRET" || item.privacy === "PROTECTED",
                },
              ]
            : [],
      );
      return {
        boards,
        ...(typeof value.bookmark === "string" && value.bookmark ? { next: value.bookmark } : {}),
      };
    },
    async poll() {
      return { events: [] };
    },
    async getAnalytics(account, token, postIds) {
      assertAccount(account);
      const day = (at: number) => isoTimestamp(at)!.slice(0, 10);
      const query = new URLSearchParams({
        start_date: day(now() - ANALYTICS_DAYS * 86_400_000),
        end_date: day(now()),
        metric_types: "IMPRESSION,SAVE,TOTAL_COMMENTS,TOTAL_REACTIONS",
      });
      const result: Awaited<ReturnType<NonNullable<SocialAdapter["getAnalytics"]>>> = {};
      for (const postId of postIds) {
        const value = await read(`pins/${pinId(postId)}/analytics?${query}`, token);
        const all = value.all ?? {};
        const count = (name: string): number | undefined => {
          const metric = all.lifetime_metrics?.[name] ?? all.summary_metrics?.[name];
          return Number.isFinite(metric) ? Number(metric) : undefined;
        };
        const impressions = count("IMPRESSION");
        const likes = count("TOTAL_REACTIONS");
        const comments = count("TOTAL_COMMENTS");
        const shares = count("SAVE");
        result[postId] = {
          ...(impressions !== undefined ? { impressions } : {}),
          ...(likes !== undefined ? { likes } : {}),
          ...(comments !== undefined ? { comments } : {}),
          ...(shares !== undefined ? { shares } : {}),
        };
      }
      return result;
    },
  };
}
