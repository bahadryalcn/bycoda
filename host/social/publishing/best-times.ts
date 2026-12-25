import type { BestTime, MetricSample } from "../../../src/features/social/model/publishingKit";
import { dateTimeFormat } from "../../../src/shared/lib/intl";

const HOUR = 3_600_000;
export const MINIMUM_POSTS = 20;
const MINIMUM_PER_SLOT = 2;
const MAX_TIMES = 5;
/** Posts are compared at the same age: the first sample from one day on, but never a late one. */
const COMPARED_FROM = 24 * HOUR;
const COMPARED_UNTIL = 96 * HOUR;
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** Likes, comments and shares at the compared age; undefined when none of them was measured. */
export function comparableEngagement(
  publishedAt: number,
  samples: readonly MetricSample[],
): number | undefined {
  let sample: MetricSample | undefined;
  for (const item of samples) {
    const age = item.at - publishedAt;
    if (age >= COMPARED_FROM && age <= COMPARED_UNTIL && (!sample || item.at < sample.at))
      sample = item;
  }
  const parts = [sample?.likes, sample?.comments, sample?.shares].filter(
    (value) => value !== undefined,
  );
  return parts.length ? parts.reduce((sum, value) => sum + value, 0) : undefined;
}

/** ISO weekday (Monday = 1) and hour of an instant in the time zone. */
function localSlot(at: number, timeZone: string): { day: number; hour: number } {
  const parts = dateTimeFormat("en-GB", {
    timeZone,
    weekday: "short",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  return { day: WEEKDAYS.indexOf(part("weekday")) + 1, hour: Number(part("hour")) };
}

/**
 * Weekday and hour pairs whose posts did better than the account's average post. Below
 * `MINIMUM_POSTS` the answer is empty and `enough` is false, so nobody acts on a guess.
 */
export function bestTimes(
  posts: readonly { publishedAt: number; engagement: number }[],
  timeZone: string,
): { times: BestTime[]; posts: number; enough: boolean; minimumPosts: number } {
  const result = { posts: posts.length, minimumPosts: MINIMUM_POSTS };
  if (posts.length < MINIMUM_POSTS) return { ...result, times: [], enough: false };
  const mean = posts.reduce((sum, post) => sum + post.engagement, 0) / posts.length;
  const groups = new Map<string, { day: number; hour: number; posts: number; total: number }>();
  for (const post of posts) {
    const slot = localSlot(post.publishedAt, timeZone);
    const key = `${slot.day}:${slot.hour}`;
    const group = groups.get(key) ?? { ...slot, posts: 0, total: 0 };
    group.posts++;
    group.total += post.engagement;
    groups.set(key, group);
  }
  const times = [...groups.values()]
    .filter((group) => group.posts >= MINIMUM_PER_SLOT && group.total / group.posts > mean)
    .map(({ day, hour, posts: count, total }) => ({
      day,
      hour,
      posts: count,
      score: Math.round((total / count / mean) * 100) / 100,
    }))
    .sort((a, b) => b.score - a.score || b.posts - a.posts || a.day - b.day || a.hour - b.hour)
    .slice(0, MAX_TIMES);
  return { ...result, times, enough: true };
}
