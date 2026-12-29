import type { HostProject } from "../../../connections/public/protocol";
import type { SocialClient } from "../../model/socialClient";
import type { ContentDraft } from "../content/contentDraft";

/** The Social sections, in navigation order. */
export const SOCIAL_SCREEN_IDS = [
  "overview",
  "posts",
  "inbox",
  "people",
  "rules",
  "accounts",
] as const;
export type SocialScreenId = (typeof SOCIAL_SCREEN_IDS)[number];

/**
 * Structured navigation targets, one per section. Each `onNavigate` call passes a new object and
 * the section consumes it once, by identity.
 */
export type SocialOverviewTarget = {
  view?: "activity";
  jobId?: string;
  /** The project of `jobId`, from a screen that is not narrowed to the selected project. */
  projectId?: string;
};
/** The inner tabs of Posts. */
export const SOCIAL_POSTS_VIEWS = ["calendar", "results", "library", "live"] as const;
export type SocialPostsView = (typeof SOCIAL_POSTS_VIEWS)[number];
export type SocialPostsTarget = {
  view?: SocialPostsView;
  calendar?: "week" | "month" | "list";
  campaignId?: string;
  /** Open the full campaign approval even if its held job is outside the current page. */
  review?: true;
  /** When the post is scheduled: the calendar opens on that week, so an old post is loaded too. */
  at?: number;
  openNew?: boolean;
  /** With `openNew`: the new post starts with When set to Repeat. */
  repeat?: true;
  /**
   * Opens the editor with this saved post, for example a repeating post from Rules. A post that is
   * still being written stays: Calendar keeps it and asks to finish or discard it first.
   */
  draft?: ContentDraft;
  accountId?: string;
  range?: "7d" | "30d" | "90d";
  librarySection?: "media" | "clips" | "signatures" | "sets";
};
export type SocialPeopleTarget = { personId?: string; listId?: string };
export type SocialRuleKind = "reply" | "collect" | "series" | "repeat" | "feed" | "follow-up";
export type SocialRulesTarget = {
  view?: "rules" | "ai";
  kind?: SocialRuleKind;
  accountId?: string;
  ruleId?: string;
  openNew?: boolean;
};
export type SocialAccountsTarget = {
  accountId?: string;
  /** Opens the Connect account dialog. */
  connect?: boolean;
  /** Opens this part of the account named by `accountId`. */
  accountSection?: "posting-times" | "connection" | "tools";
  youtubeSection?: "videos";
};

/** Host-level facts the shell reads once and shares with every screen. Screens never write them. */
export type SocialShellState = {
  /** The Host reports its scheduler as running. */
  hostOnline: boolean;
  /** The last read of this Host failed; the facts above are the last known values. */
  unreachable: boolean;
  /** Global AI stop is on for this Host. */
  aiStopped: boolean;
  /** Posts, replies and messages may leave this Host. Absent until its first read. */
  sendingOn?: boolean;
};

/** What the owner still has to set up on a Host. */
export type SocialSetupFacts = {
  /** At least one account is connected. */
  hasAccount: boolean;
  aiModelChosen: boolean;
  /** Set while accounts exist but none of them is signed in. Never set for a healthy account. */
  signIn?: {
    /** The one account to sign in; absent when the owner has to choose between several. */
    account?: { id: string; name: string };
    /** It was connected before, so this is a reconnection. */
    again: boolean;
  };
};

/** The props every redesigned screen receives. Phase 4 screens depend on this shape only. */
export type SocialScreenProps = {
  client: SocialClient;
  machineId: string;
  projectId?: string;
  /** This Host's projects, for pickers that name a project; empty until they are read. */
  projects?: HostProject[];
  shellState: SocialShellState;
  /** Setup progress of this Host, for the setup card. Undefined until it is read. */
  setup?: SocialSetupFacts;
  /** False while the screen is retained but hidden. Pause polling and timers when false. */
  active: boolean;
  /** The target passed to the last `onNavigate` for this screen, for example a person id. */
  target?: unknown;
  onNavigate(screen: SocialScreenId, target?: unknown): void;
  /**
   * This computer's own Social, for a screen that works only here whichever computer is selected
   * (Live). `open` selects this computer and opens a section on it; it is absent while bycoda on
   * this computer is not connected, and `retry` looks for it again.
   */
  thisComputer?: { open?: SocialScreenProps["onNavigate"]; retry(): void };
  /**
   * Opens the AI chat, with `prompt` ready in its message field but not sent. Undefined where the
   * chat is unavailable; hide or disable the action then.
   */
  openChat?: (prompt?: string) => void;
  /**
   * Turns sending on for this Host: the one fix a "Sending is off" blocker offers. It asks nothing,
   * refreshes every Social read, and rejects when the Host refuses. Undefined while unreachable.
   */
  turnOnSending?: () => Promise<void>;
};
