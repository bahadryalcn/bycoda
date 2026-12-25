import { graphemeLength } from "../../../shared/lib/text/truncate";
import { isoTimestamp } from "../../../shared/lib/time/timestamps";
import {
  SocialPlatformError,
  type SocialAccount,
  type SocialAdapter,
  type SocialHttp,
  type SocialJob,
} from "../adapter";
import { BLUESKY_SERVICE, BLUESKY_VIDEO_SERVICE, blueskyServiceOrigin } from "../bluesky-service";
import { blueskyPostText } from "../publishingFormats";
import { blobRecord, blueskyImage, uploadedBlob, type BlueskyBlob } from "./bluesky-media";
import { textSpans } from "./bluesky-richtext";
import {
  beforePublish,
  certainlyNotPublished,
  contentSignature,
  mediaMime,
  mediaProcessing,
  publicationParts,
} from "./durable-publish";

export const BLUESKY_TEXT_LIMIT = 300;
const BLUESKY_TEXT_BYTES = 3000;
const BLUESKY_IMAGE_MAX = 4;
const POST = "app.bsky.feed.post";
const REPOST = "app.bsky.feed.repost";
const KEY_ALPHABET = "234567abcdefghijklmnopqrstuvwxyz";

type Preparation = NonNullable<NonNullable<SocialJob["preparation"]>["blueskyPost"]>;
type StrongRef = { uri: string; cid: string };

/** Documented record limits. Image size is known only when the file is read. */
export function blueskyContentIssue(job: Pick<SocialJob, "kind" | "payload">): string | undefined {
  const { media, link } = job.payload;
  if (job.kind !== "publish" && job.kind !== "comment")
    return "Bluesky accounts publish posts and comment on their own posts only.";
  if (job.kind === "comment" && media.length) return "A Bluesky comment is text only.";
  if (media.some((item) => item.kind !== "image" && item.kind !== "video"))
    return "Bluesky accepts images or one MP4 video.";
  if (media.some((item) => !item.uploadId || item.url))
    return "Bluesky needs uploaded files, not media addresses.";
  if (
    media.length > BLUESKY_IMAGE_MAX ||
    (media.length > 1 && media.some((item) => item.kind === "video"))
  )
    return "Bluesky accepts up to four images or one MP4 video, without mixing them.";
  if (media.some((item) => item.alt && item.alt.length > 1000))
    return "Bluesky alternative text must fit 1000 characters.";
  const text = blueskyPostText(job.payload);
  if (!text.trim() && !media.length && !link) return "Write a Bluesky post or attach media.";
  if (
    graphemeLength(text) > BLUESKY_TEXT_LIMIT ||
    new TextEncoder().encode(text).length > BLUESKY_TEXT_BYTES
  )
    return `Bluesky text must fit ${BLUESKY_TEXT_LIMIT} characters.`;
  return undefined;
}

/** Record keys are timestamps: 53 bits of microseconds and 10 random bits, in base 32. */
export function recordKey(now: number): string {
  const random = crypto.getRandomValues(new Uint16Array(2));
  let value =
    ((BigInt(Math.trunc(now)) * 1000n + BigInt(random[0]! % 1000)) << 10n) |
    BigInt(random[1]! % 1024);
  let key = "";
  for (let index = 0; index < 13; index++) {
    key = KEY_ALPHABET[Number(value & 31n)]! + key;
    value >>= 5n;
  }
  return key;
}

function assertAccount(account: SocialAccount) {
  const did = account.platformId;
  const origin = blueskyServiceOrigin(account.serviceUrl ?? BLUESKY_SERVICE);
  if (
    account.platform !== "bluesky" ||
    account.connection === "browser" ||
    !/^did:(?:plc|web):[a-z0-9.:%-]{1,250}$/i.test(did) ||
    !origin
  )
    throw new SocialPlatformError("denied");
  return { did, origin };
}

const strongRef = (value: { uri?: unknown; cid?: unknown } | undefined): StrongRef => {
  if (typeof value?.uri !== "string" || typeof value.cid !== "string")
    throw new SocialPlatformError("unknown");
  return { uri: value.uri, cid: value.cid };
};

const postUrl = (did: string, uri: string) =>
  `https://bsky.app/profile/${did}/post/${uri.slice(uri.lastIndexOf("/") + 1)}`;

export function createBlueskyAdapter(http: SocialHttp, now = Date.now): SocialAdapter {
  const readRecord = async (account: SocialAccount, token: string, rkey: string) => {
    const { did, origin } = assertAccount(account);
    return await http
      .atproto(origin, "com.atproto.repo.getRecord", token, {
        query: { repo: did, collection: POST, rkey },
      })
      .catch((error: unknown) => {
        if (
          error instanceof SocialPlatformError &&
          error.detail?.reasonCode === "bluesky.record_not_found"
        )
          return undefined;
        throw error;
      });
  };
  /** Only the account's own posts: the parent of a first comment and the subject of a repost. */
  const ownPost = async (account: SocialAccount, token: string, uri: string) => {
    const { did } = assertAccount(account);
    const prefix = `at://${did}/${POST}/`;
    const rkey = uri.startsWith(prefix) ? uri.slice(prefix.length) : "";
    if (!/^[A-Za-z0-9._~-]{1,512}$/.test(rkey)) throw new SocialPlatformError("unsupported");
    const record = await readRecord(account, token, rkey);
    if (!record) throw new SocialPlatformError("rejected");
    return { ref: strongRef(record), root: record.value?.reply?.root as StrongRef | undefined };
  };

  const facets = async (origin: string, token: string, text: string) => {
    const result: unknown[] = [];
    for (const { kind, value, byteStart, byteEnd } of textSpans(text)) {
      let feature: Record<string, string>;
      if (kind === "link") feature = { $type: "app.bsky.richtext.facet#link", uri: value };
      else if (kind === "tag") feature = { $type: "app.bsky.richtext.facet#tag", tag: value };
      else {
        const did = await http
          .atproto(origin, "com.atproto.identity.resolveHandle", token, {
            query: { handle: value },
          })
          .then((answer) => answer.did as unknown)
          .catch((error: unknown) => {
            // A name nobody has stays plain text, as it does in the Bluesky app.
            if (error instanceof SocialPlatformError && error.code === "rejected") return undefined;
            throw error;
          });
        if (typeof did !== "string") continue;
        feature = { $type: "app.bsky.richtext.facet#mention", did };
      }
      result.push({ index: { byteStart, byteEnd }, features: [feature] });
    }
    return result;
  };

  /** The video service writes the finished file into the account's own server. */
  const startVideo = async (
    { did, origin }: { did: string; origin: string },
    job: SocialJob,
    token: string,
    bytes: Uint8Array,
  ): Promise<string> => {
    if (mediaMime(bytes) !== "video/mp4") throw new SocialPlatformError("unsupported");
    const auth = await http.atproto(origin, "com.atproto.server.getServiceAuth", token, {
      query: {
        aud: `did:web:${new URL(origin).hostname}`,
        lxm: "com.atproto.repo.uploadBlob",
        exp: String(Math.floor(now() / 1000) + 30 * 60),
      },
    });
    if (typeof auth.token !== "string") throw new SocialPlatformError("unknown");
    // A refused upload answers with an empty job id, which names no job.
    const videoJob = (value: Record<string, any>): string | undefined => {
      const { jobId } = value.jobStatus ?? value;
      return typeof jobId === "string" && /^[\w-]{1,200}$/.test(jobId) ? jobId : undefined;
    };
    const answer = await http.atproto(
      BLUESKY_VIDEO_SERVICE,
      "app.bsky.video.uploadVideo",
      auth.token,
      {
        query: { did, name: `${job.id}.mp4` },
        bytes,
        mime: "video/mp4",
        // The same file sent again answers with the job that already holds it.
        accept: (value) => videoJob(value) !== undefined,
      },
    );
    const jobId = videoJob(answer);
    if (!jobId) throw new SocialPlatformError("unknown");
    return jobId;
  };

  return {
    ignoresPublishedPosts: true,
    async send(account, job, token, readMedia, checkpoint, beforeSubmit) {
      const { did, origin } = assertAccount(account);
      if (job.kind === "comment" && (!job.followUp || !job.payload.postId))
        throw new SocialPlatformError("unsupported");
      if (blueskyContentIssue(job)) throw new SocialPlatformError("unsupported");
      const signature = await contentSignature([did, ...publicationParts(job)]);
      let state: Preparation = job.preparation?.blueskyPost ?? { actorId: did, signature };
      if (state.actorId !== did || state.signature !== signature)
        throw new SocialPlatformError("denied");
      // A saved record key means the post may exist; only its own record can answer that.
      if (state.rkey) {
        const record = await readRecord(account, token, state.rkey);
        if (!record) throw new SocialPlatformError("unknown");
        const { uri } = strongRef(record);
        return { platformId: uri, url: postUrl(did, uri) };
      }
      const save = async (next: Preparation) => {
        state = next;
        job.preparation = { ...job.preparation, blueskyPost: state };
        await checkpoint?.(job.preparation);
      };
      const { media, link, postId } = job.payload;
      const text = blueskyPostText(job.payload);

      const uploadImages = async (): Promise<BlueskyBlob[]> => {
        const blobs = [...(state.blobs ?? [])];
        for (const item of media.slice(blobs.length)) {
          const bytes = await readMedia(item.uploadId!);
          const info = blueskyImage(bytes);
          const { blob } = await http.atproto(origin, "com.atproto.repo.uploadBlob", token, {
            bytes,
            mime: info.mimeType,
          });
          blobs.push(uploadedBlob(blob, info));
          await save({ ...state, blobs: [...blobs] });
        }
        return blobs;
      };
      const uploadVideo = async (): Promise<BlueskyBlob[]> => {
        if (state.blobs) return state.blobs;
        if (!state.videoJobId)
          await save({
            ...state,
            videoJobId: await startVideo(
              { did, origin },
              job,
              token,
              await readMedia(media[0]!.uploadId!),
            ),
          });
        const { jobStatus } = await http.atproto(
          BLUESKY_VIDEO_SERVICE,
          "app.bsky.video.getJobStatus",
          undefined,
          { query: { jobId: state.videoJobId! } },
        );
        if (jobStatus?.blob) {
          const blobs = [uploadedBlob(jobStatus.blob)];
          await save({ ...state, blobs });
          return blobs;
        }
        if (jobStatus?.state === "JOB_STATE_FAILED") {
          await save({ actorId: did, signature });
          throw new SocialPlatformError("rejected");
        }
        throw mediaProcessing(job, now());
      };

      const record = await beforePublish(job, now(), async () => {
        const video = media[0]?.kind === "video";
        const blobs = !media.length ? [] : video ? await uploadVideo() : await uploadImages();
        const spans = await facets(origin, token, text);
        const parent = job.kind === "comment" ? await ownPost(account, token, postId!) : undefined;
        const embed = video
          ? {
              $type: "app.bsky.embed.video",
              video: blobRecord(blobs[0]!),
              ...(media[0]!.alt ? { alt: media[0]!.alt } : {}),
            }
          : media.length
            ? {
                $type: "app.bsky.embed.images",
                images: media.map((item, index) => {
                  const blob = blobs[index]!;
                  return {
                    image: blobRecord(blob),
                    alt: item.alt ?? "",
                    ...(blob.width && blob.height
                      ? { aspectRatio: { width: blob.width, height: blob.height } }
                      : {}),
                  };
                }),
              }
            : link
              ? {
                  $type: "app.bsky.embed.external",
                  // The page's own title is not read: the post holds only what was approved.
                  external: { uri: link, title: new URL(link).hostname, description: "" },
                }
              : undefined;
        return {
          $type: POST,
          text,
          ...(spans.length ? { facets: spans } : {}),
          ...(embed ? { embed } : {}),
          ...(parent ? { reply: { root: parent.root ?? parent.ref, parent: parent.ref } } : {}),
        };
      });

      await save({ ...state, rkey: recordKey(now()) });
      let requested = false;
      try {
        await beforeSubmit?.();
        requested = true;
        const { uri } = strongRef(
          await http.atproto(origin, "com.atproto.repo.createRecord", token, {
            json: {
              repo: did,
              collection: POST,
              rkey: state.rkey,
              record: { ...record, createdAt: isoTimestamp(now()) },
            },
          }),
        );
        return { platformId: uri, url: postUrl(did, uri) };
      } catch (error) {
        // Files a refused post named are not reused: the server drops unused uploads after a while.
        if (certainlyNotPublished(error, requested))
          await save(requested ? { actorId: did, signature } : { ...state, rkey: undefined });
        throw error;
      }
    },
    async reconcile(account, job, token) {
      const { did } = assertAccount(account);
      const state = job.preparation?.blueskyPost;
      if (!state?.rkey || state.actorId !== did) return undefined;
      const record = await readRecord(account, token, state.rkey);
      if (!record) return undefined;
      const { uri } = strongRef(record);
      return { platformId: uri, url: postUrl(did, uri) };
    },
    async repostOwnPost(account, token, postId, beforeSubmit) {
      const { did, origin } = assertAccount(account);
      const { ref } = await ownPost(account, token, postId);
      await beforeSubmit();
      const { uri } = strongRef(
        await http.atproto(origin, "com.atproto.repo.createRecord", token, {
          json: {
            repo: did,
            collection: REPOST,
            record: { $type: REPOST, subject: ref, createdAt: isoTimestamp(now()) },
          },
        }),
      );
      return { platformId: uri, url: postUrl(did, postId) };
    },
    async poll() {
      return { events: [] };
    },
    async getAnalytics(account, token, postIds) {
      const { origin } = assertAccount(account);
      if (!postIds.length) return {};
      if (postIds.length > 25) throw new SocialPlatformError("unsupported");
      const answer = await http.atproto(origin, "app.bsky.feed.getPosts", token, {
        query: postIds.map((uri): [string, string] => ["uris", uri]),
      });
      const result: Awaited<ReturnType<NonNullable<SocialAdapter["getAnalytics"]>>> = {};
      for (const post of Array.isArray(answer.posts) ? answer.posts : []) {
        if (typeof post?.uri !== "string" || !postIds.includes(post.uri)) continue;
        const count = (value: unknown) => (Number.isFinite(value) ? Number(value) : undefined);
        const likes = count(post.likeCount);
        const comments = count(post.replyCount);
        const reposts = count(post.repostCount);
        const quotes = count(post.quoteCount);
        result[post.uri] = {
          ...(likes !== undefined ? { likes } : {}),
          ...(comments !== undefined ? { comments } : {}),
          ...(reposts !== undefined || quotes !== undefined
            ? { shares: (reposts ?? 0) + (quotes ?? 0) }
            : {}),
        };
      }
      return result;
    },
  };
}
