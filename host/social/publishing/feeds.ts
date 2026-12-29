import { createHash, randomUUID } from "node:crypto";
import { applyRuleAccess, accessChanged } from "../rules/rule-access";
import type {
  FeedCheckResult,
  FeedItem,
  FeedPreviewResult,
  SocialFeed,
} from "../../../src/features/social/model/publishingKit";
import type {
  SocialAccount,
  SocialProjectProfile,
} from "../../../src/features/social/model/social";
import { elapsedSince, monotonicNow } from "../../../src/shared/lib/time/timestamps";
import { truncateGraphemes } from "../../../src/shared/lib/text/truncate";
import { array, exact, sanitizeSocialError, str } from "../core/social-helpers";
import type { SocialActionModule } from "../core/social-actions";
import { AI_STOPPED_MESSAGE } from "../ai/ai-host";
import type { SocialServiceApi } from "../core/social-service-api";
import type { SocialPrincipal } from "../social";
import type { AudienceRecordValue, SocialAudienceStore } from "../store/social-audience-store";
import { feedUrl, fetchFeed, type FeedValidators } from "./feed-fetch";
import { parseFeed } from "./feed-parser";
import { FEED_PLACEHOLDER, feedPostTexts } from "./feed-text";
import { allRecords, KIT_ACCOUNT_LIMIT, kitScope, optionalFlag } from "./kit-scope";
import { FEED_LIMIT, kitSignature } from "./post-sets";
import type { PublishingBackgroundContext } from "./publishing-background";

const MINUTE = 60_000;
const CHECK_INTERVAL = 30 * MINUTE;
const MAX_BACKOFF = 24 * 60 * MINUTE;
const DRAFTS_PER_CHECK = 5;
/** An item that failed in this many checks is passed over for good. */
const ITEM_ATTEMPTS = 3;
const SEEN_LIMIT = 500;
const PREVIEW_ITEMS = 20;
/** The background pass reads the feed list this often, not on every scheduler tick. */
const SCAN_INTERVAL = MINUTE;
/** A slow pass stops here; feeds that are still due continue on the next tick. */
const PASS_BUDGET = 2 * MINUTE;

type StoredFeed = AudienceRecordValue["feed"];
type FeedHost = Pick<PublishingBackgroundContext, "service" | "store" | "now" | "current">;

/** Check bookkeeping, kept apart from the feed the owner edits. */
type FeedState = {
  nextCheckAt: number;
  failures: number;
  /** Failed attempts per item key. */
  items?: Record<string, number>;
  /** Why the last item was passed over; shown until the feed creates drafts again. */
  skipped?: string;
} & FeedValidators;
const stateKey = (id: string) => `feed.state.${id}`;

async function readState(store: SocialAudienceStore, id: string): Promise<FeedState> {
  const value = await store.getSetting(stateKey(id));
  return value ? (JSON.parse(value) as FeedState) : { nextCheckAt: 0, failures: 0 };
}

/** Item ids can be long addresses, so only a short digest is remembered. */
const itemKey = (item: FeedItem) =>
  createHash("sha256").update(item.id).digest("base64url").slice(0, 16);

/** The item ids of the current document first, so an item still listed is never forgotten. */
function remember(items: FeedItem[], seen: string[]): string[] {
  return [...new Set([...items.map(itemKey), ...seen])].slice(0, SEEN_LIMIT);
}

function publicFeed({ seen: _seen, ...feed }: StoredFeed): SocialFeed {
  return feed;
}

function feedOwner(feed: Pick<SocialFeed, "id">): SocialPrincipal {
  return { kind: "owner", actorId: `feed:${feed.id}`, provider: "feed" };
}

/** A receipt keeps only the feed's id, because its address can hold a private key. */
async function feedById(store: SocialAudienceStore, kept: unknown): Promise<SocialFeed> {
  const feed = await store.getRecord("feed", (kept as { id: string }).id);
  if (!feed) throw new Error("Feed not found.");
  return publicFeed(feed);
}

/** An AI feed acts as an AI principal: the AI stop refuses it and its drafts are logged as AI work. */
function draftPrincipal(feed: SocialFeed): SocialPrincipal {
  return feed.mode === "ai"
    ? {
        kind: "external",
        actorId: `feed:${feed.id}`,
        provider: "feed",
        projectId: feed.projectId,
      }
    : feedOwner(feed);
}

/** Why a feed cannot create drafts for these accounts now, or the accounts themselves. */
async function feedAccounts(
  service: SocialServiceApi,
  principal: SocialPrincipal,
  projectId: string,
  accountIds: string[],
): Promise<{ accounts: SocialAccount[]; problem?: string }> {
  const known = new Map((await service.accounts(principal)).map((item) => [item.id, item]));
  const accounts: SocialAccount[] = [];
  for (const id of accountIds) {
    const account = known.get(id);
    if (!account?.connected)
      return {
        accounts,
        problem: `${account ? account.name : "An account of this feed"} is no longer connected.`,
      };
    if (!account.grants[projectId]?.includes("draft"))
      return { accounts, problem: `${account.name} does not allow drafts for this project.` };
    accounts.push(account);
  }
  return { accounts };
}

async function projectProblem(
  service: SocialServiceApi,
  feed: SocialFeed,
): Promise<string | undefined> {
  try {
    await service.project(feedOwner(feed), feed.projectId);
    return undefined;
  } catch (error) {
    if (error instanceof Error && /not registered/i.test(error.message))
      return "The project of this feed is no longer registered on this machine.";
    throw error;
  }
}

/** Undated feeds list the newest item first, so their order is reversed. */
function oldestFirst(items: FeedItem[]): FeedItem[] {
  const reversed = items.toReversed();
  return reversed.every((item) => item.at !== undefined)
    ? reversed.sort((a, b) => a.at! - b.at!)
    : reversed;
}

/**
 * Applies a change to the feed as it is now. Returns nothing when the owner edited or deleted the
 * feed after `read`, so a running check never overwrites a newer configuration.
 */
async function updateFeed(
  store: SocialAudienceStore,
  read: StoredFeed,
  change: (current: StoredFeed) => Promise<Partial<StoredFeed>> | Partial<StoredFeed>,
): Promise<StoredFeed | undefined> {
  return await store.transaction(async () => {
    const current = await store.getRecord("feed", read.id);
    if (!current || current.updatedAt !== read.updatedAt) return undefined;
    return await store.putRecord("feed", read.id, { ...current, ...(await change(current)) });
  });
}

/** Creates the draft and remembers its item in one transaction, so an item is drafted once. */
async function draftItem(
  host: FeedHost,
  feed: StoredFeed,
  item: FeedItem,
  variants: { accountId: string; text: string }[],
): Promise<boolean> {
  let created = false;
  const key = itemKey(item);
  const updated = await updateFeed(host.store, feed, async (current) => {
    if (current.seen.includes(key)) return {};
    await host.service.call(draftPrincipal(feed), "campaigns.create", {
      name: Array.from(item.title).slice(0, 100).join(""),
      projectIds: [feed.projectId],
      variants: variants.map((variant) => ({ ...variant, media: [], factIds: [] })),
    });
    created = true;
    return {
      seen: [key, ...current.seen].slice(0, SEEN_LIMIT),
      createdDrafts: current.createdDrafts + 1,
    };
  });
  return created && updated !== undefined;
}

async function pause(host: FeedHost, feed: StoredFeed, reason: string): Promise<void> {
  await updateFeed(host.store, feed, () => ({
    enabled: false,
    lastError: reason,
    lastCheckedAt: host.now(),
  }));
}

/**
 * Drafts the next new items, oldest first. A failed item never holds back the others: items that
 * failed before go last, and after the last attempt they are remembered like drafted ones.
 * `ended` means that the owner edited the feed or the Host stops, so nothing more is written.
 */
async function draftNewItems(
  host: FeedHost,
  feed: StoredFeed,
  accounts: SocialAccount[],
  fresh: FeedItem[],
  state: FeedState,
): Promise<{
  created: number;
  drained: boolean;
  ended?: true;
  lastError?: string;
  state: Pick<FeedState, "items" | "skipped">;
}> {
  const signature = feed.signatureId
    ? await host.store.getRecord("post-signature", feed.signatureId)
    : undefined;
  const profile = (await host.store.legacyRecords<SocialProjectProfile>("profile")).find(
    (item) => item.projectId === feed.projectId,
  );
  const attempts = new Map(fresh.map((item) => [item, state.items?.[itemKey(item)] ?? 0]));
  const next = [...fresh].sort((a, b) => attempts.get(a)! - attempts.get(b)!);
  let created = 0;
  let lastError: string | undefined;
  let skipped: string | undefined;
  const outcome = () => {
    const items = Object.fromEntries(
      [...attempts].filter(([, count]) => count).map(([item, count]) => [itemKey(item), count]),
    );
    const shown = skipped ?? (created ? undefined : state.skipped);
    return {
      created,
      drained: !attempts.size,
      lastError,
      state: {
        ...(Object.keys(items).length ? { items } : {}),
        ...(shown ? { skipped: shown } : {}),
      },
    };
  };
  for (const item of next.slice(0, DRAFTS_PER_CHECK)) {
    if (!host.current()) return { ...outcome(), ended: true };
    try {
      const variants = await feedPostTexts(host.service, {
        feed,
        item,
        accounts,
        signature: signature?.text ?? "",
        brandVoice: profile?.brandVoice ?? "",
      });
      if (!(await draftItem(host, feed, item, variants))) return { ...outcome(), ended: true };
      created++;
      attempts.delete(item);
    } catch (error) {
      lastError = sanitizeSocialError(error);
      // The owner's stop is no fault of the item.
      if (lastError === AI_STOPPED_MESSAGE) break;
      const count = attempts.get(item)! + 1;
      attempts.set(item, count);
      if (count < ITEM_ATTEMPTS) continue;
      const updated = await updateFeed(host.store, feed, (current) => ({
        seen: [itemKey(item), ...current.seen].slice(0, SEEN_LIMIT),
      }));
      if (!updated) return { ...outcome(), ended: true };
      attempts.delete(item);
      skipped = `“${truncateGraphemes(item.title, 60)}” was skipped after ${count} attempts: ${lastError}`;
      lastError = skipped;
    }
  }
  return outcome();
}

/** One check. A failure is stored on the feed and retried later; it never throws to the caller. */
async function checkFeed(host: FeedHost, feed: StoredFeed): Promise<number> {
  const state = await readState(host.store, feed.id);
  let created = 0;
  let next: FeedState;
  let lastError: string | undefined;
  let listed: FeedItem[] = [];
  try {
    const gone = await projectProblem(host.service, feed);
    const { accounts, problem } = gone
      ? { accounts: [], problem: gone }
      : await feedAccounts(host.service, feedOwner(feed), feed.projectId, feed.accountIds);
    if (problem) {
      await pause(host, feed, problem);
      return 0;
    }
    const response = await fetchFeed(feed.url, state);
    if (response.notModified) next = { ...state, failures: 0, nextCheckAt: 0 };
    else {
      const items = parseFeed(response.text, response.url).items;
      const fresh = oldestFirst(items.filter((item) => !feed.seen.includes(itemKey(item))));
      const result = await draftNewItems(host, feed, accounts, fresh, state);
      created = result.created;
      if (result.ended) return created;
      const { drained } = result;
      if (drained) listed = items;
      lastError = result.lastError;
      next = {
        ...result.state,
        // A check with nothing but failures can mean that the AI service is down, so it waits longer.
        failures:
          lastError && lastError !== AI_STOPPED_MESSAGE && !created ? state.failures + 1 : 0,
        nextCheckAt: 0,
        // "Not modified" would hide the items that still wait for their draft.
        ...(drained && response.etag ? { etag: response.etag } : {}),
        ...(drained && response.lastModified ? { lastModified: response.lastModified } : {}),
      };
    }
  } catch (error) {
    lastError = sanitizeSocialError(error);
    next = {
      ...(state.items ? { items: state.items } : {}),
      ...(state.skipped ? { skipped: state.skipped } : {}),
      failures: state.failures + 1,
      nextCheckAt: 0,
    };
  }
  const now = host.now();
  next.nextCheckAt = now + Math.min(CHECK_INTERVAL * 2 ** Math.min(next.failures, 10), MAX_BACKOFF);
  await updateFeed(host.store, feed, async (current) => {
    await host.store.putSetting(stateKey(feed.id), JSON.stringify(next));
    return {
      lastCheckedAt: now,
      lastError: lastError ?? next.skipped,
      ...(listed.length ? { seen: remember(listed, current.seen) } : {}),
    };
  });
  return created;
}

async function readFeed(url: string): Promise<FeedPreviewResult & { validators: FeedValidators }> {
  const response = await fetchFeed(url);
  if (response.notModified) throw new Error("The feed server sent no content.");
  const { title, items } = parseFeed(response.text, response.url);
  return {
    title,
    items,
    validators: {
      ...(response.etag ? { etag: response.etag } : {}),
      ...(response.lastModified ? { lastModified: response.lastModified } : {}),
    },
  };
}

function template(value: unknown, mode: SocialFeed["mode"]): string {
  if (mode === "ai" && (value === undefined || value === "")) return "";
  const text = str(value, "feed template", 2000);
  if (mode === "template" && text.search(FEED_PLACEHOLDER) < 0)
    throw new Error("Use at least one of {title}, {summary} or {link} in the template.");
  return text;
}

export const feedActions: SocialActionModule = {
  "feeds.list": {
    readOnly: true,
    ownerOnly: false,
    tool: true,
    run: async (ctx, input) => {
      exact(input, ["projectId"]);
      const scope = await kitScope(ctx, input.projectId);
      return (await allRecords(ctx.store, "feed", FEED_LIMIT))
        .filter(scope.includes)
        .map((stored) => {
          const feed = publicFeed(stored);
          if (scope.owner) return feed;
          // A private feed carries its key in the query string or in the path.
          return {
            ...feed,
            url: new URL(feed.url).origin,
            accountIds: feed.accountIds.filter(scope.readable),
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name));
    },
  },
  "feeds.preview": {
    readOnly: true,
    ownerOnly: true,
    run: async (_ctx, input): Promise<FeedPreviewResult> => {
      exact(input, ["url"]);
      const { title, items } = await readFeed(feedUrl(input.url));
      return { title, items: items.slice(0, PREVIEW_ITEMS) };
    },
  },
  "feeds.setEnabled": {
    readOnly: false,
    ownerOnly: true,
    receipt: { keep: (saved) => ({ id: (saved as SocialFeed).id }), restore: feedById },
    async run(ctx, input) {
      exact(input, ["id", "enabled", "expectedUpdatedAt", "access"]);
      const current = await ctx.store.getRecord("feed", str(input.id, "feed", 100));
      if (
        !current ||
        current.updatedAt !== input.expectedUpdatedAt ||
        typeof input.enabled !== "boolean"
      )
        return accessChanged();
      const { id, name, url, projectId, accountIds, mode, template, instructions, signatureId } =
        current;
      return feedActions["feeds.save"].run(ctx, {
        id,
        name,
        url,
        projectId,
        accountIds,
        mode,
        template,
        instructions,
        signatureId,
        enabled: input.enabled,
        access: input.access,
        expectedUpdatedAt: current.updatedAt,
      });
    },
  },
  "feeds.save": {
    readOnly: false,
    ownerOnly: true,
    receipt: { keep: (saved) => ({ id: (saved as SocialFeed).id }), restore: feedById },
    run: async (ctx, input) => {
      exact(input, [
        "access",
        "expectedUpdatedAt",
        "id",
        "name",
        "url",
        "projectId",
        "accountIds",
        "mode",
        "template",
        "instructions",
        "signatureId",
        "enabled",
      ]);
      const id = input.id === undefined ? undefined : str(input.id, "feed", 100);
      const before = id ? await ctx.store.getRecord("feed", id) : undefined;
      if (input.expectedUpdatedAt !== undefined && input.expectedUpdatedAt !== before?.updatedAt)
        return accessChanged();
      if (id && !before) throw new Error("Feed not found.");
      const name = str(input.name, "feed name", 100);
      const url = feedUrl(input.url);
      const projectId = str(input.projectId, "project", 300);
      await ctx.service.project(ctx.principal, projectId);
      const accountIds = array(input.accountIds, "accounts", KIT_ACCOUNT_LIMIT);
      if (!accountIds.length) throw new Error("Choose at least one account.");
      const enabled = optionalFlag(input.enabled, "feed state", before?.enabled ?? true);
      // A paused feed stays editable while its account is away. Check the live grants in the transaction.
      if (input.mode !== "template" && input.mode !== "ai")
        throw new Error("Choose how the feed writes its drafts.");
      const mode = input.mode;
      const text = template(input.template, mode);
      const instructions =
        input.instructions === undefined || input.instructions === ""
          ? undefined
          : str(input.instructions, "feed directions", 2000);
      // Only items published from now on become drafts: at the first save, for a new address and
      // when a paused feed starts again.
      const baseline =
        !before || before.url !== url || (enabled && !before.enabled)
          ? await readFeed(url)
          : undefined;
      const saved = await ctx.store.transaction(async () => {
        const feeds = await allRecords(ctx.store, "feed", FEED_LIMIT);
        const previous = feeds.find((feed) => feed.id === id);
        if (id && previous?.updatedAt !== before?.updatedAt) return accessChanged();
        if (!previous && feeds.length >= FEED_LIMIT)
          throw new Error(`Keep at most ${FEED_LIMIT} feeds.`);
        await applyRuleAccess(ctx, "feeds.save", { ...input, enabled });
        if (enabled) {
          const current = await feedAccounts(ctx.service, ctx.principal, projectId, accountIds);
          if (current.problem) throw new Error(current.problem);
        }
        const signature = await kitSignature(ctx.store, input.signatureId, projectId);
        const now = ctx.now();
        const kept = previous?.url === url ? previous.seen : [];
        const feed: StoredFeed = {
          id: previous?.id ?? randomUUID(),
          name,
          url,
          projectId,
          accountIds,
          mode,
          template: text,
          ...(instructions ? { instructions } : {}),
          ...(signature ? { signatureId: signature.id } : {}),
          enabled,
          createdDrafts: previous?.createdDrafts ?? 0,
          ...(baseline
            ? { lastCheckedAt: now }
            : { lastCheckedAt: previous?.lastCheckedAt, lastError: previous?.lastError }),
          createdAt: previous?.createdAt ?? now,
          // Also the edit fence of a running check, so two saves in one millisecond must differ.
          updatedAt: Math.max(now, (previous?.updatedAt ?? 0) + 1),
          seen: baseline ? remember(baseline.items, kept) : kept,
        };
        if (baseline)
          await ctx.store.putSetting(
            stateKey(feed.id),
            JSON.stringify({
              failures: 0,
              nextCheckAt: now + CHECK_INTERVAL,
              ...baseline.validators,
            } satisfies FeedState),
          );
        return await ctx.store.putRecord("feed", feed.id, feed);
      });
      return publicFeed(saved);
    },
  },
  "feeds.delete": {
    readOnly: false,
    ownerOnly: true,
    run: async (ctx, input) => {
      exact(input, ["id"]);
      const id = str(input.id, "feed", 100);
      return await ctx.store.transaction(async () => {
        await ctx.service.deleteSetting(stateKey(id));
        return { deleted: await ctx.store.deleteRecord("feed", id) };
      });
    },
  },
  "feeds.check": {
    readOnly: false,
    ownerOnly: true,
    receipt: {
      keep: (result) => {
        const { created, feed } = result as FeedCheckResult;
        return { created, id: feed.id };
      },
      restore: async (store, kept): Promise<FeedCheckResult> => ({
        created: (kept as FeedCheckResult).created,
        feed: await feedById(store, kept),
      }),
    },
    run: async (ctx, input): Promise<FeedCheckResult> => {
      exact(input, ["id"]);
      const id = str(input.id, "feed", 100);
      const feed = await ctx.store.getRecord("feed", id);
      if (!feed) throw new Error("Feed not found.");
      const created = await checkFeed({ ...ctx, current: () => true }, feed);
      return { created, feed: publicFeed((await ctx.store.getRecord("feed", id)) ?? feed) };
    },
  },
};

/** When each Host store reads its feed list again. In memory: a restart may scan at once. */
const nextScan = new WeakMap<SocialAudienceStore, number>();

export async function runDueFeeds(ctx: PublishingBackgroundContext): Promise<void> {
  const now = ctx.now();
  const waiting = (nextScan.get(ctx.store) ?? 0) - now;
  // A clock that moved back must not postpone the scan beyond one interval.
  if (waiting > 0 && waiting <= SCAN_INTERVAL) return;
  nextScan.set(ctx.store, now + SCAN_INTERVAL);
  const startedAt = monotonicNow();
  const due: { feed: StoredFeed; at: number }[] = [];
  for (const feed of await allRecords(ctx.store, "feed", FEED_LIMIT)) {
    if (!feed.enabled) continue;
    const { nextCheckAt } = await readState(ctx.store, feed.id);
    if (nextCheckAt <= now || nextCheckAt > now + MAX_BACKOFF) due.push({ feed, at: nextCheckAt });
  }
  due.sort((a, b) => a.at - b.at);
  for (const { feed } of due) {
    if (!ctx.current()) return;
    if (elapsedSince(startedAt) >= PASS_BUDGET) {
      nextScan.delete(ctx.store);
      return;
    }
    await checkFeed(ctx, feed);
  }
}
