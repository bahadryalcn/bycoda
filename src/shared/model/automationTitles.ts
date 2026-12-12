import { graphemes, truncateGraphemes } from "../lib/text/truncate";
import type { Recipe, RecipeStep } from "./host-contracts/automations";

/** Both the editor preview and the saved fallback must fit the Host's UTF-16 limit. */
export function provisionalTitle(body: string, limit: number) {
  const first = body
    .trim()
    .split(/[\r\n]/, 1)[0]!
    .trim();
  const title = truncateGraphemes(first, limit, "").trimEnd();
  if (title.length <= 200) return title;
  const parts = graphemes(title);
  let length = title.length;
  while (length > 200) length -= parts.pop()!.length;
  return parts.join("").trimEnd() || "…";
}

export function recipeStepTitle(step: RecipeStep): string {
  return (
    step.title.trim() || provisionalTitle(step.kind === "task" ? step.request : step.question, 120)
  );
}

/** Preview the range of work without repeating the first step as the whole recipe. */
export function recipeName(recipe: Recipe) {
  const first = recipe.steps[0];
  const last = recipe.steps[recipe.steps.length - 1];
  const start = first && recipeStepTitle(first);
  const end = last && recipeStepTitle(last);
  if (!start || !end || start === end) return provisionalTitle(start || end || "", 60);
  return provisionalTitle(`${provisionalTitle(start, 28)} · ${provisionalTitle(end, 29)}`, 60);
}

/** Call before filling provisional titles. Older Hosts only accept the provisional values. */
export function automationTitleHints(
  capabilities: readonly string[] | undefined,
  name: string,
  recipe?: Recipe,
) {
  if (!capabilities?.includes("automations.titles.v1")) return {};
  const steps = recipe?.steps.filter((step) => !step.title.trim()).map((step) => step.id) ?? [];
  if (name.trim() && !steps.length) return {};
  return { autoTitles: { name: !name.trim(), steps } };
}
