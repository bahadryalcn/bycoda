import type { HarnessSessionInput } from "../../core/types";

type RuntimeMode = HarnessSessionInput["runtimeMode"];
import { nativeReadOnly } from "../../core/nativeToolLimits";

export type CodexApprovalPolicy =
  | "untrusted"
  | "on-request"
  | "never"
  | {
      granular: {
        mcp_elicitations: boolean;
        request_permissions: boolean;
        rules: boolean;
        sandbox_approval: boolean;
        skill_approval: boolean;
      };
    };

/** Codex approval / sandbox settings for thread/start and turn/start. */
export type CodexThreadConfig = {
  approvalPolicy: CodexApprovalPolicy;
  sandbox: "read-only" | "workspace-write" | "danger-full-access";
  approvalsReviewer: "user" | "auto_review";
  sandboxPolicy:
    | { type: "readOnly"; networkAccess?: boolean }
    | {
        type: "workspaceWrite";
        networkAccess?: boolean;
        writableRoots?: string[];
      }
    | { type: "dangerFullAccess" };
};

/**
 * Lets a workspace-write sandbox edit folders beyond the cwd. Read-only and
 * full-access policies need nothing: reads are not confined to the cwd.
 */
export function withWritableRoots(
  config: CodexThreadConfig,
  additionalDirs?: readonly string[],
): CodexThreadConfig {
  if (!additionalDirs?.length || config.sandboxPolicy.type !== "workspaceWrite") return config;
  return {
    ...config,
    sandboxPolicy: {
      ...config.sandboxPolicy,
      writableRoots: [...additionalDirs],
    },
  };
}

/**
 * `readOnly` and `workspaceWrite` both default to networkAccess: false, which
 * blocks loopback too. An orchestration lead or a /operator-enabled thread
 * needs the local CLI socket, so its turns enable network access.
 */
export function withNetwork(
  config: CodexThreadConfig,
  controlsAgents?: boolean,
): CodexThreadConfig {
  if (!controlsAgents || config.sandboxPolicy.type === "dangerFullAccess") return config;
  return {
    ...config,
    sandboxPolicy: { ...config.sandboxPolicy, networkAccess: true },
  };
}

/** Crew read-only member: no writes and no escalation path, whatever the run's mode. */
const READ_ONLY_CONFIG: CodexThreadConfig = {
  approvalPolicy: "never",
  sandbox: "read-only",
  approvalsReviewer: "user",
  sandboxPolicy: { type: "readOnly" },
};

/** Launch inputs every Codex thread/turn start derives its sandbox from. */
export const codexMode = (input: {
  runtimeMode: RuntimeMode;
  controlsAgents?: boolean;
  modelSettings?: Readonly<Record<string, string>>;
}) => ({
  runtimeMode: input.runtimeMode,
  controlsAgents: input.controlsAgents,
  readOnly: nativeReadOnly(input.modelSettings),
});

/** A thread whose mode is full access; a read-only crew member never has it. */
export const codexFullAccess = (mode: RuntimeMode, readOnly?: boolean) =>
  mode === "full-access" && !readOnly;

/** Replaces Codex's permissions text, which a full-access thread leaves out. */
export const codexAccessNote = (planning: boolean) =>
  planning
    ? "Read-only sandbox while planning. No approval prompts."
    : "Full access: no filesystem sandbox, network on, no approval prompts.";

export function runtimeModeToCodexConfig(
  mode: RuntimeMode,
  controlsAgents?: boolean,
  readOnly?: boolean,
): CodexThreadConfig {
  return withNetwork(readOnly ? READ_ONLY_CONFIG : baseCodexConfig(mode), controlsAgents);
}

function baseCodexConfig(mode: RuntimeMode): CodexThreadConfig {
  switch (mode) {
    case "supervised":
      return {
        approvalPolicy: "untrusted",
        sandbox: "read-only",
        approvalsReviewer: "user",
        sandboxPolicy: { type: "readOnly" },
      };
    case "auto-accept-edits":
      return {
        approvalPolicy: "on-request",
        sandbox: "workspace-write",
        approvalsReviewer: "user",
        sandboxPolicy: { type: "workspaceWrite" },
      };
    case "auto":
      return {
        approvalPolicy: "on-request",
        sandbox: "workspace-write",
        approvalsReviewer: "auto_review",
        sandboxPolicy: { type: "workspaceWrite" },
      };
    case "full-access":
      return {
        // Granular policy keeps MCP elicitations reachable without triggering Codex's
        // verbose `# Escalation Requests` prompt block that `on-request` injects.
        approvalPolicy: {
          granular: {
            mcp_elicitations: true,
            request_permissions: false,
            rules: false,
            sandbox_approval: false,
            skill_approval: false,
          },
        },
        sandbox: "danger-full-access",
        approvalsReviewer: "user",
        sandboxPolicy: { type: "dangerFullAccess" },
      };
  }
}
