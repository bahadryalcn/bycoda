import { z } from "zod";

/**
 * Provider work the desktop used to run itself (sign-in, catalog probes, quota reads, one-shot
 * text prompts). The renderer starts no provider: it names one fixed operation with bounded
 * parameters, the Host runs it with its own adapters, and the renderer polls for progress and the
 * outcome. The RPC deadline is short, so an operation is a started job, never one long call.
 */
export const PROVIDER_OPERATION_POLL_MAX_MS = 15_000;

const AccountIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const CwdSchema = z
  .string()
  .min(1)
  .max(4096)
  .refine((value) => !value.includes("\0") && !value.startsWith("remote://"), "Invalid folder");
const ModelSchema = z.string().min(1).max(200);
const ModelSettingsSchema = z
  .record(z.string().min(1).max(80), z.string().max(4_000))
  .refine((value) => Object.keys(value).length <= 64, "Too many model settings");

/** Providers whose CLI offers one browser sign-in command. */
export const PROVIDER_LOGIN_HARNESSES = [
  "claude",
  "codex",
  "cursor",
  "grok",
  "antigravity",
  "fx",
] as const;
/** Providers whose model list is probed by running their CLI (the configured ACP agents are listed by `generic_acp_list`). */
export const PROVIDER_CATALOG_HARNESSES = [
  "claude",
  "codex",
  "cursor",
  "grok",
  "opencode",
  "pi",
  "omp",
  "fx",
  "hermes",
  "antigravity",
] as const;
const TextHarnessSchema = z.enum([...PROVIDER_CATALOG_HARNESSES, "acp"] as const);

const TextRunSchema = z.strictObject({
  name: z.literal("text.run"),
  harness: TextHarnessSchema,
  cwd: CwdSchema,
  prompt: z.string().min(1).max(1_000_000),
  model: ModelSchema.optional(),
  modelSettings: ModelSettingsSchema.optional(),
  providerAccountId: AccountIdSchema.optional(),
  ephemeral: z.boolean().optional(),
  threadId: z.string().min(1).max(200).optional(),
  intent: z.enum(["default", "plan", "build", "orchestrate"]).optional(),
  noNativeTools: z.boolean().optional(),
  maxOutputTokens: z.number().int().min(1).max(200_000).optional(),
  maxOutputChars: z.number().int().min(1).max(2_000_000).optional(),
  timeoutMs: z.number().int().min(1_000).max(600_000).optional(),
  webLookup: z
    .strictObject({ domains: z.array(z.string().min(1).max(253)).min(1).max(20) })
    .optional(),
});

export const ProviderOperationSchema = z.discriminatedUnion("name", [
  /** `loginHarness`: the provider's own sign-in, with the link and device code as progress. */
  z.strictObject({
    name: z.literal("auth.login"),
    harness: z.enum(PROVIDER_LOGIN_HARNESSES),
    accountId: AccountIdSchema.optional(),
    /**
     * Set only when the owner adds or signs in to an account in the accounts UI: the Host may
     * create this account's profile folder. A conversation's sign-in never sets it.
     */
    createProfile: z.literal(true).optional(),
  }),
  /** One provider's model probe; the result is what the probe published. */
  z.strictObject({
    name: z.literal("catalog.refresh"),
    harness: z.enum(PROVIDER_CATALOG_HARNESSES),
    /** The window's default account; Claude and Codex list the models of its sign-in. */
    accountId: AccountIdSchema.optional(),
  }),
  /** Antigravity's model list without publishing it (the account settings show it first). */
  z.strictObject({
    name: z.literal("catalog.discoverAntigravity"),
    accountId: AccountIdSchema.optional(),
  }),
  /** One Codex app-server account call; the method set is fixed. */
  z.strictObject({
    name: z.literal("codex.account"),
    accountId: AccountIdSchema,
    request: z.discriminatedUnion("method", [
      z.strictObject({ method: z.literal("account/rateLimits/read") }),
      z.strictObject({ method: z.literal("account/read") }),
      z.strictObject({
        method: z.literal("account/rateLimitResetCredit/consume"),
        idempotencyKey: z.string().min(1).max(200),
        creditId: z.string().min(1).max(200).optional(),
      }),
    ]),
  }),
  z.strictObject({
    name: z.literal("antigravity.identity"),
    accountId: AccountIdSchema,
  }),
  z.strictObject({
    name: z.literal("grok.quota"),
    accountId: AccountIdSchema,
    cwd: CwdSchema.optional(),
  }),
  /** Provider-native slash commands of Pi and omp. */
  z.strictObject({
    name: z.literal("commands.discover"),
    harness: z.enum(["pi", "omp"]),
    cwd: CwdSchema,
    sessionId: z.string().min(1).max(200).optional(),
  }),
  TextRunSchema,
  z.strictObject({
    name: z.literal("text.warmup"),
    harness: TextHarnessSchema,
    cwd: CwdSchema,
    model: ModelSchema.optional(),
    modelSettings: ModelSettingsSchema.optional(),
    providerAccountId: AccountIdSchema.optional(),
  }),
  z.strictObject({
    name: z.literal("title.generate"),
    harness: TextHarnessSchema,
    sessionId: z.string().min(1).max(200),
    cwd: CwdSchema,
    message: z.string().min(1).max(100_000),
    model: ModelSchema.optional(),
    modelSettings: ModelSettingsSchema.optional(),
    providerAccountId: AccountIdSchema.optional(),
  }),
  z.strictObject({
    name: z.literal("branchName.generate"),
    harness: TextHarnessSchema,
    cwd: CwdSchema,
    message: z.string().min(1).max(100_000),
  }),
]);
export type ProviderOperation = z.infer<typeof ProviderOperationSchema>;
export type ProviderOperationName = ProviderOperation["name"];

export const ProviderOperationIdSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

export const ProviderOperationStartArgsSchema = z.strictObject({
  operation: ProviderOperationSchema,
});
export const ProviderOperationPollArgsSchema = z.strictObject({
  id: ProviderOperationIdSchema,
  /** Progress items the caller already holds; the Host drops them. */
  after: z.number().int().min(0).max(1_000_000),
  waitMs: z.number().int().min(0).max(PROVIDER_OPERATION_POLL_MAX_MS),
});
export const ProviderOperationCancelArgsSchema = z.strictObject({ id: ProviderOperationIdSchema });

/** What a failed operation keeps for the screens that branch on the error. */
export type ProviderOperationError = {
  name: string;
  message: string;
  code?: string | number;
  harness?: string;
  exitCode?: number | null;
  detail?: string;
};

export type ProviderOperationProgress =
  | { kind: "signIn"; url?: string; code?: string }
  | { kind: "event"; event: unknown }
  | { kind: "threadId"; threadId: string };

export type ProviderOperationPoll = {
  /** Progress after the requested position, and the position to ask from next. */
  progress: ProviderOperationProgress[];
  next: number;
} & (
  | { state: "running" }
  | { state: "done"; result: unknown }
  | { state: "failed"; error: ProviderOperationError }
);
