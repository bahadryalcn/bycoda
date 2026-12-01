import { supportsBtwHarness } from "../../src/features/sessions/model/btw";
import { BtwThreadError } from "../../src/features/sessions/model/btwError";
import { modelBelongsToHarness, nativeModelId } from "../../src/features/sessions/model/models";
import { sessionWorkCwd, type Session } from "../../src/features/sessions/model/session";
import {
  NATIVE_TOOLS_KEY,
  NATIVE_TOOLS_READ_ONLY,
} from "../../src/integrations/harness/core/nativeToolLimits";
import { assertHostProviderAccount, isProfileProvider } from "../providers/provider-accounts";

/**
 * What a side question may run with: the chat's provider, account and folder, and never more
 * than read access. A model of another provider is not used. The text runner would replace it
 * and drop every model setting with it, including the read-only one.
 */
export async function sideQuestionRunInput(
  session: Session,
  selected?: { model?: string; modelSettings?: Record<string, string> },
) {
  const harness = session.harness;
  if (!supportsBtwHarness(harness))
    throw new BtwThreadError(
      "providerUnsupported",
      "Side questions are not available for this agent.",
    );
  const cwd = sessionWorkCwd(session);
  if (!cwd || cwd === "~" || session.worktreeRemoved)
    throw new BtwThreadError(
      "workingDirectoryRequired",
      "A project working directory is required for this question.",
    );
  const choice =
    selected?.model && modelBelongsToHarness(harness, selected.model)
      ? { model: selected.model, modelSettings: selected.modelSettings ?? session.modelSettings }
      : { model: session.model, modelSettings: session.modelSettings };
  const native = modelBelongsToHarness(harness, choice.model)
    ? nativeModelId(choice.model).trim()
    : "";
  const model = native && modelBelongsToHarness(harness, native) ? native : undefined;
  if (!model && harness === "codex")
    throw new BtwThreadError("codexModelUnavailable", "The selected Codex model is unavailable.");
  const providerAccountId = session.providerAccountId;
  if (providerAccountId && isProfileProvider(harness))
    await assertHostProviderAccount(harness, providerAccountId).catch((error: unknown) => {
      throw new BtwThreadError(
        "accountUnavailable",
        error instanceof Error ? error.message : "Provider account is not available on this Host",
      );
    });
  return {
    harness,
    cwd,
    model,
    modelSettings: { ...choice.modelSettings, [NATIVE_TOOLS_KEY]: NATIVE_TOOLS_READ_ONLY },
    providerAccountId,
    intent: "plan" as const,
    ephemeral: true,
  };
}
