import type { SocialJob } from "../../../src/features/social/model/social";

/** When the platform itself makes an accepted post public, or undefined when it already did. */
export function heldUntil(job: SocialJob): number | undefined {
  const { facebook, youtube } = job.payload;
  const planned =
    youtube?.publishAt ??
    (facebook && "scheduledPublishAt" in facebook ? facebook.scheduledPublishAt : undefined);
  return planned !== undefined && planned > (job.dispatchedAt ?? job.scheduledAt)
    ? planned
    : undefined;
}

/** When the post became visible: a time handed to the platform wins over the dispatch time. */
export const publishedAt = (job: SocialJob): number =>
  heldUntil(job) ?? job.dispatchedAt ?? job.scheduledAt;

/** `publishedAt` of a stored job as SQL, so a query can filter and limit by it. */
export const PUBLISHED_AT_SQL = `max(
  coalesce(json_extract(value,'$.dispatchedAt'),json_extract(value,'$.scheduledAt')),
  coalesce(json_extract(value,'$.payload.youtube.publishAt'),json_extract(value,'$.payload.facebook.scheduledPublishAt'),0))`;
