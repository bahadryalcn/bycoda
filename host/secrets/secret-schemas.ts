const ref = {
  type: "string",
  minLength: 1,
  maxLength: 100,
  pattern: "^[A-Za-z0-9_-]{1,100}$",
  description: "Opaque secretRef ID returned by secrets.request or secrets.list.",
};
const object = (properties: Record<string, unknown>, required: string[]) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

export const SECRET_TOOLS = {
  "secrets.request": object(
    {
      requestId: {
        ...ref,
        description:
          "Unique idempotency key for this secret request (1..100 letters, digits, _ or -).",
      },
      name: {
        type: "string",
        minLength: 1,
        maxLength: 80,
        description:
          "Credential identifier within the current project. Include the deployment environment or account when it matters. The Host adds the project prefix to the saved name and returns it with the reference.",
      },
      purpose: {
        type: "string",
        minLength: 1,
        maxLength: 300,
        description:
          "Short explanation shown to the owner explaining why the credential is needed.",
      },
      ttlMinutes: {
        type: "integer",
        minimum: 1,
        maximum: 1440,
        description: "Optional credential lifetime in minutes (1..1440).",
      },
      replace: {
        type: "boolean",
        description:
          "Set true to prompt the owner for a new value even when a matching secret exists.",
      },
    },
    ["requestId", "name", "purpose"],
  ),
  "secrets.materialize": object({ secretRef: ref }, ["secretRef"]),
  "secrets.run": object(
    {
      command: {
        type: "string",
        minLength: 1,
        maxLength: 8192,
        description:
          "Shell command to execute with the referenced secrets injected as environment variables.",
      },
      env: {
        type: "object",
        minProperties: 1,
        maxProperties: 8,
        propertyNames: { pattern: "^[A-Z_][A-Z0-9_]{0,63}$" },
        additionalProperties: ref,
        description:
          "Map of 1 to 8 uppercase environment variable names (^[A-Z_][A-Z0-9_]{0,63}$) to secretRef IDs returned by secrets.request.",
      },
      timeoutSeconds: {
        type: "integer",
        minimum: 1,
        maximum: 100,
        description: "Command timeout in seconds (1..100, default 60).",
      },
    },
    ["command", "env"],
  ),
  "secrets.list": object({}, []),
  "secrets.revoke": object({ secretRef: ref }, ["secretRef"]),
};
export type SecretTool = keyof typeof SECRET_TOOLS;
export const isSecretTool = (action: string): action is SecretTool =>
  Object.hasOwn(SECRET_TOOLS, action);
export function describeSecretTool(action: string): string | undefined {
  if (action === "secrets.request")
    return "Request a password, token, API key or secret from the owner via a secure in-app card. The Host prefixes the saved name with this project and returns only secretRef, name and expiry (or cancelled); reuses a matching secret unless replace=true.";
  if (action === "secrets.run")
    return "Run a command with requested project secrets injected into environment variables mapped by env ({VAR_NAME: secretRef}). Preferred over secrets.materialize because values stay out of the workspace and output is redacted.";
  if (action === "secrets.materialize")
    return "Write a requested secret to a temporary owner-only file expiring after 10 minutes for a tool that must run in your own shell. Prefer secrets.run whenever possible; never print or copy the secret value into chat.";
  if (action === "secrets.list")
    return "List metadata (secretRef, name, expiry) for saved secrets in this project without revealing any secret values. Read-only; manage or remove saved credentials in Settings > Secrets.";
  if (action === "secrets.revoke")
    return "Delete a saved project secret immediately by its secretRef so it can no longer be materialized or injected by secrets.run. Inspect secrets.list to confirm removal.";
  return undefined;
}

export type SecretRequestInput = {
  requestId: string;
  name: string;
  purpose: string;
  ttlMinutes?: number;
  replace: boolean;
};

export type SecretRunInput = {
  command: string;
  env: Record<string, string>;
  timeoutSeconds: number;
};

const REQUEST_ID = /^[A-Za-z0-9_-]{1,100}$/;
const SECRET_REF = /^[A-Za-z0-9_-]{1,100}$/;
const hasControl = (value: string) => /\p{Cc}/u.test(value);

function text(input: Record<string, unknown>, key: string, max: number): string {
  const value = input[key];
  if (typeof value !== "string" || !value.trim() || value.length > max || hasControl(value))
    throw new Error(
      `Invalid ${key}. Expected a non-blank string of 1 to ${max} characters without control characters.`,
    );
  return value;
}

export function parseSecretRequest(input: Record<string, unknown>): SecretRequestInput {
  const requestId = input.requestId;
  if (typeof requestId !== "string" || !REQUEST_ID.test(requestId))
    throw new Error(
      "Invalid requestId. Expected 1 to 100 letters, digits, underscores or hyphens (^[A-Za-z0-9_-]{1,100}$).",
    );
  const ttl = input.ttlMinutes;
  if (
    ttl !== undefined &&
    (!Number.isSafeInteger(ttl) || (ttl as number) < 1 || (ttl as number) > 1440)
  )
    throw new Error("Invalid ttlMinutes. Expected a safe integer from 1 to 1440.");
  if (input.replace !== undefined && typeof input.replace !== "boolean")
    throw new Error("Invalid replace. Expected a boolean.");
  return {
    requestId,
    name: text(input, "name", 80),
    purpose: text(input, "purpose", 300),
    ...(ttl === undefined ? {} : { ttlMinutes: ttl as number }),
    replace: input.replace === true,
  };
}

const ENV_NAME = /^[A-Z_][A-Z0-9_]{0,63}$/;

export function parseSecretRun(input: Record<string, unknown>): SecretRunInput {
  const command = input.command;
  if (
    typeof command !== "string" ||
    !command.trim() ||
    command.length > 8192 ||
    command.includes("\u0000")
  )
    throw new Error(
      "Invalid command. Expected a non-blank string of 1 to 8192 characters without NUL bytes.",
    );
  const raw = input.env;
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new Error(
      "Invalid env. Expected an object mapping 1 to 8 environment variable names to secretRef values.",
    );
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length < 1 || entries.length > 8)
    throw new Error(
      "Invalid env. Expected 1 to 8 environment variable entries mapping names to secretRef values.",
    );
  const env: Record<string, string> = {};
  for (const [name, ref] of entries) {
    if (!ENV_NAME.test(name))
      throw new Error(
        "Invalid env name. Expected an uppercase identifier matching ^[A-Z_][A-Z0-9_]{0,63}$.",
      );
    if (typeof ref !== "string" || !SECRET_REF.test(ref))
      throw new Error(
        "Invalid secretRef. Expected 1 to 100 letters, digits, underscores or hyphens (^[A-Za-z0-9_-]{1,100}$).",
      );
    env[name] = ref;
  }
  // The session RPC deadline (120 s, mcp/http/tool-calls.ts) must outlive the command and its
  // kill grace.
  const timeout = input.timeoutSeconds ?? 60;
  if (!Number.isSafeInteger(timeout) || (timeout as number) < 1 || (timeout as number) > 100)
    throw new Error("Invalid timeoutSeconds. Expected a safe integer from 1 to 100.");
  return { command, env, timeoutSeconds: timeout as number };
}

export function parseSecretRef(input: Record<string, unknown>): string {
  const value = input.secretRef;
  if (typeof value !== "string" || !SECRET_REF.test(value))
    throw new Error(
      "Invalid secretRef. Expected 1 to 100 letters, digits, underscores or hyphens (^[A-Za-z0-9_-]{1,100}$).",
    );
  return value;
}
