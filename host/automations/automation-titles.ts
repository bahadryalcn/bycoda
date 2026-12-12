import type { HostAutomation } from "../../src/features/automations/model/hostAutomations";
import type { RecipeStep } from "../../src/shared/model/host-contracts/automations";
import type { SessionRunEngine } from "../sessions/sessionRuns";
import { truncateCodeUnits } from "../../src/shared/lib/text/truncate";

const instructions = (step: RecipeStep) => (step.kind === "task" ? step.request : step.question);

function summaryPrompt(steps: RecipeStep[]) {
  if (steps.length === 1) return instructions(steps[0]!);
  // Give every step room in the session title prompt, even with long instructions.
  const limit = Math.floor(8000 / steps.length) - 1;
  return steps.map((step) => truncateCodeUnits(instructions(step), limit)).join("\n");
}

/** Only saved instructions go to the title model. A single-step recipe shares one suggestion. */
export async function suggestAutomationTitles(
  saved: HostAutomation,
  missing: { name?: boolean; steps?: string[] },
  generate: NonNullable<SessionRunEngine["generateWorkTitle"]>,
  current: () => boolean,
) {
  const cache = new Map<string, string | undefined>();
  async function suggest(message: string) {
    if (!current()) return;
    if (!cache.has(message)) {
      const title = await generate({
        projectId: saved.projectId,
        harness: saved.harness,
        providerAccountId: saved.providerAccountId,
        message,
      }).catch(() => undefined);
      cache.set(message, title);
    }
    return cache.get(message);
  }
  const steps = saved.recipe?.steps;
  const name = missing.name
    ? await suggest(steps?.length ? summaryPrompt(steps) : saved.prompt)
    : undefined;
  const titles = new Map<string, string>();
  // Sequential calls keep a large recipe from launching a burst of provider processes.
  for (const step of steps ?? []) {
    if (!missing.steps?.includes(step.id)) continue;
    const title = await suggest(instructions(step));
    if (title && title !== step.title) titles.set(step.id, title);
  }
  return { name, titles };
}
