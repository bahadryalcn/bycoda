import type {
  generateCommitMessage as generateSelectedCommitMessage,
  generatePrContent as generateSelectedPrContent,
} from "../../../integrations/harness/core/textHarness";
import { localGitTextGeneration } from "./localGitTextGeneration";
import { resolveGitGenerationChoice } from "./gitGenerationPreferences";
import { captureTextInput } from "../../../integrations/harness/core/textSource";
import { REMOTE_PATH_PREFIX } from "../../../shared/lib/remotePaths";
import { remoteGitTextGeneration } from "./remoteGitTextGeneration";
import { PrGenerationError } from "./prGenerationError";
import { isTransientTransportError } from "../../connections/public/remoteFailure";
import { gitRangeContext } from "../../../platform/tauri/fs";

/** Resolve feature-owned routing before handing concrete execution inputs to the harness. */
export async function generateCommitMessage(
  ...[cwd, preferred, signal, choice, context]: Parameters<typeof generateSelectedCommitMessage>
) {
  const captured = captureTextInput({ operationContext: context }).operationContext;
  if (cwd.startsWith(REMOTE_PATH_PREFIX)) {
    const result = await remoteGitTextGeneration(cwd, "commit", preferred, choice, signal);
    if (!("message" in result)) throw new Error("Host returned no commit message");
    return result.message;
  }
  if (captured) throw new Error("A Host-owned run generates its own commit message.");
  // The window runs no provider: the Host reads the staged changes and runs the model.
  const result = await localGitTextGeneration(
    cwd,
    "commit",
    preferred,
    choice ?? (await resolveGitGenerationChoice(undefined, cwd, preferred)),
    signal,
  );
  if (!("message" in result)) throw new Error("Host returned no commit message");
  return result.message;
}

export async function generatePrContent(
  ...[cwd, preferred, choice, context, signal]: Parameters<typeof generateSelectedPrContent>
) {
  const captured = captureTextInput({ operationContext: context }).operationContext;
  try {
    if (cwd.startsWith(REMOTE_PATH_PREFIX)) {
      const result = await remoteGitTextGeneration(cwd, "pr", preferred, choice, signal);
      if (!("title" in result)) throw new Error("Host returned no pull request content");
      return result;
    }
    if (captured) throw new Error("A Host-owned run generates its own pull request text.");
    const result = await localGitTextGeneration(
      cwd,
      "pr",
      preferred,
      await resolveGitGenerationChoice(choice, cwd, preferred),
      signal,
    );
    if (!("title" in result)) throw new Error("Host returned no pull request content");
    return result;
  } catch (error) {
    // Connection state keeps its own classified message; anything else is a provider or
    // model failure whose raw text may carry account or endpoint details.
    if (isTransientTransportError(error)) throw error;
    console.debug("[bycoda] pr content", error);
    throw new PrGenerationError(error);
  }
}

/** The branch's raw commit list as pull request text; only for an explicit owner choice after generation failed. */
export async function prContentFromCommits(cwd: string) {
  const range = await gitRangeContext(cwd);
  return {
    title: range.commitSummary.split(/\r?\n/)[0]?.trim() || `Update ${range.head}`,
    body: range.commitSummary.trim(),
    base: range.base,
    head: range.head,
  };
}
