import { z } from "zod";
import {
  ProviderOperationCancelArgsSchema,
  ProviderOperationPollArgsSchema,
  ProviderOperationStartArgsSchema,
  type ProviderOperationPoll,
} from "./provider-operation";

/**
 * Provider CLI management the desktop used to run through local Tauri `harness_*` commands.
 * The Host runs each one: the client names a provider and a fixed operation plus bounded
 * parameters, never an executable, argv or an arbitrary path. Owner only.
 */
export const HARNESS_COMMAND_METHOD = "harness.command";
export const HARNESS_COMMAND_CAPABILITY = "harness.command.v1";

/** Providers with a CLI binary the Host resolves (the configured ACP agents are separate). */
export const HARNESS_BINARY_PROVIDERS = [
  "codex",
  "claude",
  "cursor",
  "grok",
  "opencode",
  "pi",
  "omp",
  "fx",
  "hermes",
  "antigravity",
] as const;
export const HarnessBinaryProviderSchema = z.enum(HARNESS_BINARY_PROVIDERS);
export type HarnessBinaryProvider = z.infer<typeof HarnessBinaryProviderSchema>;

/** Providers with a release feed and a self-updater. */
export const HARNESS_UPDATABLE_PROVIDERS = [
  "claude",
  "codex",
  "cursor",
  "grok",
  "opencode",
  "pi",
  "omp",
  "fx",
] as const;
export const HarnessUpdatableProviderSchema = z.enum(HARNESS_UPDATABLE_PROVIDERS);
export type HarnessUpdatableProvider = z.infer<typeof HarnessUpdatableProviderSchema>;

const BinaryPathSchema = z.string().min(1).max(4096);
const PathSchema = z.string().min(1).max(4096);
const VersionSchema = z.string().min(1).max(128);
const NoArgsSchema = z.strictObject({});
const AccountIdSchema = z.string().min(1).max(256);

const ProviderSessionIdSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

/** `~` paths are expanded by the Host; everything else must be absolute. */
const ClaudeWorkflowCwdSchema = z.string().min(1).max(4096);

export const HarnessCommandParamsSchema = z.discriminatedUnion("command", [
  /** `harness_resolve_<provider>` / `harness_resolve_configured`. Rejects when the CLI is absent. */
  z.strictObject({
    command: z.literal("binary.resolve"),
    args: z.strictObject({
      provider: HarnessBinaryProviderSchema,
      binaryPath: BinaryPathSchema.optional(),
    }),
  }),
  /** `inspectHarnessBinary`: resolve, then run `--version`. Never rejects for a bad CLI. */
  z.strictObject({
    command: z.literal("binary.inspect"),
    args: z.strictObject({
      provider: HarnessBinaryProviderSchema,
      binaryPath: BinaryPathSchema.optional(),
    }),
  }),
  /** The Host's saved overrides and the ones its running providers use. */
  z.strictObject({ command: z.literal("binary.paths.read"), args: NoArgsSchema }),
  /** Validates and saves one override; it applies to running providers after a Host restart. */
  z.strictObject({
    command: z.literal("binary.paths.save"),
    args: z.strictObject({
      provider: HarnessBinaryProviderSchema,
      path: BinaryPathSchema.nullable(),
    }),
  }),
  /** `harness_auth_status`. */
  z.strictObject({
    command: z.literal("auth.status"),
    args: z.strictObject({
      provider: z.enum(["claude", "codex"]),
      accountId: AccountIdSchema.optional(),
    }),
  }),
  /**
   * `provider_account_remove`: deletes a named profile's directory, or (default profile, or
   * `credentialsOnly`) runs the provider CLI's own sign-out inside that profile. A linked
   * terminal profile is only disconnected. Resolves with `null` (`void`).
   */
  z.strictObject({
    command: z.literal("account.credentials.remove"),
    args: z.strictObject({
      provider: z.enum(["claude", "codex", "grok", "antigravity"]),
      accountId: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),
      credentialsOnly: z.boolean().optional(),
    }),
  }),
  /** `harness_update_check_claim`: true once per Host process. */
  z.strictObject({ command: z.literal("update.claimLaunchCheck"), args: NoArgsSchema }),
  /** `harness_latest_version`. */
  z.strictObject({
    command: z.literal("update.latestVersion"),
    args: z.strictObject({
      provider: HarnessUpdatableProviderSchema,
      installedVersion: VersionSchema.optional(),
    }),
  }),
  /** `harness_update`: runs the provider's own updater on the Host's resolved binary. */
  z.strictObject({
    command: z.literal("update.run"),
    args: z.strictObject({
      provider: HarnessUpdatableProviderSchema,
      targetVersion: VersionSchema.optional(),
    }),
  }),
  /** `harness_update_cancel`. */
  z.strictObject({
    command: z.literal("update.cancel"),
    args: z.strictObject({ provider: HarnessUpdatableProviderSchema }),
  }),
  /** `harness_claude_workflow_resolve`. */
  z.strictObject({
    command: z.literal("claude.workflow.resolve"),
    args: z.strictObject({
      cwd: ClaudeWorkflowCwdSchema,
      providerAccountId: AccountIdSchema.optional(),
      callId: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/),
      providerSessionId: ProviderSessionIdSchema.optional(),
    }),
  }),
  /** `harness_claude_workflow_artifacts`. */
  z.strictObject({
    command: z.literal("claude.workflow.artifacts"),
    args: z.strictObject({
      cwd: ClaudeWorkflowCwdSchema,
      providerAccountId: AccountIdSchema.optional(),
      providerSessionId: ProviderSessionIdSchema,
      runId: z.string().regex(/^wf_[A-Za-z0-9_-]{1,80}$/),
    }),
  }),
  /** `harness_read_task_output`: the tail of a Claude background task's output file. */
  z.strictObject({
    command: z.literal("claude.taskOutput.read"),
    args: z.strictObject({
      path: PathSchema,
      taskId: z.string().regex(/^[a-zA-Z0-9_-]{1,200}$/),
    }),
  }),
  /**
   * `harness_read_text_file`, limited to provider-owned locations: the Claude config folder
   * (CLAUDE_CONFIG_DIR or ~/.claude), ~/.hermes, and Bycoda's private Antigravity text workspaces.
   */
  z.strictObject({
    command: z.literal("file.readProviderText"),
    args: z.strictObject({ path: PathSchema }),
  }),
  /**
   * Provider work that outlasts one RPC (sign-in, catalog probes, quota reads, one-shot text
   * prompts): `start` names one fixed operation and answers its id, `poll` waits up to
   * `PROVIDER_OPERATION_POLL_MAX_MS` for progress or the outcome, `cancel` stops the provider
   * child. A job nobody polls is cancelled by the Host.
   */
  z.strictObject({
    command: z.literal("provider.start"),
    args: ProviderOperationStartArgsSchema,
  }),
  z.strictObject({ command: z.literal("provider.poll"), args: ProviderOperationPollArgsSchema }),
  z.strictObject({
    command: z.literal("provider.cancel"),
    args: ProviderOperationCancelArgsSchema,
  }),
]);
export type HarnessCommandParams = z.infer<typeof HarnessCommandParamsSchema>;
export type HarnessCommandName = HarnessCommandParams["command"];

export type HarnessResolvedBinary = {
  path: string;
  /** Antigravity only. */
  args?: string[];
  transport?: "acp" | "stream-json";
};
export type HarnessBinaryInspection = { path: string; version?: string; error?: string };
export type HarnessBinaryPaths = Partial<Record<HarnessBinaryProvider, string>>;
export type HarnessBinaryPathsResult = { saved: HarnessBinaryPaths; active: HarnessBinaryPaths };
export type HarnessAuthStatus = "signedIn" | "signedOut" | "unknown";
export type HarnessUpdateRunResult = { detail: string };
export type HarnessClaudeWorkflowResolution = {
  providerSessionId: string;
  runId: string;
  status?: "completed" | "failed" | "stopped";
};
export type HarnessClaudeWorkflowArtifact = {
  agentId: string;
  metadata: string;
  transcript: string;
};
export type HarnessTaskOutput = { text: string; truncated: boolean };

/** Result per command; the RPC result is the value itself. */
export type HarnessCommandResults = {
  "binary.resolve": HarnessResolvedBinary;
  "binary.inspect": HarnessBinaryInspection;
  "binary.paths.read": HarnessBinaryPathsResult;
  "binary.paths.save": HarnessBinaryPathsResult;
  "auth.status": HarnessAuthStatus;
  "account.credentials.remove": null;
  "update.claimLaunchCheck": boolean;
  "update.latestVersion": string;
  "update.run": HarnessUpdateRunResult;
  "update.cancel": boolean;
  "claude.workflow.resolve": HarnessClaudeWorkflowResolution | null;
  "claude.workflow.artifacts": HarnessClaudeWorkflowArtifact[];
  "claude.taskOutput.read": HarnessTaskOutput;
  "file.readProviderText": string;
  "provider.start": { id: string };
  "provider.poll": ProviderOperationPoll;
  "provider.cancel": boolean;
};
