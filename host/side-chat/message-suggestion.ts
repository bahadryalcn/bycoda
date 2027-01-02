import type { z } from "zod";
import {
  cleanSuggestion,
  suggestionExchange,
  suggestionPrompt,
} from "../../src/features/sessions/model/messageSuggestionText";
import type { Session } from "../../src/features/sessions/model/session";
import { registerBuiltinHarnesses } from "../../src/integrations/harness/core/register";
import {
  canRunHarnessTextPrompt,
  runHarnessTextPrompt,
} from "../../src/integrations/harness/core/registry";
import type {
  MessageSuggestionParamsSchema,
  MessageSuggestionResultSchema,
} from "../../src/shared/model/host-contracts/side-chat";
import type { SideRunGuard, SideRunStore } from "./run-guard";
import type { SuggestionTarget } from "./suggestion-target";

type Params = z.output<typeof MessageSuggestionParamsSchema>;
type Suggestion = z.output<typeof MessageSuggestionResultSchema>;

const RUN_TIMEOUT_MS = 12_000;
/** Including the model list. Below the 30 s response limit. */
const DEADLINE_MS = 20_000;
const CONCURRENT_RUNS = 2;
const KEPT_SUGGESTIONS = 100;
const NOTHING: Suggestion = { text: null };

/**
 * The follow-up a phone shows in its empty message field, like the desktop makes its own. One
 * reply gets one run: phones and reopened chats share its result. It is a convenience, so a busy
 * Host, a missing model or a failed run reads as no suggestion, and a failed one is not kept.
 */
export class PhoneMessageSuggestions {
  private readonly store: Pick<SideRunStore, "session">;
  private readonly guard: SideRunGuard;
  private readonly target: (session: Session) => Promise<SuggestionTarget | undefined>;
  private readonly run: typeof runHarnessTextPrompt;
  private readonly running = new Map<string, Promise<Suggestion>>();
  private readonly kept = new Map<string, Suggestion>();

  constructor(
    store: Pick<SideRunStore, "session">,
    guard: SideRunGuard,
    options: {
      target: (session: Session) => Promise<SuggestionTarget | undefined>;
      run?: typeof runHarnessTextPrompt;
    },
  ) {
    this.store = store;
    this.guard = guard;
    this.target = options.target;
    this.run = options.run ?? runHarnessTextPrompt;
  }

  async suggest(params: Params, authorize: () => Promise<void>): Promise<Suggestion> {
    // Also refuses a chat that was deleted after its suggestion was kept.
    const { session } = await this.store.session(params.sessionId);
    // The phone names the reply it shows. Another one is newer, and it asks again for that.
    if (suggestionExchange(session.blocks)?.answer.id !== params.answerId) return NOTHING;
    const key = JSON.stringify([params.sessionId, params.answerId]);
    const known = this.kept.get(key) ?? this.running.get(key);
    if (known) return known;
    if (this.running.size >= CONCURRENT_RUNS) return NOTHING;
    const result = this.generate(session, params.sessionId, authorize)
      .then((suggestion) => {
        this.keep(key, suggestion);
        return suggestion;
      })
      .catch((error: unknown) => {
        console.debug("[bycoda] message suggestion failed", error);
        return NOTHING;
      })
      .finally(() => this.running.delete(key));
    this.running.set(key, result);
    return result;
  }

  private keep(key: string, suggestion: Suggestion): void {
    this.kept.set(key, suggestion);
    for (const oldest of this.kept.keys()) {
      if (this.kept.size <= KEPT_SUGGESTIONS) break;
      this.kept.delete(oldest);
    }
  }

  private async generate(
    session: Session,
    sessionId: string,
    authorize: () => Promise<void>,
  ): Promise<Suggestion> {
    const prompt = suggestionPrompt(session.blocks);
    if (!prompt) return NOTHING;
    const controller = new AbortController();
    const { signal } = controller;
    const release = this.guard.add(sessionId, controller);
    const deadline = setTimeout(
      () => controller.abort(new Error("The message suggestion took too long.")),
      DEADLINE_MS,
    );
    try {
      registerBuiltinHarnesses();
      const target = await this.target(session);
      if (!target || !canRunHarnessTextPrompt(target.harness)) return NOTHING;
      await authorize();
      signal.throwIfAborted();
      const raw = await this.run({
        ...target,
        intent: "plan",
        ephemeral: true,
        prompt,
        timeoutMs: RUN_TIMEOUT_MS,
        maxOutputChars: 2048,
        signal,
      });
      signal.throwIfAborted();
      return { text: cleanSuggestion(raw) ?? null };
    } finally {
      clearTimeout(deadline);
      release();
    }
  }
}
