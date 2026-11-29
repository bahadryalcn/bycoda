import { z } from "zod";

/** `sessions.deletedIds`: which of these ids the Host knows as deleted (ids are never reused). */
export const SESSIONS_DELETED_IDS_METHOD = "sessions.deletedIds";
export const SessionsDeletedIdsParamsSchema = z.strictObject({
  sessionIds: z.array(z.string().min(1).max(4096)).max(500),
});

/** `sessions.feed`: one revisioned list of every project's conversations (a quiet poll is tiny). */
export const SESSIONS_FEED_METHOD = "sessions.feed";
export const SessionsFeedParamsSchema = z.strictObject({
  /** The `revision` of the previous reply; equal means nothing changed. */
  known: z.string().max(256).optional(),
});

/** `projects.rebase`: a project folder moved; re-file its sessions under the new folder. */
export const PROJECTS_REBASE_METHOD = "projects.rebase";
export const ProjectsRebaseParamsSchema = z.strictObject({
  fromCwd: z.string().min(1).max(4096),
  toCwd: z.string().min(1).max(4096),
});

export const SESSIONS_FEED_CAPABILITY = "sessions.feed.v1";
