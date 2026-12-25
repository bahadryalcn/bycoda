import { z } from "zod";

export const WEB_RESEARCH_QUERY_MAX_CHARS = 400;
export const WEB_RESEARCH_URL_MAX_CHARS = 2048;
export const WEB_RESEARCH_DEFAULT_MAX_RESULTS = 3;
export const WEB_RESEARCH_MAX_RESULTS = 10;
export const WEB_RESEARCH_DEFAULT_READ_MAX_CHARS = 8_000;
export const WEB_RESEARCH_MIN_READ_MAX_CHARS = 200;
export const WEB_RESEARCH_MAX_READ_MAX_CHARS = 20_000;

export const WEB_SEARCH_RECENCIES = ["day", "week", "month", "year"] as const;
export type WebSearchRecency = (typeof WEB_SEARCH_RECENCIES)[number];
export const WebSearchRecencySchema = z.enum(WEB_SEARCH_RECENCIES);

export const WEB_SEARCH_PROVIDERS = ["openai", "xai"] as const;
export type WebSearchProvider = (typeof WEB_SEARCH_PROVIDERS)[number];
export const WebSearchProviderSchema = z.enum(WEB_SEARCH_PROVIDERS);

export const WEB_SEARCH_FAILURE_CODES = [
  "not_signed_in",
  "sign_in_expired",
  "missing_permission",
  "auth_rejected",
  "quota",
  "rate_limited",
  "timeout",
  "network",
  "refusal",
  "malformed",
  "http_error",
] as const;
export type WebSearchFailureCode = (typeof WEB_SEARCH_FAILURE_CODES)[number];
export const WebSearchFailureCodeSchema = z.enum(WEB_SEARCH_FAILURE_CODES);

export const WebSearchProviderFailureSchema = z.strictObject({
  provider: WebSearchProviderSchema,
  code: WebSearchFailureCodeSchema,
  message: z.string().min(1).max(300),
});
export type WebSearchProviderFailure = z.infer<typeof WebSearchProviderFailureSchema>;

const LanguageTagSchema = z
  .string()
  .trim()
  .min(2)
  .max(32)
  .regex(
    /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/,
    "Expected a BCP-47 language tag such as en or en-US.",
  );

export const WebSearchInputSchema = z.strictObject({
  query: z.string().trim().min(1).max(WEB_RESEARCH_QUERY_MAX_CHARS),
  language: LanguageTagSchema.optional(),
  recency: WebSearchRecencySchema.optional(),
  maxResults: z.number().int().min(1).max(WEB_RESEARCH_MAX_RESULTS).optional(),
});
export type WebSearchInput = z.infer<typeof WebSearchInputSchema>;

export const WebSearchCostSchema = z.strictObject({
  provider: WebSearchProviderSchema,
  model: z.string().min(1).max(120),
  inputTokens: z.number().int().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
  totalTokens: z.number().int().nonnegative().optional(),
  searchCalls: z.number().int().nonnegative().optional(),
  costUsd: z.number().nonnegative().optional(),
  costTicks: z.number().int().nonnegative().optional(),
});
export type WebSearchCost = z.infer<typeof WebSearchCostSchema>;

export const WebSearchResultItemSchema = z.strictObject({
  title: z.string().min(1).max(300),
  url: z.string().min(1).max(WEB_RESEARCH_URL_MAX_CHARS),
  snippet: z.string().max(600),
  date: z.string().min(1).max(64).optional(),
});
export type WebSearchResultItem = z.infer<typeof WebSearchResultItemSchema>;

export const WebSearchResponseSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("ok"),
    source: WebSearchProviderSchema,
    model: z.string().min(1).max(120),
    summary: z.string().max(1_500).optional(),
    results: z.array(WebSearchResultItemSchema).max(WEB_RESEARCH_MAX_RESULTS),
    cost: WebSearchCostSchema.optional(),
    fallbackFrom: WebSearchProviderSchema.optional(),
    untrustedData: z.literal(true),
  }),
  z.strictObject({
    status: z.literal("not_configured"),
    message: z.string().min(1).max(600),
    missingProviders: z.array(WebSearchProviderSchema).min(1).max(2),
    results: z.array(WebSearchResultItemSchema).max(0),
  }),
]);
export type WebSearchResponse = z.infer<typeof WebSearchResponseSchema>;

export const WebReadInputSchema = z.strictObject({
  url: z.string().trim().min(1).max(WEB_RESEARCH_URL_MAX_CHARS),
  maxChars: z
    .number()
    .int()
    .min(WEB_RESEARCH_MIN_READ_MAX_CHARS)
    .max(WEB_RESEARCH_MAX_READ_MAX_CHARS)
    .optional(),
});
export type WebReadInput = z.infer<typeof WebReadInputSchema>;

export const WebReadResponseSchema = z.strictObject({
  url: z.string().min(1).max(WEB_RESEARCH_URL_MAX_CHARS),
  finalUrl: z.string().min(1).max(WEB_RESEARCH_URL_MAX_CHARS),
  title: z.string().max(300),
  text: z.string().max(WEB_RESEARCH_MAX_READ_MAX_CHARS),
  truncated: z.boolean(),
  contentType: z.string().min(1).max(120),
  bytesRead: z.number().int().nonnegative(),
  untrustedData: z.literal(true),
});
export type WebReadResponse = z.infer<typeof WebReadResponseSchema>;

/** Read-only provider usability state for Settings; never exposes credentials. */
export const WebResearchStatusResultSchema = z.strictObject({
  providers: z.strictObject({
    openai: z.boolean(),
    xai: z.boolean(),
  }),
  configured: z.boolean(),
  order: z.tuple([z.literal("openai"), z.literal("xai")]),
  issues: z
    .strictObject({
      openai: WebSearchFailureCodeSchema.optional(),
      xai: WebSearchFailureCodeSchema.optional(),
    })
    .optional(),
});
export type WebResearchStatusResult = z.infer<typeof WebResearchStatusResultSchema>;

export const WEB_RESEARCH_RPC_SCHEMAS = {
  "webResearch.status": {
    params: z.strictObject({}),
    result: WebResearchStatusResultSchema,
  },
} as const;
