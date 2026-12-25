import { randomUUID } from "node:crypto";
import type { PostSet, PostSignature } from "../../../src/features/social/model/publishingKit";
import { array, exact, str } from "../core/social-helpers";
import type { SocialActionModule } from "../core/social-actions";
import type { SocialAudienceStore } from "../store/social-audience-store";
import {
  allRecords,
  assertFreeName,
  KIT_ACCOUNT_LIMIT,
  kitProject,
  kitScope,
  optionalFlag,
} from "./kit-scope";

const SET_LIMIT = 50;
const SIGNATURE_LIMIT = 50;
export const FEED_LIMIT = 50;
/** Serialized editor options of one set. */
const PLATFORM_BYTES = 64 * 1024;
const PLATFORM_DEPTH = 8;

function depthWithin(value: unknown, remaining: number): boolean {
  if (!value || typeof value !== "object") return true;
  return remaining > 0 && Object.values(value).every((entry) => depthWithin(entry, remaining - 1));
}

/** Plain editor options. They are checked again as campaign variants when a post is saved. */
function platformOptions(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new Error("Invalid account options. Expected an object keyed by account.");
  if (
    !depthWithin(raw, PLATFORM_DEPTH) ||
    Buffer.byteLength(JSON.stringify(raw), "utf8") > PLATFORM_BYTES
  )
    throw new Error("The account options of this set are too large.");
  return raw as Record<string, unknown>;
}

/** A signature the record's scope may use: unscoped, or of the same project. */
export async function kitSignature(
  store: SocialAudienceStore,
  value: unknown,
  projectId: string | undefined,
): Promise<PostSignature | undefined> {
  if (value === undefined) return undefined;
  const signature = await store.getRecord("post-signature", str(value, "signature", 100));
  if (!signature) throw new Error("Signature not found.");
  if (signature.projectId !== undefined && signature.projectId !== projectId)
    throw new Error("This signature belongs to another project.");
  return signature;
}

function detached<T extends { signatureId?: string }>(record: T): T {
  const { signatureId: _removed, ...rest } = record;
  return rest as T;
}

export const postSetActions: SocialActionModule = {
  "sets.list": {
    readOnly: true,
    ownerOnly: false,
    tool: true,
    run: async (ctx, input) => {
      exact(input, ["projectId"]);
      const scope = await kitScope(ctx, input.projectId);
      const sets = (await allRecords(ctx.store, "post-set", SET_LIMIT)).filter(scope.includes);
      sets.sort((a, b) => a.name.localeCompare(b.name));
      if (scope.owner) return sets;
      // Another project's accounts stay invisible, also inside an unscoped set.
      return sets
        .map((set) => ({
          ...set,
          accountIds: set.accountIds.filter(scope.readable),
          platform: Object.fromEntries(
            Object.entries(set.platform).filter(([accountId]) => scope.readable(accountId)),
          ),
        }))
        .filter((set) => set.accountIds.length);
    },
  },
  "sets.save": {
    readOnly: false,
    ownerOnly: true,
    run: async (ctx, input) => {
      exact(input, ["id", "name", "projectId", "accountIds", "signatureId", "platform"]);
      const id = input.id === undefined ? undefined : str(input.id, "set", 100);
      const name = str(input.name, "set name", 100);
      const projectId = await kitProject(ctx, input.projectId);
      const accountIds = array(input.accountIds, "accounts", KIT_ACCOUNT_LIMIT);
      if (!accountIds.length) throw new Error("Choose at least one account.");
      for (const accountId of accountIds) await ctx.service.account(accountId);
      const platform = input.platform === undefined ? undefined : platformOptions(input.platform);
      return await ctx.store.transaction(async () => {
        const sets = await allRecords(ctx.store, "post-set", SET_LIMIT);
        const previous = sets.find((set) => set.id === id);
        if (id && !previous) throw new Error("Account set not found.");
        if (!previous && sets.length >= SET_LIMIT)
          throw new Error(`Keep at most ${SET_LIMIT} account sets.`);
        const signature = await kitSignature(ctx.store, input.signatureId, projectId);
        const now = ctx.now();
        const set: PostSet = {
          id: previous?.id ?? randomUUID(),
          name,
          ...(projectId ? { projectId } : {}),
          accountIds,
          ...(signature ? { signatureId: signature.id } : {}),
          platform: platform ?? previous?.platform ?? {},
          createdAt: previous?.createdAt ?? now,
          updatedAt: now,
        };
        assertFreeName(sets, set, "account set");
        return await ctx.store.putRecord("post-set", set.id, set);
      });
    },
  },
  "sets.delete": {
    readOnly: false,
    ownerOnly: true,
    run: async (ctx, input) => {
      exact(input, ["id"]);
      return { deleted: await ctx.store.deleteRecord("post-set", str(input.id, "set", 100)) };
    },
  },
  "signatures.list": {
    readOnly: true,
    ownerOnly: false,
    tool: true,
    run: async (ctx, input) => {
      exact(input, ["projectId"]);
      const scope = await kitScope(ctx, input.projectId);
      return (await allRecords(ctx.store, "post-signature", SIGNATURE_LIMIT))
        .filter(scope.includes)
        .sort((a, b) => a.name.localeCompare(b.name));
    },
  },
  "signatures.save": {
    readOnly: false,
    ownerOnly: true,
    run: async (ctx, input) => {
      exact(input, ["id", "name", "text", "projectId", "autoAdd"]);
      const id = input.id === undefined ? undefined : str(input.id, "signature", 100);
      const name = str(input.name, "signature name", 100);
      const text = str(input.text, "signature text", 2000);
      const projectId = await kitProject(ctx, input.projectId);
      return await ctx.store.transaction(async () => {
        const signatures = await allRecords(ctx.store, "post-signature", SIGNATURE_LIMIT);
        const previous = signatures.find((signature) => signature.id === id);
        if (id && !previous) throw new Error("Signature not found.");
        if (!previous && signatures.length >= SIGNATURE_LIMIT)
          throw new Error(`Keep at most ${SIGNATURE_LIMIT} signatures.`);
        const now = ctx.now();
        const signature: PostSignature = {
          id: previous?.id ?? randomUUID(),
          name,
          text,
          ...(projectId ? { projectId } : {}),
          autoAdd: optionalFlag(input.autoAdd, "automatic signature", previous?.autoAdd ?? false),
          createdAt: previous?.createdAt ?? now,
          updatedAt: now,
        };
        assertFreeName(signatures, signature, "signature");
        // A post carries one signature, so one scope has at most one automatic signature.
        if (signature.autoAdd)
          for (const other of signatures)
            if (other.id !== signature.id && other.autoAdd && other.projectId === projectId)
              await ctx.store.putRecord("post-signature", other.id, {
                ...other,
                autoAdd: false,
                updatedAt: now,
              });
        return await ctx.store.putRecord("post-signature", signature.id, signature);
      });
    },
  },
  "signatures.delete": {
    readOnly: false,
    ownerOnly: true,
    run: async (ctx, input) => {
      exact(input, ["id"]);
      const id = str(input.id, "signature", 100);
      return await ctx.store.transaction(async () => {
        for (const set of await allRecords(ctx.store, "post-set", SET_LIMIT))
          if (set.signatureId === id) await ctx.store.putRecord("post-set", set.id, detached(set));
        for (const feed of await allRecords(ctx.store, "feed", FEED_LIMIT))
          if (feed.signatureId === id) await ctx.store.putRecord("feed", feed.id, detached(feed));
        return { deleted: await ctx.store.deleteRecord("post-signature", id) };
      });
    },
  },
};
