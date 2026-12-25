import { SocialPlatformError, type SocialJob } from "../adapter";

/** Saved preparation is reused only for the exact account and content it was made for. */
export async function contentSignature(parts: unknown): Promise<string> {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(parts)),
  );
  return [...new Uint8Array(hash)].map((value) => value.toString(16).padStart(2, "0")).join("");
}

/** The file type by content; names and declared types are never trusted. */
export function mediaMime(bytes: Uint8Array): "image/png" | "image/jpeg" | "video/mp4" | undefined {
  if ([137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value))
    return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 12 && String.fromCharCode(...bytes.subarray(4, 8)) === "ftyp")
    return "video/mp4";
  return undefined;
}

// The Host gives an uploaded file a new public address for every attempt; its ID names the file.
export const publicationParts = ({ kind, payload }: Pick<SocialJob, "kind" | "payload">) => [
  kind,
  payload.text,
  payload.link ?? null,
  payload.postId ?? null,
  payload.media.map((item) => [
    item.kind,
    item.uploadId ? null : (item.url ?? null),
    item.uploadId ?? null,
    item.alt ?? "",
  ]),
];

/** The wait grows with every attempt, because a job has a fixed number of attempts. */
export const mediaProcessing = (job: Pick<SocialJob, "attempts">, now: number) =>
  new SocialPlatformError(
    "processing",
    now + Math.min(300_000, 15_000 * 2 ** Math.max(0, job.attempts - 1)),
  );

const UNANSWERED =
  "The platform did not answer while the post was prepared. It will be tried again.";

/**
 * Runs steps that cannot publish anything. A lost answer there is safe to repeat, unlike a lost
 * answer to the publish call itself, which goes to review.
 */
export async function beforePublish<T>(
  job: Pick<SocialJob, "attempts">,
  now: number,
  steps: () => Promise<T>,
): Promise<T> {
  try {
    return await steps();
  } catch (error) {
    if (error instanceof SocialPlatformError && error.code === "unknown")
      throw new SocialPlatformError("processing", mediaProcessing(job, now).retryAt, {
        reason: UNANSWERED,
      });
    throw error;
  }
}

/** True when the platform certainly created nothing: it refused, or the request never left. */
export const certainlyNotPublished = (error: unknown, requested: boolean): boolean =>
  !requested || (error instanceof SocialPlatformError && error.code !== "unknown");
