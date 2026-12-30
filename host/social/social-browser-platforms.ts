import { randomUUID } from "node:crypto";
import { copyFile, link, mkdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  SocialAccount,
  SocialJob,
  SocialPlatform,
} from "../../src/features/social/model/social";
import { SocialPlatformError, type SocialAdapter } from "../../src/integrations/social/adapter";
import type { CaptureSource } from "../../src/integrations/social/audience-types";
import {
  browserContentIssue,
  browserJobOperation,
  browserOperations,
} from "../../src/integrations/social/browserCapabilities";
import { xMediaFormat } from "../../src/integrations/social/xMedia";
import {
  assertRedditBrowserAccess,
  challengeError,
  detectChallenge,
  needsHumanError,
  RedditBrowserNetworkBlock,
} from "./browser/challenge";
import { deleteFacebookPagePost, facebookPageDeleteTarget } from "./browser/facebook-post-delete";
import { deleteRedditBrowserPost } from "./browser/reddit-post-delete";
import { BrowserSendLimiter } from "./browser/limiter";
import { UnexpectedScreen } from "./browser-layers/types";
import { runLayered, visibilityOf, type BrowserWiring } from "./browser-layers/wiring";
import type {
  BrowserLauncher,
  BrowserPage,
  BrowserSession,
  PlainBrowserLauncher,
} from "./social-browser";
import type { BrowserRecipe, BrowserRecipeContext } from "./social-browser-recipe";
import { readLinkedInBrowserProfileAnalytics } from "./social-browser-linkedin-analytics";
import { readStart } from "./social-media";
import type { SocialPrincipal, SocialService } from "./social";
import type { YouTubeBrowserRecipeContext } from "./browser/youtube-recipe-guards";

export type YouTubeBrowserOperationOptions = {
  uploads?: readonly string[];
  media?: (id: string) => Promise<Uint8Array>;
  beforeSubmit?: () => Promise<void>;
  outbound?: boolean;
};

function youtubeBrowserImageFormat(bytes: Uint8Array) {
  if (bytes.length > 16 * 1024 * 1024) throw new SocialPlatformError("rejected");
  const magic = (offset: number, text: string) =>
    [...text].every((character, index) => bytes[offset + index] === character.charCodeAt(0));
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
  if ([137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte)) return "png";
  if (magic(0, "GIF87a") || magic(0, "GIF89a")) return "gif";
  if (magic(0, "RIFF") && magic(8, "WEBP")) return "webp";
  if (magic(0, "BM") && bytes.length >= 14) return "bmp";
  throw new SocialPlatformError("rejected");
}

type Login = {
  status: "waiting" | "checking" | "connected" | "failed";
  expiresAt: number;
  error?: string;
  cancelled?: boolean;
  close?: () => Promise<void>;
};
type Exclusive = <T>(id: string, action: () => Promise<T>) => Promise<T>;

/** Campaign, program, plan, occurrence and rule jobs are bulk work; only a plain job may use the desktop layer. */
const singleJob = (job: SocialJob) =>
  !(job.campaignId || job.programId || job.publishingPlanId || job.occurrenceId || job.ruleId);
const isNeedsHuman = (error: unknown) =>
  error instanceof SocialPlatformError && error.code === "needs_human";
/** Identity probes swallow failures, but a verification step must reach the owner. */
function identityFailure(error: unknown): undefined {
  if (isNeedsHuman(error)) throw error;
  return undefined;
}

/** Executes web recipes in the same isolated, serialized profile used for owner login. */
export class PlatformBrowserSessions {
  private stopped = false;
  private logins = new Map<string, Login>();
  private recipes: Map<SocialPlatform, BrowserRecipe>;
  constructor(
    private directory: string,
    recipes: readonly BrowserRecipe[],
    private launcher: BrowserLauncher | undefined,
    private plain: PlainBrowserLauncher | undefined,
    private profile: (id: string) => string,
    private exclusive: Exclusive,
    private now: () => number,
    private wait: (ms: number) => Promise<unknown>,
    private background: boolean,
    private limiter: BrowserSendLimiter = new BrowserSendLimiter({ now }),
    private wiring: BrowserWiring = {},
  ) {
    this.recipes = new Map(recipes.map((recipe) => [recipe.platform, recipe]));
  }
  /** Opens the account's browser with its visibility setting and tracks its page for the layers. */
  private async open(
    account: SocialAccount,
    background = this.background,
  ): Promise<BrowserSession> {
    const visibility = await visibilityOf(this.wiring, account.id);
    const fallback = () => this.launcher!(this.profile(account.id), background, visibility);
    const session = await (this.wiring.openSession?.(account.id, fallback) ?? fallback());
    const release = this.wiring.tracker?.track(account.id, session);
    return {
      ...session,
      close: async () => {
        release?.();
        await session.close();
      },
    };
  }
  private recipe(account: SocialAccount): BrowserRecipe {
    const recipe = this.recipes.get(account.platform);
    // A recipe without operations must not open login or any session.
    if (!recipe || recipe.operations.length === 0) throw new SocialPlatformError("unsupported");
    return recipe;
  }
  private sessionUrl(recipe: BrowserRecipe, account: SocialAccount): string {
    return recipe.sessionUrl ?? recipe.connectionUrl?.(account) ?? recipe.loginUrl;
  }
  waiting(id: string): boolean {
    return ["waiting", "checking"].includes(this.logins.get(id)?.status ?? "");
  }
  status(id: string) {
    const flow = this.logins.get(id);
    return flow ? { status: flow.status, error: flow.error } : { status: "idle" as const };
  }
  async check(service: SocialService, principal: SocialPrincipal, account: SocialAccount) {
    const flow = this.logins.get(account.id);
    if (flow?.status === "waiting" || flow?.status === "checking") return this.status(account.id);
    if (!account.connected || !account.platformId)
      return flow?.status === "failed" ? this.status(account.id) : { status: "idle" as const };
    try {
      if (!this.launcher || account.executorId !== service.store.environmentId)
        throw new Error("Check this account on its executor host.");
      return await this.exclusive(account.id, async () => {
        const current = await service.accountForOAuth(principal, account.id);
        if (
          current.platformId !== account.platformId ||
          current.executorId !== account.executorId ||
          !current.connected
        )
          throw new Error("The account changed. Try again.");
        const recipe = this.recipe(current);
        const session = await this.open(current, true);
        try {
          await session.page.goto(this.sessionUrl(recipe, current));
          if (current.platform === "reddit") await assertRedditBrowserAccess(session.page);
          const challenge = await challengeError(session.page, this.directory);
          if (challenge) throw challenge;
          if (await detectChallenge(session.page)) throw new SocialPlatformError("expired");
          const identity = await runLayered(this.wiring, current.id, {
            name: "identity",
            recipe: () => recipe.identity(session.page, current),
          });
          if (
            !identity ||
            identity.platformId !== current.platformId ||
            (identity.accountType && identity.accountType !== current.accountType)
          )
            throw new Error("The saved browser identity could not be verified.");
          return { status: "connected" as const };
        } finally {
          await session.close();
          await session.profileReleased?.();
        }
      });
    } catch (error) {
      return {
        status: "failed" as const,
        error: error instanceof Error ? error.message : "Browser identity verification failed.",
      };
    }
  }
  async begin(
    service: SocialService,
    principal: SocialPrincipal,
    account: SocialAccount,
    target?: string,
  ) {
    if (this.stopped) throw new Error("The browser executor is stopping.");
    const recipe = this.recipe(account);
    const connectionUrl = recipe.connectionUrl?.(account, target) ?? recipe.loginUrl;
    if (!this.launcher || !this.plain)
      throw new Error("Install Chrome or Edge on the account's executor host.");
    if (account.executorId !== service.store.environmentId)
      throw new Error("Sign in on the account's executor host.");
    if (this.waiting(account.id)) return this.logins.get(account.id)!;
    const flow: Login = { status: "waiting", expiresAt: this.now() + 10 * 60_000 };
    this.logins.set(account.id, flow);
    void this.exclusive(account.id, async () => {
      if (flow.cancelled) return;
      const window = await this.plain!(this.profile(account.id), connectionUrl);
      flow.close = () => window.close();
      let closed = false;
      void window.closed.then(() => {
        closed = true;
      });
      try {
        while (!closed) {
          if (flow.cancelled || this.now() >= flow.expiresAt)
            throw new Error("Browser login expired or was cancelled.");
          await this.wait(500);
        }
      } finally {
        delete flow.close;
        if (!closed) await window.close().catch(() => undefined);
      }
      if (flow.cancelled) return;
      flow.status = "checking";
      const session = await this.open(account, true);
      try {
        await session.page.goto(recipe.sessionUrl ?? connectionUrl);
        if (account.platform === "reddit") await assertRedditBrowserAccess(session.page);
        let identity: Awaited<ReturnType<BrowserRecipe["identity"]>>;
        for (let attempt = 0; attempt < 60 && !identity; attempt++) {
          if (flow.cancelled) return;
          identity = await runLayered(this.wiring, account.id, {
            name: "identity",
            recipe: () => recipe.identity(session.page, account),
          }).catch(identityFailure);
          if (!identity) await this.wait(500);
        }
        const challenge = await challengeError(session.page, this.directory);
        if (challenge) throw challenge;
        if (await detectChallenge(session.page)) throw new SocialPlatformError("expired");
        if (
          !identity ||
          !identity.platformId ||
          !identity.name ||
          identity.platformId.length > 300 ||
          (identity.accountType && identity.accountType !== account.accountType)
        )
          throw new Error("The signed-in identity or selected account type could not be verified.");
        const current = await service.accountForOAuth(principal, account.id);
        if (
          flow.cancelled ||
          current.executorId !== account.executorId ||
          (current.platformId && current.platformId !== identity.platformId)
        )
          throw new Error("The account changed. Use its previously connected identity.");
        await service.connectAccount(
          account.id,
          {
            platformId: identity.platformId,
            name: identity.name,
            scopes: browserOperations(account)
              .filter((operation) => recipe.operations.includes(operation))
              .map((operation) => `browser:${operation}`),
            accessApproved: true,
            connection: "browser",
          },
          { accessToken: "browser-session" },
        );
        flow.status = "connected";
      } finally {
        await session.close().catch(() => undefined);
      }
    }).catch((error: unknown) => {
      flow.status = "failed";
      flow.error =
        error instanceof RedditBrowserNetworkBlock
          ? error.message
          : error instanceof SocialPlatformError && error.code === "needs_human"
            ? "The platform asked for a verification step. Complete it in the dedicated window, then try again."
            : "Browser identity verification failed. Complete login and any challenge in the dedicated window, then try again.";
    });
    return { status: flow.status, expiresAt: flow.expiresAt };
  }
  async forget(id: string) {
    const flow = this.logins.get(id);
    this.logins.delete(id);
    if (flow) {
      flow.cancelled = true;
      await flow.close?.().catch(() => undefined);
    }
    this.limiter.forget(id);
  }
  async stop(): Promise<void> {
    this.stopped = true;
    for (const id of this.logins.keys()) await this.forget(id);
  }
  private storedVideo(id: string): string {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new SocialPlatformError("denied");
    return join(this.directory, "media", id);
  }
  private context(
    page: BrowserPage,
    account: SocialAccount,
    files: BrowserRecipeContext["files"],
    beforeSubmit?: () => Promise<void>,
    markSubmitted?: () => void,
  ): BrowserRecipeContext {
    const recipe = this.recipe(account);
    return {
      page,
      account,
      files,
      now: this.now,
      beforeSubmit,
      markSubmitted,
      waitFor: async <T>(expression: string, timeoutMs = 30_000) => {
        const deadline = this.now() + Math.min(120_000, Math.max(0, timeoutMs));
        for (let attempts = 0; attempts < 480; attempts++) {
          const value = await page.evaluate<T>(expression);
          if (value) return value;
          if (this.now() >= deadline) return undefined;
          await this.wait(250);
        }
        return undefined;
      },
      verifyIdentity: async () => {
        await beforeSubmit?.();
        let identity: Awaited<ReturnType<BrowserRecipe["identity"]>>;
        for (let attempt = 0; attempt < 60; attempt++) {
          identity = await runLayered(this.wiring, account.id, {
            name: "identity",
            recipe: () => recipe.identity(page, account),
          });
          if (identity) break;
          await this.wait(500);
        }
        if (!identity)
          throw (await challengeError(page, this.directory)) ?? new SocialPlatformError("expired");
        if (
          identity.platformId !== account.platformId ||
          (identity.accountType && identity.accountType !== account.accountType)
        )
          throw new SocialPlatformError("denied");
        await beforeSubmit?.();
      },
    };
  }
  /** YouTube mutations use deterministic recipes inside the account's locked browser session. */
  async youtubeOperation<T>(
    account: SocialAccount,
    run: (context: YouTubeBrowserRecipeContext) => Promise<T>,
    options: YouTubeBrowserOperationOptions = {},
  ): Promise<T> {
    const uploads = options.uploads ?? [];
    if (
      account.platform !== "youtube" ||
      account.connection !== "browser" ||
      !account.connected ||
      !/^web:youtube:UC[\w-]{22}$/.test(account.platformId)
    )
      throw new SocialPlatformError("unsupported");
    if (!this.launcher || this.stopped || (options.outbound && !options.beforeSubmit))
      throw new SocialPlatformError("denied");
    if (
      uploads.length > 10 ||
      new Set(uploads).size !== uploads.length ||
      uploads.some((id) => !/^[a-f0-9-]{36}$/i.test(id)) ||
      (uploads.length && !options.media)
    )
      throw new SocialPlatformError("rejected");
    return this.exclusive(account.id, async () => {
      if (options.outbound) await this.limiter.reserve(account.id);
      const staging = join(this.directory, "browser-uploads", randomUUID());
      try {
        const files: BrowserRecipeContext["files"] = [];
        for (const [index, upload] of uploads.entries()) {
          const bytes = await options.media!(upload);
          const format = youtubeBrowserImageFormat(bytes);
          await mkdir(staging, { recursive: true, mode: 0o700 });
          const path = join(staging, `${index}.${format}`);
          await writeFile(path, bytes, { mode: 0o600, flag: "wx" });
          files.push({ path, kind: "image" });
        }
        const session = await this.open(account);
        try {
          let submitted = false;
          const base = this.context(session.page, account, files, undefined, () => {
            submitted = true;
          });
          const context: YouTubeBrowserRecipeContext = {
            ...base,
            verifyIdentity: async () => {
              const hit = await detectChallenge(session.page);
              if (hit)
                throw (await challengeError(session.page, this.directory)) ?? needsHumanError(hit);
              await base.verifyIdentity();
            },
            beforeYouTubeSubmission: async () => {
              if (options.outbound) await this.limiter.record(account.id);
              await options.beforeSubmit?.();
            },
          };
          try {
            return await run(context);
          } catch (error) {
            if (submitted) throw new SocialPlatformError("unknown");
            if (isNeedsHuman(error))
              throw (await challengeError(session.page, this.directory)) ?? error;
            throw error;
          }
        } finally {
          await session.close().catch(() => undefined);
        }
      } finally {
        await rm(staging, { recursive: true, force: true }).catch(() => undefined);
      }
    });
  }

  // TikTok account operations. Secret capture uses an isolated, untracked session.
  async runTikTok<T>(
    account: SocialAccount,
    operation: (context: BrowserRecipeContext) => Promise<T>,
    options: {
      check: () => Promise<void>;
      beforeSubmit?: () => Promise<void>;
      secret?: boolean;
      avatar?: Uint8Array;
    },
  ): Promise<T> {
    return await this.exclusive(account.id, async () => {
      if (
        this.stopped ||
        this.waiting(account.id) ||
        !this.launcher ||
        account.platform !== "tiktok" ||
        account.connection !== "browser"
      )
        throw new SocialPlatformError("unsupported");
      await options.check();
      const recipe = this.recipe(account);
      const staging = join(this.directory, "browser-uploads", randomUUID());
      const files: BrowserRecipeContext["files"] = [];
      let session: BrowserSession | undefined;
      let submitted = false;
      try {
        if (options.avatar) {
          const format = xMediaFormat(options.avatar);
          if (format === "mp4") throw new SocialPlatformError("rejected");
          await mkdir(staging, { recursive: true, mode: 0o700 });
          const path = join(staging, `avatar.${format}`);
          await writeFile(path, options.avatar, { mode: 0o600, flag: "wx" });
          files.push({ path, kind: "image" });
        }
        session = options.secret
          ? await this.launcher(this.profile(account.id), true, "hidden")
          : await this.open(account);
        const page = session.page;
        await page.goto(this.sessionUrl(recipe, account));
        const verifyIdentity = async () => {
          await options.check();
          for (let attempt = 0; attempt < 30; attempt++) {
            const hit = await detectChallenge(page);
            if (hit) throw needsHumanError(hit);
            const identity = await recipe.identity(page, account);
            if (identity) {
              if (
                identity.platformId !== account.platformId ||
                (identity.accountType && identity.accountType !== account.accountType)
              )
                throw new SocialPlatformError("denied");
              return;
            }
            await this.wait(250);
          }
          throw new SocialPlatformError("expired");
        };
        const beforeSubmit =
          options.beforeSubmit &&
          (async () => {
            if (!submitted) await this.limiter.reserve(account.id);
            await options.beforeSubmit!();
            if (!submitted) await this.limiter.record(account.id);
          });
        const context = {
          ...this.context(page, account, files),
          verifyIdentity,
          beforeSubmit,
          markSubmitted: () => {
            submitted = true;
          },
        };
        await verifyIdentity();
        const result = await operation(context);
        await options.check();
        return result;
      } catch (error) {
        if (submitted) throw new SocialPlatformError("unknown");
        if (options.secret && !(error instanceof SocialPlatformError))
          throw new SocialPlatformError("unknown");
        throw error;
      } finally {
        await session?.close().catch(() => undefined);
        await session?.profileReleased?.().catch(() => undefined);
        if (options.avatar)
          await rm(staging, { recursive: true, force: true }).catch(() => undefined);
      }
    });
  }

  readLinkedInProfileAnalytics(account: SocialAccount, verifyAccount: () => Promise<void>) {
    return this.withLinkedInBrowser(account, verifyAccount, readLinkedInBrowserProfileAnalytics);
  }

  /** Serializes owner-reviewed LinkedIn work with the existing login, poll and send sessions. */
  withLinkedInBrowser<T>(
    account: SocialAccount,
    verifyAccount: () => Promise<void>,
    use: (context: BrowserRecipeContext, limiter: BrowserSendLimiter) => Promise<T>,
  ): Promise<T> {
    return this.exclusive(account.id, async () => {
      await verifyAccount();
      if (!this.launcher || this.stopped) throw new SocialPlatformError("unsupported");
      const session = await this.open(account);
      try {
        const context = this.context(session.page, account, [], verifyAccount);
        return await use(context, this.limiter);
      } finally {
        await session.close().catch(() => undefined);
      }
    });
  }

  adapter(): SocialAdapter {
    return {
      deletePost: (account, _token, postId, beforeSubmit) =>
        this.exclusive(account.id, async () => {
          const reddit = account.platform === "reddit";
          const target = reddit ? postId : facebookPageDeleteTarget(account, postId).url;
          if (!this.launcher || !beforeSubmit || this.stopped || this.waiting(account.id))
            throw new SocialPlatformError("denied");
          if (!reddit) await beforeSubmit();
          const session = await this.open(account);
          try {
            const context = this.context(session.page, account, []);
            const remove = reddit ? deleteRedditBrowserPost : deleteFacebookPagePost;
            await remove(context, target, async () => {
              if (this.stopped || this.waiting(account.id)) throw new SocialPlatformError("denied");
              await beforeSubmit();
              if (this.stopped || this.waiting(account.id)) throw new SocialPlatformError("denied");
            });
          } finally {
            await session.close().catch(() => undefined);
          }
        }),
      creatorInfo: (account) =>
        this.exclusive(account.id, async () => {
          const recipe = this.recipe(account);
          if (!this.launcher || !recipe.creatorInfo) throw new SocialPlatformError("unsupported");
          const session = await this.open(account);
          try {
            await session.page.goto(this.sessionUrl(recipe, account));
            const context = this.context(session.page, account, []);
            await context.verifyIdentity();
            const result = await runLayered(this.wiring, account.id, {
              name: "creator_info",
              recipe: () => recipe.creatorInfo!(context),
            });
            await context.verifyIdentity();
            return result;
          } finally {
            await session.close().catch(() => undefined);
          }
        }),
      send: (account, job, _token, media, _checkpoint, beforeSubmit) =>
        this.exclusive(account.id, async () => {
          const recipe = this.recipe(account);
          if (!this.launcher || !recipe.operations.includes(browserJobOperation(job)))
            throw new SocialPlatformError("unsupported");
          if (browserContentIssue(account, job)) throw new SocialPlatformError("unsupported");
          await this.limiter.reserve(account.id);
          await beforeSubmit?.();
          const staging = join(this.directory, "browser-uploads", randomUUID());
          try {
            const files: BrowserRecipeContext["files"] = [];
            for (const [index, attachment] of job.payload.media.entries()) {
              if (attachment.kind === "audio") throw new SocialPlatformError("unsupported");
              // A YouTube video can be many gigabytes, so the browser reads it from disk.
              const stored =
                account.platform === "youtube" && attachment.kind === "video"
                  ? this.storedVideo(attachment.uploadId!)
                  : undefined;
              const bytes = stored ? await readStart(stored) : await media(attachment.uploadId!);
              const webm =
                account.platform === "youtube" &&
                bytes.length >= 12 &&
                [0x1a, 0x45, 0xdf, 0xa3].every((byte, index) => bytes[index] === byte);
              const format =
                attachment.kind === "document" ? "pdf" : webm ? "webm" : xMediaFormat(bytes);
              if (
                attachment.kind !== "document" &&
                (attachment.kind === "video") !== (format === "mp4" || format === "webm")
              )
                throw new SocialPlatformError("rejected");
              await mkdir(staging, { recursive: true, mode: 0o700 });
              const path = join(staging, `${index}.${format}`);
              if (stored) await link(stored, path).catch(() => copyFile(stored, path));
              else await writeFile(path, bytes, { mode: 0o600, flag: "wx" });
              files.push({ path, kind: attachment.kind, size: (await stat(path)).size });
            }
            const session = await this.open(account);
            try {
              await session.page.goto(this.sessionUrl(recipe, account));
              let submitted = false;
              const context = this.context(session.page, account, files, beforeSubmit, () => {
                submitted = true;
              });
              await context.verifyIdentity();
              await this.limiter.record(account.id);
              let result: Awaited<ReturnType<BrowserRecipe["send"]>>;
              try {
                result = await runLayered(this.wiring, account.id, {
                  name: "send",
                  jobId: job.id,
                  outreach: !singleJob(job),
                  recipe: () =>
                    recipe.send(context, job).catch((error: unknown) => {
                      // After the final submit an unexpected screen is uncertain delivery, never a page to repair.
                      if (submitted && error instanceof UnexpectedScreen)
                        throw new SocialPlatformError("unknown");
                      throw error;
                    }),
                });
              } catch (error) {
                if (submitted) throw new SocialPlatformError("unknown");
                throw error;
              }
              if (!result.platformId || result.platformId.length > 1000)
                throw new SocialPlatformError("unknown");
              try {
                await this.context(session.page, account, files).verifyIdentity();
              } catch {
                throw new SocialPlatformError("unknown");
              }
              return result;
            } finally {
              await session.close().catch(() => undefined);
            }
          } finally {
            await rm(staging, { recursive: true, force: true }).catch(() => undefined);
          }
        }),
      poll: (account, _token, posts, cursor) =>
        this.exclusive(account.id, async () => {
          const recipe = this.recipe(account);
          if (!this.launcher || !recipe.operations.includes("poll"))
            throw new SocialPlatformError("unsupported");
          const session = await this.open(account);
          try {
            await session.page.goto(this.sessionUrl(recipe, account));
            const context = this.context(session.page, account, []);
            await context.verifyIdentity();
            const result = await runLayered(this.wiring, account.id, {
              name: "poll",
              recipe: () => recipe.poll(context, posts.slice(-100), cursor),
            });
            await context.verifyIdentity();
            if (
              !Array.isArray(result.events) ||
              result.events.length > 500 ||
              (result.cursor?.length ?? 0) > 64_000
            )
              throw new SocialPlatformError("unknown");
            return result;
          } finally {
            await session.close().catch(() => undefined);
          }
        }),
      collectAudience: (
        account: SocialAccount,
        _token: string,
        source: CaptureSource,
        cursor?: string,
      ) =>
        this.exclusive(account.id, async () => {
          const recipe = this.recipe(account);
          const collect = recipe.collectAudience;
          if (!this.launcher || !collect) throw new SocialPlatformError("unsupported");
          const session = await this.open(account);
          try {
            await session.page.goto(this.sessionUrl(recipe, account));
            const context = this.context(session.page, account, []);
            await context.verifyIdentity();
            const collected = await runLayered(this.wiring, account.id, {
              name: "audience",
              recipe: () => collect(context, source, cursor),
            });
            await context.verifyIdentity();
            return collected;
          } finally {
            await session.close().catch(() => undefined);
          }
        }),
    };
  }
}
