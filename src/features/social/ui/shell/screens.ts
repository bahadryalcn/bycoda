import type { HostProject } from "../../../connections/public/protocol";
import type { SocialClient } from "../../model/socialClient";

/** The Social sections, in navigation order. */
export const SOCIAL_SCREEN_IDS = [
  "command",
  "content",
  "inbox",
  "analytics",
  "audience",
  "studio",
  "live",
  "accounts",
] as const;
export type SocialScreenId = (typeof SOCIAL_SCREEN_IDS)[number];

/** Optional structured navigation targets accepted by Social screens. */
export type SocialCommandTarget = { prompt?: string };
export type SocialContentTarget = {
  campaignId?: string;
  /** When the post is scheduled: the calendar opens on that week, so an old post is loaded too. */
  at?: number;
  view?: "week" | "month" | "list" | "published";
  openNew?: boolean;
};
export type SocialInboxTarget = {
  threadId?: string;
  view?: "inbox" | "automations";
  kind?: "all" | "comment" | "message" | "mention";
};
export type SocialAnalyticsTarget = {
  accountId?: string;
  range?: "7d" | "30d" | "90d";
};
export type SocialPublishingSection = "sets" | "signatures" | "feeds" | "library";
export type SocialAccountsTarget = {
  accountId?: string;
  /** Opens this part of the account named by `accountId`. */
  accountSection?: "posting-times";
  /** Scrolls to a list under the accounts: account sets, signatures, feeds or the media library. */
  publishingSection?: SocialPublishingSection;
  youtubeSection?: "videos";
  filter?: "all" | "attention" | "connected" | "paused";
};

/** Host-level facts the shell reads once and shares with every screen. Screens never write them. */
export type SocialShellState = {
  /** The Host reports its scheduler as running. */
  hostOnline: boolean;
  /** The last read of this Host failed; the facts above are the last known values. */
  unreachable: boolean;
  /** Global AI stop is on for this Host. */
  aiStopped: boolean;
};

/** The props every redesigned screen receives. Phase 4 screens depend on this shape only. */
export type SocialScreenProps = {
  client: SocialClient;
  machineId: string;
  projectId?: string;
  /** This Host's projects, for pickers that name a project; empty until they are read. */
  projects?: HostProject[];
  shellState: SocialShellState;
  /** False while the screen is retained but hidden. Pause polling and timers when false. */
  active: boolean;
  /** The target passed to the last `onNavigate` for this screen, for example a person id. */
  target?: unknown;
  onNavigate(screen: SocialScreenId, target?: unknown): void;
};
