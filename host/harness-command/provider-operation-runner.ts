import { statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import type {
  ProviderOperation,
  ProviderOperationProgress,
} from "../../src/shared/model/host-contracts/provider-operation";
import { HarnessLoginError } from "../../src/integrations/harness/core/authErrors";
import { errorText } from "../../src/shared/lib/errors";
import {
  createProviderAccountProfile,
  invalidateAntigravityEvidence,
} from "../providers/provider-accounts";
import type { ProviderOperationRunner } from "./provider-operations";

/**
 * A working folder named by the window: `~` or an absolute path of an existing folder. The
 * provider runs there, so nothing else (relative paths, files, a missing folder) is accepted.
 */
export function providerWorkingFolder(cwd: string): string {
  const home = homedir();
  const expanded = cwd === "~" ? home : /^~[\\/]/.test(cwd) ? join(home, cwd.slice(2)) : cwd;
  if (!isAbsolute(expanded)) throw new Error("The working folder must be an absolute path.");
  let folder: boolean;
  try {
    folder = statSync(expanded).isDirectory();
  } catch {
    folder = false;
  }
  if (!folder) throw new Error("The working folder does not exist.");
  return expanded;
}

/**
 * The Host's provider operations, run with its own adapters. Modules load on first use so the
 * Host server (and its tests) never pays for the provider graph before an operation needs it.
 */
export const hostProviderOperationRunner: ProviderOperationRunner = async (
  operation: ProviderOperation,
  { signal, progress },
) => {
  signal.throwIfAborted();
  switch (operation.name) {
    case "antigravity.identity": {
      const { antigravityIdentity } = await import("../providers/provider-accounts");
      return antigravityIdentity(operation.accountId);
    }
    case "auth.login": {
      const { loginHarness } = await import("../../src/integrations/harness/core/auth");
      const { getSignInInstructions, signInInstructionsKey, subscribeSignInInstructions } =
        await import("../../src/integrations/harness/core/authInstructions");
      const key = signInInstructionsKey(operation.harness, operation.accountId);
      const report = () => {
        const found = getSignInInstructions(key);
        if (found)
          progress({
            kind: "signIn",
            ...(found.url ? { url: found.url } : {}),
            ...(found.code ? { code: found.code } : {}),
          });
      };
      const unsubscribe = subscribeSignInInstructions(report);
      let undoProfile: (() => Promise<void>) | null = null;
      try {
        if (operation.createProfile && operation.accountId)
          undoProfile = await createProviderAccountProfile(
            operation.harness,
            operation.accountId,
          ).catch((error: unknown) => {
            throw new HarnessLoginError(
              "profileFailed",
              operation.harness,
              "Could not create the account folder on the host computer.",
              { detail: errorText(error) },
            );
          });
        signal.throwIfAborted();
        await loginHarness(operation.harness, operation.accountId, signal);
      } catch (error) {
        // The sign-in waits for its CLI to stop, unless stopping it failed (`stopFailed`). An empty
        // profile left behind would let a conversation run in it, so a failed or cancelled
        // sign-in takes back the folder it created.
        await undoProfile?.().catch((reason: NodeJS.ErrnoException) =>
          console.warn("[host] could not remove an unfinished account folder:", reason.code),
        );
        throw error;
      } finally {
        unsubscribe();
        if (operation.harness === "antigravity") invalidateAntigravityEvidence();
      }
      return null;
    }
    case "catalog.refresh": {
      const { registerBuiltinHarnesses } =
        await import("../../src/integrations/harness/core/register");
      const { requireHarness } = await import("../../src/integrations/harness/core/registry");
      const { observeProbedCatalogs } =
        await import("../../src/integrations/harness/core/probedCatalogStore");
      registerBuiltinHarnesses();
      const adapter = requireHarness(operation.harness);
      if (!adapter.refreshCatalog) throw new Error(`${operation.harness} has no model catalog.`);
      let published: { models: unknown[]; live: boolean } | undefined;
      const stop = observeProbedCatalogs((harness, models, live) => {
        if (harness === operation.harness) published = { models, live };
      });
      try {
        await adapter.refreshCatalog(operation.accountId);
      } finally {
        stop();
      }
      if (!published) throw new Error(`${operation.harness} reported no models.`);
      return published;
    }
    case "catalog.discoverAntigravity": {
      const { discoverAntigravityModels } =
        await import("../../src/integrations/harness/providers/antigravity/antigravityCatalog");
      return discoverAntigravityModels(undefined, operation.accountId);
    }
    case "codex.account": {
      const { runCodexAccountRequestOnHost } =
        await import("../../src/features/providers/model/rateLimitsFetch");
      const { request } = operation;
      return runCodexAccountRequestOnHost(
        operation.accountId,
        request.method,
        request.method === "account/rateLimitResetCredit/consume"
          ? {
              idempotencyKey: request.idempotencyKey,
              ...(request.creditId ? { creditId: request.creditId } : {}),
            }
          : {},
      );
    }
    case "grok.quota": {
      const { fetchGrokRateLimits } =
        await import("../../src/integrations/harness/providers/grok/grokQuota");
      return fetchGrokRateLimits(
        operation.accountId,
        operation.cwd ? providerWorkingFolder(operation.cwd) : undefined,
      );
    }
    case "commands.discover": {
      const { registerBuiltinHarnesses } =
        await import("../../src/integrations/harness/core/register");
      const { requireHarness } = await import("../../src/integrations/harness/core/registry");
      registerBuiltinHarnesses();
      const provider = requireHarness(operation.harness).commands;
      if (!provider) throw new Error(`${operation.harness} has no native commands.`);
      return provider.discover({
        cwd: providerWorkingFolder(operation.cwd),
        ...(operation.sessionId ? { sessionId: operation.sessionId } : {}),
      });
    }
    case "text.run": {
      const { registerBuiltinHarnesses } =
        await import("../../src/integrations/harness/core/register");
      const { runHarnessTextPrompt } = await import("../../src/integrations/harness/core/registry");
      registerBuiltinHarnesses();
      const { name: _name, ...request } = operation;
      return runHarnessTextPrompt({
        ...request,
        cwd: providerWorkingFolder(operation.cwd),
        signal,
        onEvent: (event) => progress({ kind: "event", event } as ProviderOperationProgress),
        onThreadId: (threadId) => progress({ kind: "threadId", threadId }),
      });
    }
    case "text.warmup": {
      const { registerBuiltinHarnesses } =
        await import("../../src/integrations/harness/core/register");
      const { warmupHarnessText } = await import("../../src/integrations/harness/core/registry");
      registerBuiltinHarnesses();
      const { name: _name, harness, cwd, ...options } = operation;
      await warmupHarnessText(
        harness,
        providerWorkingFolder(cwd),
        Object.keys(options).length > 0 ? options : undefined,
      );
      return null;
    }
    case "title.generate": {
      const { registerBuiltinHarnesses } =
        await import("../../src/integrations/harness/core/register");
      const { generateHarnessTitle } = await import("../../src/integrations/harness/core/registry");
      registerBuiltinHarnesses();
      const { name: _name, harness, ...input } = operation;
      return generateHarnessTitle(harness, { ...input, cwd: providerWorkingFolder(operation.cwd) });
    }
    case "branchName.generate": {
      const { registerBuiltinHarnesses } =
        await import("../../src/integrations/harness/core/register");
      const { generateHarnessBranchName } =
        await import("../../src/integrations/harness/core/registry");
      registerBuiltinHarnesses();
      return generateHarnessBranchName(
        operation.harness,
        providerWorkingFolder(operation.cwd),
        operation.message,
      );
    }
  }
};
