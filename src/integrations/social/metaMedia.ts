import type { SocialAccount, SocialJob } from "../../features/social/model/social";
import { SocialHttp, SocialPlatformError, type SocialSendResult } from "./adapter";
import {
  INSTAGRAM_CAROUSEL_MAX,
  instagramPostFields,
  instagramPublishOptionsIssue,
  instagramStoryAccountIssue,
  instagramTagFields,
  parseInstagramPublishOptions,
} from "./adapters/instagram-publish";
import { facebookScheduleTime } from "./adapters/facebook-schedule";

type Platform = "instagram" | "facebook";
type Preparation = NonNullable<SocialJob["preparation"]>;
type Checkpoint = (state: Preparation) => void | Promise<void>;
type ReadMedia = (id: string) => Promise<Uint8Array>;
const lifetime = 24 * 60 * 60_000;
const content = (job: Pick<SocialJob, "payload">) =>
  [job.payload.text, job.payload.link].filter(Boolean).join("\n");

function https(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 4000) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password && !parsed.hash;
  } catch {
    return false;
  }
}

/**
 * Conservative local bounds; Meta still validates the fetched file and account permissions.
 * `publicUploads`: the Host adds the public address of an uploaded file when it sends the post.
 */
export function metaPublishingIssue(
  platform: Platform,
  job: Pick<SocialJob, "kind" | "payload">,
  publicUploads = false,
): string | undefined {
  if (job.kind !== "publish") return "Meta media preparation supports publication only.";
  const items = job.payload.media;
  if (platform === "instagram" && (items.length < 1 || items.length > INSTAGRAM_CAROUSEL_MAX))
    return `Instagram requires one to ${INSTAGRAM_CAROUSEL_MAX} media items.`;
  if (platform === "facebook" && items.length > 4) return "Facebook accepts up to four images.";
  if (
    items.some((item) =>
      platform === "facebook" && item.kind === "image" && item.uploadId
        ? false
        : // An Instagram file may keep its upload id beside the Host's public URL: the id holds the
          // file in custody until the send, and Meta fetches the URL.
          !(https(item.url) || (publicUploads && platform === "instagram" && item.uploadId)) ||
          (!!item.uploadId && platform !== "instagram") ||
          (item.kind !== "image" && item.kind !== "video"),
    )
  )
    return "Meta API publishing requires public HTTPS image or video URLs.";
  if (items.some((item) => item.alt && (item.kind !== "image" || item.alt.length > 1000)))
    return "Meta alternative text accepts images and up to 1000 characters.";
  if (platform === "facebook" && items.some((item) => item.kind !== "image"))
    return "Choose Facebook Video, Reel, or Story for a video attachment.";
  if (platform === "instagram" && content(job).length > 2200)
    return "Instagram captions, including links, must fit 2200 characters.";
  if (platform === "facebook" && content(job).length > 63_206)
    return "Facebook text, including links, must fit 63,206 characters.";
  if (platform === "instagram")
    return instagramPublishOptionsIssue(job.payload.instagram, items, content(job));
  return undefined;
}

function identifier(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_:-]{1,300}$/.test(value))
    throw new SocialPlatformError("unknown");
  return value;
}
const pathId = (value: string) => encodeURIComponent(identifier(value));
const permalink = (platform: Platform, value: unknown): string | undefined => {
  if (!https(value)) return;
  const parsed = new URL(value);
  if (parsed.origin !== `https://www.${platform}.com`) return;
  return parsed.toString();
};

async function signature(
  platform: Platform,
  account: SocialAccount,
  job: SocialJob,
): Promise<string> {
  const bytes = new TextEncoder().encode(
    JSON.stringify([
      platform,
      account.platformId,
      job.kind,
      job.payload.text,
      job.payload.link ?? null,
      // An uploaded file gets a new public URL for every attempt; its ID, added below, names it.
      job.payload.media.map((item) => [
        item.kind,
        item.uploadId ? null : item.url,
        item.alt ?? null,
      ]),
      ...(platform === "instagram" && job.payload.instagram
        ? [parseInstagramPublishOptions(job.payload.instagram)]
        : []),
      ...(platform === "facebook" && job.payload.facebook?.target === "feed"
        ? [job.payload.facebook.scheduledPublishAt]
        : []),
      ...(job.payload.media.some((item) => item.uploadId)
        ? [job.payload.media.map((item) => item.uploadId ?? null)]
        : []),
    ]),
  );
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(hash)].map((value) => value.toString(16).padStart(2, "0")).join("");
}

/** The Page Photos edge accepts either an HTTPS URL or multipart JPEG/PNG media. */
export async function uploadFacebookPhoto(
  http: SocialHttp,
  endpoint: string,
  token: string,
  image: SocialJob["payload"]["media"][number],
  read: ReadMedia | undefined,
  beforeSubmit?: () => Promise<void>,
): Promise<string> {
  const fields = { published: false, ...(image.alt ? { alt_text_custom: image.alt } : {}) };
  if (!image.uploadId) {
    await beforeSubmit?.();
    const { value } = await http.json(endpoint, token, { ...fields, url: image.url });
    return identifier(value.id);
  }
  if (!read) throw new SocialPlatformError("unsupported");
  const bytes = await read(image.uploadId);
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every(
    (byte, index) => bytes[index] === byte,
  );
  if ((!jpeg && !png) || bytes.length > 10_000_000) throw new SocialPlatformError("unsupported");
  const mime = jpeg ? "image/jpeg" : "image/png";
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.set(key, String(value));
  form.set(
    "source",
    new Blob([new Uint8Array(bytes)], { type: mime }),
    jpeg ? "photo.jpg" : "photo.png",
  );
  await beforeSubmit?.();
  const { value } = await http.request(endpoint, token, { method: "POST", body: form });
  return identifier(value.id);
}

/**
 * Meta's container/child and unpublished-photo flows. Preparation IDs are saved
 * before proceeding; a publish ID is saved before the optional permalink read.
 * The official Meta SDK defines these parameters on IGUser.create_media,
 * IGUser.create_media_publish, Page.create_photo and Page.create_feed.
 */
export async function publishMetaMedia(
  http: SocialHttp,
  platform: Platform,
  account: SocialAccount,
  job: SocialJob,
  token: string,
  graphVersion: string,
  checkpoint?: Checkpoint,
  beforeSubmit?: () => Promise<void>,
  now = Date.now,
  read?: ReadMedia,
): Promise<SocialSendResult> {
  if (
    account.platform !== platform ||
    account.connection === "browser" ||
    account.accountType !== (platform === "instagram" ? "professional" : "page")
  )
    throw new SocialPlatformError("denied");
  if (!/^v\d+\.0$/.test(graphVersion) || metaPublishingIssue(platform, job))
    throw new SocialPlatformError("unsupported");
  const instagram = platform === "instagram" ? job.payload.instagram : undefined;
  const story = instagram?.format === "story";
  if (instagramStoryAccountIssue(instagram, account.instagramAccountType))
    throw new SocialPlatformError("unsupported");
  const origin = `https://graph.${platform === "instagram" ? "instagram" : "facebook"}.com`;
  // Meta documents 20-child carousels and the extended options on the v27 publishing endpoint.
  const version =
    platform === "instagram" &&
    (job.payload.media.length > 10 || instagram) &&
    Number(graphVersion.slice(1, -2)) < 27
      ? "v27.0"
      : graphVersion;
  const endpoint = (path: string) => `${origin}/${version}/${path}`;
  const actor = pathId(account.platformId);
  const expectedSignature = await signature(platform, account, job);
  let state: Preparation = { ...job.preparation };
  if (state.containerId) identifier(state.containerId);
  for (const mediaId of state.mediaIds ?? []) identifier(mediaId);
  const previous = state.metaMedia;
  const startedAt = now();
  if (!Number.isFinite(startedAt)) throw new SocialPlatformError("rejected");
  if (previous) {
    if (
      previous.platform !== platform ||
      previous.actorId !== account.platformId ||
      previous.signature !== expectedSignature ||
      !Number.isFinite(previous.startedAt) ||
      previous.startedAt > startedAt + 5 * 60_000
    )
      throw new SocialPlatformError("denied");
    if (!previous.publishedId && startedAt - previous.startedAt >= lifetime)
      throw new SocialPlatformError("rejected");
  } else {
    // Preserve the old single-image Instagram container checkpoint. Other
    // unbound IDs cannot be safely reinterpreted as carousel/photo preparation.
    if (
      state.mediaIds?.length ||
      (state.containerId &&
        (platform !== "instagram" ||
          !!instagram ||
          job.payload.media.length !== 1 ||
          job.payload.media[0]?.kind !== "image"))
    )
      throw new SocialPlatformError("unknown");
    state.metaMedia = {
      platform,
      actorId: account.platformId,
      signature: expectedSignature,
      startedAt,
    };
  }
  const save = async () => {
    job.preparation = { ...state, mediaIds: state.mediaIds ? [...state.mediaIds] : undefined };
    await checkpoint?.(job.preparation);
  };
  const result = async (publishedId: string): Promise<SocialSendResult> => {
    const platformId = identifier(publishedId);
    if (platform === "facebook" && job.payload.facebook?.target === "feed") return { platformId };
    if (platform === "facebook")
      return { platformId, url: `https://www.facebook.com/${pathId(platformId)}` };
    const details = await http
      .request(endpoint(`${pathId(platformId)}?fields=permalink`), token)
      .catch(() => undefined);
    return { platformId, url: permalink(platform, details?.value.permalink) };
  };
  if (previous?.publishedId) return result(previous.publishedId);
  if (platform === "instagram" && previous?.instagramSubmitted)
    throw new SocialPlatformError("unknown");
  const nativeSchedule =
    platform === "facebook" && job.payload.facebook?.target === "feed"
      ? job.payload.facebook.scheduledPublishAt
      : undefined;
  if (nativeSchedule !== undefined && facebookScheduleTime(nativeSchedule, startedAt) === undefined)
    throw new SocialPlatformError("rejected");
  await save();
  const ready = async (containerId: string) => {
    const { value } = await http.request(
      endpoint(`${pathId(containerId)}?fields=status_code`),
      token,
    );
    if (value.status_code === "IN_PROGRESS")
      throw new SocialPlatformError("rate_limit", now() + 60_000);
    if (value.status_code === "ERROR" || value.status_code === "EXPIRED")
      throw new SocialPlatformError("rejected");
    if (value.status_code !== "FINISHED") throw new SocialPlatformError("unknown");
  };
  const items = job.payload.media;
  if (platform === "instagram") {
    if (!state.containerId) {
      const carousel = items.length > 1;
      if (carousel) {
        const ids = [...(state.mediaIds ?? [])];
        if (ids.length > items.length) throw new SocialPlatformError("unknown");
        for (let index = 0; index < items.length; index++) {
          const item = items[index];
          if (!ids[index]) {
            const { value } = await http.json(endpoint(`${actor}/media`), token, {
              ...(item.kind === "image"
                ? { image_url: item.url, ...(item.alt ? { alt_text: item.alt } : {}) }
                : { media_type: "VIDEO", video_url: item.url }),
              is_carousel_item: true,
              ...instagramTagFields(instagram, index),
            });
            ids[index] = identifier(value.id);
            state.mediaIds = [...ids];
            await save();
          }
          await ready(ids[index]);
        }
        const { value } = await http.json(endpoint(`${actor}/media`), token, {
          media_type: "CAROUSEL",
          children: ids,
          caption: content(job),
          ...instagramPostFields(instagram),
        });
        state.containerId = identifier(value.id);
      } else {
        const item = items[0];
        const { value } = await http.json(endpoint(`${actor}/media`), token, {
          ...(story
            ? {
                media_type: "STORIES",
                ...(item.kind === "image" ? { image_url: item.url } : { video_url: item.url }),
              }
            : {
                ...(item.kind === "image"
                  ? { image_url: item.url, ...(item.alt ? { alt_text: item.alt } : {}) }
                  : { media_type: "REELS", video_url: item.url, share_to_feed: true }),
                caption: content(job),
              }),
          ...instagramPostFields(instagram),
          ...instagramTagFields(instagram, 0),
        });
        state.containerId = identifier(value.id);
      }
      await save();
    }
    await ready(state.containerId);
    state.metaMedia = { ...state.metaMedia!, instagramSubmitted: true };
    await save();
    let publishedId: string;
    let submissionStarted = false;
    try {
      await beforeSubmit?.();
      submissionStarted = true;
      const { value } = await http.json(endpoint(`${actor}/media_publish`), token, {
        creation_id: state.containerId,
      });
      publishedId = identifier(value.id);
    } catch (error) {
      // A provider rate-limit response is an explicit refusal. An unknown outcome stays sealed.
      if (
        !submissionStarted ||
        (error instanceof SocialPlatformError && error.code === "rate_limit")
      ) {
        delete state.metaMedia.instagramSubmitted;
        await save();
      }
      throw error;
    }
    state = { ...state, metaMedia: { ...state.metaMedia!, publishedId } };
    try {
      await save();
    } catch {
      throw new SocialPlatformError("unknown");
    }
    return result(publishedId);
  }
  const ids = [...(state.mediaIds ?? [])];
  if (ids.length > items.length) throw new SocialPlatformError("unknown");
  for (let index = ids.length; index < items.length; index++) {
    const item = items[index];
    ids.push(
      await uploadFacebookPhoto(
        http,
        endpoint(`${actor}/photos`),
        token,
        item,
        read,
        item.uploadId ? beforeSubmit : undefined,
      ),
    );
    state.mediaIds = [...ids];
    await save();
  }
  await beforeSubmit?.();
  const scheduledPublishTime =
    nativeSchedule === undefined ? undefined : facebookScheduleTime(nativeSchedule, now());
  if (nativeSchedule !== undefined && scheduledPublishTime === undefined)
    throw new SocialPlatformError("rejected");
  const { value } = await http.json(endpoint(`${actor}/feed`), token, {
    ...(items.length
      ? { message: content(job), attached_media: ids.map((media_fbid) => ({ media_fbid })) }
      : { message: job.payload.text, ...(job.payload.link ? { link: job.payload.link } : {}) }),
    ...(scheduledPublishTime !== undefined
      ? { published: false, scheduled_publish_time: scheduledPublishTime }
      : {}),
  });
  const publishedId = identifier(value.id);
  state = { ...state, metaMedia: { ...state.metaMedia!, publishedId } };
  try {
    await save();
  } catch {
    throw new SocialPlatformError("unknown");
  }
  return result(publishedId);
}
