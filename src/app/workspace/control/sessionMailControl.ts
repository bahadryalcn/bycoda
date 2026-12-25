import { z } from "zod";
import {
  mailMentionOptions,
  readMailMention,
} from "../../../features/messaging/public/mailMentions";
import { messagingPurgeGeneration } from "../../../features/messaging/model/messagingCache";
import { getGroupLockView } from "../../../features/group-lock/public/projectLock";

const ref = z.string().min(1).max(2048);

/** The native relay admits bounded arrays. Tool requests each return one object. */
export async function readSessionMail(action: string, input: unknown) {
  const signal = AbortSignal.timeout(13_000);
  const generation = messagingPurgeGeneration();
  let result: unknown[];
  if (action === "mailMentions.read") {
    const { refs } = z.strictObject({ refs: z.array(ref).min(1).max(3) }).parse(input);
    result = await Promise.all(
      refs.map((value) => readMailMention(value, signal).catch(() => null)),
    );
  } else if (action === "sessionMail.search") {
    const { query } = z.strictObject({ query: z.string().max(512).optional() }).parse(input);
    result = [{ items: await mailMentionOptions(query ?? "", signal) }];
  } else if (action === "sessionMail.read") {
    const request = z.strictObject({ ref }).parse(input);
    result = [await readMailMention(request.ref, signal)];
  } else throw new Error("Unsupported mail request.");
  const view = getGroupLockView();
  if (
    signal.aborted ||
    generation !== messagingPurgeGeneration() ||
    !view.storageAvailable ||
    view.lock.lockedGroupIds.size
  )
    throw new Error("Mail unavailable.");
  return result;
}
