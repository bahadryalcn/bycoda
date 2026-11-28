import { z } from "zod";
import type { HostAssistant } from "../service";

const schemas = {
  "sessions.follow": z.strictObject({ sessionId: z.string().min(1).max(200) }),
  "sessions.unfollow": z.strictObject({ sessionId: z.string().min(1).max(200) }),
};
export type RoomSessionFollowAction = keyof typeof schemas;
export const isRoomSessionFollowAction = (action: string): action is RoomSessionFollowAction =>
  Object.hasOwn(schemas, action);

const sessionId = { type: "string", minLength: 1, maxLength: 200 };
const object = {
  type: "object",
  properties: { sessionId },
  required: ["sessionId"],
  additionalProperties: false,
};
export const ROOM_SESSION_FOLLOW_TOOLS = {
  "sessions.follow": object,
  "sessions.unfollow": object,
} as const;
export function describeRoomSessionFollowTool(action: string) {
  if (action === "sessions.follow")
    return "Room only: follow one existing session of the target project so the owner is told when its turn finishes, fails or needs them, even with the desktop closed. Sessions and jobs you start are followed automatically; use this for work the owner started themselves. Observation only: it never sends, stops or changes the session.";
  if (action === "sessions.unfollow")
    return "Room only: stop following one session of the target project. Use it when the owner no longer wants completion notices for that session.";
  return undefined;
}

/** Low-risk observation-only writes: no native approval, scoped to the Room thread's project. */
export async function callRoomSessionFollow(
  assistant: {
    follow: HostAssistant["followSession"];
    unfollow: HostAssistant["unfollowSession"];
  },
  call: { action: string; input: Record<string, unknown>; threadId: string; projectId?: string },
  authorized: () => Promise<boolean>,
) {
  if (!isRoomSessionFollowAction(call.action)) throw new Error("Unsupported follow tool.");
  if (!call.projectId) throw new Error("Choose a visible project to follow its sessions.");
  const check = async () => {
    if (!(await authorized())) throw new Error("Room authority revoked.");
  };
  const { sessionId } = schemas[call.action].parse(call.input);
  await check();
  if (call.action === "sessions.unfollow")
    return { removed: await assistant.unfollow(call.projectId, sessionId), sessionId };
  await assistant.follow(call.projectId, sessionId, {
    requestedBy: "owner",
    threadId: call.threadId,
  });
  await check();
  return { following: true, sessionId };
}
