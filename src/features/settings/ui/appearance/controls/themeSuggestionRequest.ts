import { truncateGraphemes } from "../../../../../shared/lib/text/truncate";

export type BackgroundImageProvider = "codex" | "gemini";

export const THEME_SUGGESTION_FAILURE_DETAIL_MAX = 160;

/**
 * The short reason shown under a failed generation: the Host's or transport's message as one
 * trimmed line, or "" when the failure carried none. Errors are text, never rendered as markup.
 */
export function themeSuggestionFailureDetail(error: unknown): string {
  const message =
    typeof error === "string"
      ? error
      : error && typeof error === "object" && "message" in error
        ? String((error as { message?: unknown }).message ?? "")
        : "";
  const line = message.replace(/\s+/g, " ").trim();
  return line ? truncateGraphemes(line, THEME_SUGGESTION_FAILURE_DETAIL_MAX) : "";
}
