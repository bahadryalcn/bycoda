// Pure usage pricing shared by the desktop and the Host; no Tauri imports.
/** One 15-minute bucket of token counts for a model and working directory. */
export type UsageRow = {
  /** Bucket start, Unix seconds. */
  slot: number;
  model: string;
  /** Working directory the session ran in; empty when unknown. */
  project: string;
  /** Uncached input tokens. */
  input: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  output: number;
};

/** US dollars per million tokens. */
type Rate = {
  input: number;
  output: number;
  cacheRead: number;
  /** Anthropic bills cache writes; OpenAI does not. */
  cacheWrite5m?: number;
  cacheWrite1h?: number;
};

const anthropic = (input: number, output: number, cacheRead: number): Rate => ({
  input,
  output,
  cacheRead,
  cacheWrite5m: input * 1.25,
  cacheWrite1h: input * 2,
});

const standard = (input: number, output: number, cacheRead: number): Rate => ({
  input,
  output,
  cacheRead,
});

/** Provider namespaces accepted from OpenRouter's public model price list. */
export const OPENROUTER_PRICE_PREFIXES = [
  "anthropic/",
  "openai/",
  "google/",
  "x-ai/",
  "deepseek/",
  "qwen/",
  "moonshotai/",
  "mistralai/",
  "minimax/",
  "z-ai/",
  "xiaomi/",
] as const;

/** True when an OpenRouter model id belongs to a supported provider and is not a billing variant. */
export function isSupportedOpenRouterPriceId(id: string): boolean {
  return !id.includes(":") && OPENROUTER_PRICE_PREFIXES.some((prefix) => id.startsWith(prefix));
}

/**
 * Standard pay-as-you-go API rates, matched by model id prefix. Update this
 * table when providers change prices or release models; unknown models are
 * counted in tokens but left out of cost.
 */
const RATES: Record<string, Rate> = {
  "claude-fable-5-2": anthropic(8, 40, 0.2),
  "claude-mythos-5-2": anthropic(8, 40, 0.2),
  "claude-fable-5-1": anthropic(10, 50, 0.25),
  "claude-mythos-5-1": anthropic(10, 50, 0.25),
  "claude-fable-5": anthropic(10, 50, 1),
  "claude-mythos-5": anthropic(10, 50, 1),
  "claude-opus-5-6": anthropic(4, 20, 0.2),
  "claude-opus-5-5": anthropic(4, 20, 0.2),
  "claude-opus-5": anthropic(5, 25, 0.5),
  "claude-opus-4-8": anthropic(5, 25, 0.5),
  "claude-opus-4-7": anthropic(5, 25, 0.5),
  "claude-opus-4-6": anthropic(5, 25, 0.5),
  "claude-opus-4-5": anthropic(5, 25, 0.5),
  "claude-opus-4-1": anthropic(15, 75, 1.5),
  "claude-opus-4": anthropic(15, 75, 1.5),
  "claude-sonnet-5-6": anthropic(2, 10, 0.1),
  "claude-sonnet-5-5": anthropic(2, 10, 0.1),
  "claude-sonnet-5": anthropic(2, 10, 0.2),
  "claude-sonnet-4-6": anthropic(3, 15, 0.3),
  "claude-sonnet-4-5": anthropic(3, 15, 0.3),
  "claude-sonnet-4": anthropic(3, 15, 0.3),
  "claude-3-7-sonnet": anthropic(3, 15, 0.3),
  "claude-haiku-5-5": anthropic(0.1, 0.5, 0.01),
  "claude-haiku-4-5": anthropic(1, 5, 0.1),
  "claude-3-5-haiku": anthropic(0.8, 4, 0.08),
  "gpt-6.3-astra": standard(8, 40, 0.4),
  "gpt-6.2-astra": standard(8, 40, 0.4),
  "gpt-6.2-sol": standard(2, 10, 0.1),
  "gpt-6.1-sol": standard(2, 10, 0.1),
  "gpt-6.1-terra": standard(1, 5, 0.05),
  "gpt-6-astra": standard(10, 50, 1),
  "gpt-6-sol": standard(2, 10, 0.2),
  "gpt-6-luna": standard(0.1, 0.5, 0.01),
  "gpt-5.6-sol": standard(5, 30, 0.5),
  "gpt-5.6-terra": standard(2, 12, 0.2),
  "gpt-5.6-luna": standard(0.2, 1.2, 0.02),
  "gpt-5.5-pro": standard(30, 180, 30),
  "gpt-5.5": standard(5, 30, 0.5),
  "gpt-5.4-pro": standard(30, 180, 30),
  "gpt-5.4-mini": standard(0.75, 4.5, 0.075),
  "gpt-5.4-nano": standard(0.2, 1.25, 0.02),
  "gpt-5.4": standard(2.5, 15, 0.25),
  "gpt-5.3": standard(1.75, 14, 0.175),
  "gpt-5.2": standard(1.75, 14, 0.175),
  "gpt-5.1-codex-mini": standard(0.25, 2, 0.025),
  "gpt-5.1": standard(1.25, 10, 0.125),
  "gpt-5-codex-mini": standard(0.25, 2, 0.025),
  "gpt-5-mini": standard(0.25, 2, 0.025),
  "gpt-5-nano": standard(0.05, 0.4, 0.005),
  "gpt-5": standard(1.25, 10, 0.125),
  "gpt-4.1": standard(2, 8, 0.5),
  "gpt-4.1-mini": standard(0.4, 1.6, 0.1),
  "gpt-4.1-nano": standard(0.1, 0.4, 0.025),
  "gpt-4o": standard(2.5, 10, 1.25),
  "gpt-4o-mini": standard(0.15, 0.6, 0.075),
  "o3-pro": standard(20, 80, 20),
  o3: standard(2, 8, 0.5),
  "o3-mini": standard(1.1, 4.4, 0.55),
  "o4-mini": standard(1.1, 4.4, 0.275),
  "gemini-3.1-pro": standard(2, 12, 0.2),
  "gemini-3-pro": standard(2, 12, 0.2),
  "gemini-3-flash": standard(0.5, 3, 0.05),
  "gemini-2.5-pro": standard(1.25, 10, 0.125),
  "gemini-2.5-flash-lite": standard(0.1, 0.4, 0.01),
  "gemini-2.5-flash": standard(0.3, 2.5, 0.03),
  "gemini-2.0-flash": standard(0.1, 0.4, 0.025),
  "grok-4.7": standard(2, 6, 0.5),
  "grok-4.6": standard(2, 6, 0.5),
  "grok-4.5": standard(2, 6, 0.3),
  "grok-4-fast": standard(0.2, 0.5, 0.05),
  "grok-4": standard(3, 15, 0.75),
  "grok-3-mini": standard(0.3, 0.5, 0.075),
  "grok-3": standard(3, 15, 0.75),
  "grok-code-fast": standard(0.2, 1.5, 0.02),
  "deepseek-reasoner": standard(0.55, 2.19, 0.14),
  "deepseek-r1": standard(0.55, 2.19, 0.14),
  "deepseek-chat": standard(0.27, 1.1, 0.07),
  "deepseek-v3": standard(0.27, 1.1, 0.07),
};

const MODEL_PREFIX_RE =
  /^(?:(?:anthropic|openai|google|x-ai|xai|deepseek|qwen|moonshotai|mistralai|minimax|z-ai|xiaomi|openrouter|antigravity|models|opencode|opencode-go)[/.:]|(?:claude|codex|grok|cursor|pi|omp|hermes|fx):)/;

/**
 * Claude Code's family aliases as recorded turns store them (`claude:opus`).
 * shortcut: priced as the family's current model; date the entries when a family's price changes.
 */
const CLAUDE_ALIASES: Record<string, string> = {
  opus: "claude-opus-5-6",
  sonnet: "claude-sonnet-5-6",
  haiku: "claude-haiku-5-5",
  fable: "claude-fable-5-2",
};

const CLAUDE_ALIAS_RE = /^(opus|sonnet|haiku|fable)(?:-(\d[\w.-]*))?(?:\[[^\]]*\])?$/;

export function normalizeModelId(model: string): string {
  let id = model.trim().toLowerCase();
  while (MODEL_PREFIX_RE.test(id)) {
    id = id.replace(MODEL_PREFIX_RE, "");
  }
  const alias = CLAUDE_ALIAS_RE.exec(id);
  if (!alias) return id;
  return alias[2]
    ? `claude-${alias[1]}-${alias[2].replace(/\./g, "-")}`
    : CLAUDE_ALIASES[alias[1]!]!;
}

/**
 * One id for a model that turns run in the app (`claude:opus`) and the provider's own records
 * (`claude-opus-5-6`) name differently. A vendor prefix (`opencode/…`) stays: it is another channel.
 */
export function usageModelId(model: string): string {
  const id = model
    .trim()
    .replace(/^(?:claude|codex|grok|antigravity|opencode|cursor|pi|omp|hermes|fx):/i, "");
  return CLAUDE_ALIAS_RE.test(id.toLowerCase()) ? normalizeModelId(id) : id;
}

/** Length of `key` when it names `id` or a dated/suffixed variant of it. */
function prefixMatch(id: string, key: string): number {
  return id === key || (id.startsWith(key) && /[-@]/.test(id[key.length])) ? key.length : -1;
}

function bestRate(id: string, table: Record<string, Rate>): { rate: Rate; length: number } | null {
  let best: { rate: Rate; length: number } | null = null;
  for (const [key, rate] of Object.entries(table)) {
    const length = prefixMatch(id, key);
    if (length > (best?.length ?? -1)) best = { rate, length };
  }
  return best;
}

// Standard text API equivalents, USD per million. Use the usage bucket's
// Unix time so price changes don't revalue historical turns or cache savings.
// https://aistudio.google.com/docs/pricing and https://aistudio.google.com/docs/changelog
const carbonStandard = Date.UTC(2026, 11, 1) / 1000;
const flashStandard = Date.UTC(2027, 0, 1) / 1000;
const geminiWritePremium = Date.UTC(2027, 0, 12) / 1000;
const geminiModel =
  /^gemini-(?:(4-(?:carbon|argon|neon|hydrogen)|3\.8-flash)(?:-(?:minimal|low|medium|high|xhigh|extra|n|tiered|control))?|pro-orchestrator-(neon))$/;

function geminiRate(id: string, slot: number): Rate | null {
  // Antigravity records its agent mode as `gemini-pro-orchestrator-neon`: Gemini 4 Neon.
  const match = geminiModel.exec(id);
  const family = match?.[1] ?? (match?.[2] ? "4-neon" : undefined);
  if (!family) return null;
  if (family === "3.8-flash")
    return slot < flashStandard
      ? { input: 0.75, output: 3.75, cacheRead: 0.075 }
      : { input: 1.5, output: 7.5, cacheRead: 0.15 };
  const input =
    family === "4-hydrogen" ? 1.5 : family === "4-neon" ? 3 : slot < carbonStandard ? 2 : 4;
  const write = slot >= geminiWritePremium ? input * 1.25 : input;
  return {
    input,
    output: input * 5,
    cacheRead: input / 20,
    cacheWrite5m: write,
    cacheWrite1h: write,
  };
}

const FREE_RATE: Rate = { input: 0, output: 0, cacheRead: 0 };
/** OpenCode sells these under their own `-free` ids; the paid sibling's list price is not theirs. */
const isFreeModel = (id: string) => id.endsWith("-free");

/** Built-in rate for a model id such as `claude-sonnet-4-5-20250929` or `gpt-5.5-codex`. */
export function usageRate(model: string, slot?: number): Rate | null {
  const id = normalizeModelId(model);
  if (isFreeModel(id)) return FREE_RATE;
  // Model routing uses the timeless price table. Apply dated rates to usage only.
  return (slot === undefined ? null : geminiRate(id, slot)) ?? bestRate(id, RATES)?.rate ?? null;
}

/** Looks up the rate for a model id as it appears in the session logs. */
export type UsagePricing = (model: string, slot?: number) => Rate | null;

/** One model's list price in dollars per token, from OpenRouter. */
export type ModelPrice = {
  id: string;
  input: number;
  output: number;
  cacheRead?: number | null;
  cacheWrite?: number | null;
  cacheWrite1h?: number | null;
};

/**
 * Prices from OpenRouter where it lists the model, the built-in table
 * otherwise. The more specific match wins, so a dated Claude id is not
 * priced as its family when only the built-in table knows the exact model.
 */
export function createUsagePricing(models: ModelPrice[] = []): UsagePricing {
  const remote: Record<string, Rate> = {};
  for (const model of models) {
    if (!OPENROUTER_PRICE_PREFIXES.some((prefix) => model.id.startsWith(prefix))) continue;
    const perMillion = (value: number) => value * 1_000_000;
    const input = perMillion(model.input);
    if (model.id.startsWith("anthropic/")) {
      // Claude Code logs dashed ids (claude-opus-5-5); OpenRouter uses dots.
      remote[normalizeModelId(model.id).replace(/\./g, "-")] = {
        input,
        output: perMillion(model.output),
        cacheRead: model.cacheRead != null ? perMillion(model.cacheRead) : input * 0.1,
        cacheWrite5m: model.cacheWrite != null ? perMillion(model.cacheWrite) : input * 1.25,
        cacheWrite1h: model.cacheWrite1h != null ? perMillion(model.cacheWrite1h) : input * 2,
      };
    } else {
      const id = normalizeModelId(model.id);
      remote[id] = {
        input,
        output: perMillion(model.output),
        // Without a listed cache price, keep the built-in discount for this
        // model rather than billing cache reads as full input.
        cacheRead:
          model.cacheRead != null
            ? perMillion(model.cacheRead)
            : (usageRate(id)?.cacheRead ?? input),
        ...(model.cacheWrite != null ? { cacheWrite5m: perMillion(model.cacheWrite) } : {}),
        ...(model.cacheWrite1h != null ? { cacheWrite1h: perMillion(model.cacheWrite1h) } : {}),
      };
    }
  }
  // Rates are fixed for this price list. Cache misses too, but bound arbitrary log model IDs.
  const rates = new Map<string, Rate | null>();
  return (model, slot) => {
    const cached = rates.get(model);
    if (cached !== undefined) return cached;
    const id = normalizeModelId(model);
    if (isFreeModel(id)) return FREE_RATE;
    const dated = geminiRate(id, slot ?? Date.now() / 1000);
    if (dated) return dated;
    const fromRemote = bestRate(id, remote);
    const builtIn = bestRate(id, RATES);
    const rate =
      fromRemote && (!builtIn || fromRemote.length >= builtIn.length)
        ? fromRemote.rate
        : (builtIn?.rate ?? null);
    if (rates.size >= 1024) rates.clear();
    rates.set(model, rate);
    return rate;
  };
}

export function rowTokens(row: UsageRow): number {
  return rowInput(row) + row.output;
}

/** Every input token, cached or not. */
export function rowInput(row: UsageRow): number {
  return row.input + row.cacheRead + row.cacheWrite5m + row.cacheWrite1h;
}

/** Estimated cost in dollars, or null when the model has no known rate. */
export function rowCost(row: UsageRow, pricing: UsagePricing = usageRate): number | null {
  const rate = pricing(row.model, row.slot);
  if (!rate) return null;
  return (
    (row.input * rate.input +
      row.cacheRead * rate.cacheRead +
      row.cacheWrite5m * (rate.cacheWrite5m ?? rate.input) +
      row.cacheWrite1h * (rate.cacheWrite1h ?? rate.input) +
      row.output * rate.output) /
    1_000_000
  );
}
