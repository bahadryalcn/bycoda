import { ensureLocalHostProject, localHostRequest } from "../../connections/public/localHost";
import { GitGenerateTextResultSchema } from "../../../shared/model/host-contracts/git";
import type { GitGenerationChoice } from "./gitGenerationChoice";
import type { HarnessId } from "../../sessions/public/session";

/**
 * A commit message or pull request text for a folder of this computer. The window runs no
 * provider: the Host reads the Git context and runs the model, as it does for a connected machine.
 * Cancelling detaches the wait; the Host's bounded provider call settles on its own.
 */
export async function localGitTextGeneration(
  cwd: string,
  kind: "commit" | "pr",
  preferred?: HarnessId,
  choice?: GitGenerationChoice,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const project = await ensureLocalHostProject(cwd);
  signal?.throwIfAborted();
  const run = localHostRequest(
    "git.generateText",
    {
      projectId: project.id,
      cwd,
      kind,
      ...(preferred ? { preferred } : {}),
      ...(choice ? { choice } : {}),
    },
    true,
  ).then((result) => GitGenerateTextResultSchema.parse(result));
  if (!signal) return run;
  let onAbort: () => void = () => {};
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason ?? new Error("Git generation cancelled"));
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
  // The wait may end first; the request's own failure is then not an unhandled rejection.
  run.catch(() => undefined);
  try {
    return await Promise.race([run, aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}
