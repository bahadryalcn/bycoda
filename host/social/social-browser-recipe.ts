import type {
  SocialAccount,
  SocialJob,
  SocialOperation,
  SocialPlatform,
} from "../../src/features/social/model/social";
import type { SocialInbound, SocialSendResult } from "../../src/integrations/social/adapter";
import type { CaptureSource, CollectedPerson } from "../../src/integrations/social/audience-types";
import type { BrowserPage } from "./social-browser";

/** A web identity is obtained from the authenticated site's own UI, never the account label. */
export type BrowserIdentity = {
  platformId: string;
  name: string;
  accountType?: SocialAccount["accountType"];
};
export type BrowserRecipeContext = {
  page: BrowserPage;
  account: SocialAccount;
  files: { path: string; kind: "image" | "video" | "document"; size?: number }[];
  now(): number;
  waitFor<T>(expression: string, timeoutMs?: number): Promise<T | undefined>;
  /** A recipe can scope control discovery to one unique host and its open shadow roots. */
  controlRoot?: string;
  /** Rechecks the connected web identity; call immediately before every submission and after acknowledgement. */
  verifyIdentity(): Promise<void>;
  /** TikTok account actions recheck Host authority after resolving the exact submission target. */
  beforeSubmit?(): Promise<void>;
  /** Call immediately before the final external Post/Send click. Errors after this point are uncertain delivery. */
  markSubmitted?(): void;
};
export type BrowserPollResult = {
  events: SocialInbound[];
  cursor?: string;
  coverage?: import("../../src/features/social/model/social").SocialMonitorChannel[];
};
/** Platform modules perform ordinary browser UI actions. Login/verification is owner-assisted. */
export interface BrowserRecipe {
  platform: Exclude<SocialPlatform, "x">;
  loginUrl: string;
  /** Authenticated entry page if the sign-in route cannot verify a saved session. */
  sessionUrl?: string;
  /** Optional explicit organization/channel setup target, validated by the platform recipe. */
  connectionUrl?(account: SocialAccount, target?: string): string;
  operations: readonly SocialOperation[];
  identity(page: BrowserPage, account?: SocialAccount): Promise<BrowserIdentity | undefined>;
  creatorInfo?(
    context: BrowserRecipeContext,
  ): Promise<import("../../src/features/social/model/social").TikTokCreatorInfo>;
  send(context: BrowserRecipeContext, job: SocialJob): Promise<SocialSendResult>;
  poll(context: BrowserRecipeContext, posts: string[], cursor?: string): Promise<BrowserPollResult>;
  /** Optional audience reader. Sources a recipe cannot read reject with `unsupported`. */
  collectAudience?(
    context: BrowserRecipeContext,
    source: CaptureSource,
    cursor?: string,
  ): Promise<{ people: CollectedPerson[]; next?: string }>;
}
