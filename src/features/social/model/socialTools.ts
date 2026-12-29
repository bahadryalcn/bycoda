import {
  YOUTUBE_READ_TOOLS,
  YOUTUBE_REQUEST_TOOLS,
  YOUTUBE_WRITE_TOOLS,
} from "./youtubeManagement";

/**
 * MCP identifiers use underscores; host RPC/CLI keeps the dot contract.
 * Every entry is an AI-callable operation. Owner-only actions never appear here; the Host
 * registry's `tool` flag and this list must agree (guarded by social-tools.test.ts).
 */
export const SOCIAL_TOOLS = [
  "policy.get",
  "accounts.list",
  "accounts.request",
  "capabilities.get",
  "campaigns.create",
  "campaigns.preview",
  "campaigns.schedule",
  "campaigns.status",
  "inbox.list",
  "thread.read",
  "replies.draft",
  "drafts.read",
  "drafts.update",
  "replies.send",
  "contacts.upsert",
  "contacts.search",
  "segments.create",
  "messages.draft",
  "messages.send",
  "comments.draft",
  "comments.send",
  "automations.create",
  "automations.pause",
  "jobs.status",
  "jobs.cancel",
  "programs.list",
  "programs.configure",
  "programs.status",
  "programs.generate",
  "programs.preview-schedule",
  // Audience (4B-host-1)
  "people.list",
  "people.get",
  "people.update",
  "people.merge",
  "people.matchSuggestions",
  "people.score",
  "lists.list",
  "lists.save",
  "lists.delete",
  "lists.addMembers",
  "lists.removeMembers",
  "audience.collect",
  "captureRules.list",
  "captureRules.save",
  "captureRules.setEnabled",
  "captureRules.delete",
  // Outreach and email (4B-host-2)
  "sequences.list",
  "sequences.save",
  "sequences.start",
  "sequences.resume",
  "sequences.pause",
  "sequences.stats",
  "enrollments.list",
  "email.send",
  "suppressions.add",
  // Inbox (4C)
  "inbox.unified",
  "inbox.setStatus",
  "inbox.timeline",
  "inbox.replyOptions",
  // Autonomy and AI (4D)
  "autonomy.get",
  "ai.actions.list",
  "ai.actions.undo",
  "ai.stop",
  "ai.summary",
  "ai.report",
  // Browser layers (4H)
  "browser.needsHuman.list",
  "browser.recipeSuggestions.list",
  // Instagram
  "instagram.insights",
  "instagram.mentions",
  // X.
  "x.handoff",
  "x.insights",
  "x.spaces",
  "x.lists",
  // YouTube management.
  ...YOUTUBE_READ_TOOLS,
  ...YOUTUBE_WRITE_TOOLS,
  ...YOUTUBE_REQUEST_TOOLS,
  // TikTok account operations.
  "tiktok.profile.read",
  "tiktok.analytics.read",
  "tiktok.earnings.read",
  "tiktok.audience.list",
  "tiktok.mentions.list",
  "tiktok.changes.request",
  // Snapchat
  "snapchat.profile.read",
  "snapchat.friends.list",
  "snapchat.content.list",
  "snapchat.analytics.get",
  "snapchat.earnings.get",
  "snapchat.monetization.get",
  "snapchat.signup.request",
  "snapchat.chat.draft",
  "snapchat.profile.create.request",
  "snapchat.profile.update.request",
  "snapchat.content.delete.request",
  "pinterest.boards.list",
  // LinkedIn
  "linkedin.analytics",
  "linkedin.accounts.setupStatus",
  "linkedin.management.prepare",
  "linkedin.live.status",
  "linkedin.creator.handoff",
  // Facebook Page tools
  "facebook.page.read",
  "facebook.mentions.list",
  "facebook.insights.read",
  "facebook.earnings.read",
  "facebook.posts.list",
  "facebook.privateReplyDraft",
  "facebook.live.list",
  "facebook.live.comments",
  "facebook.live.replyDraft",
  "facebook.management.request",
  "instagram.comments.request",
  "instagram.management.request",
  "instagram.earnings.read",
  "facebook.management.execute",
  // Publishing kit
  "slots.list",
  "slots.next",
  "sets.list",
  "signatures.list",
  "library.list",
  "feeds.list",
  "metrics.history",
  "metrics.bestTimes",
  "calendar.window",
  "clips.list",
  "clips.get",
  // Owner operations proposed from a conversation
  "accounts.directory",
  "owner.operations",
  "owner.read",
  "owner.run",
] as const;
export type SocialTool = (typeof SOCIAL_TOOLS)[number];
export function socialToolName(tool: SocialTool): string {
  return `social_${tool.replace(/[.-]/g, "_")}`;
}

/**
 * Thrown by the AI command path when no agent/model is set in the Social policy. The UI matches
 * this exact text to show the first-use model choice instead of a generic failure.
 */
export const AI_MODEL_REQUIRED_MESSAGE = "Choose an AI agent and model first.";
