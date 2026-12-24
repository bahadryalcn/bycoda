import { truncateGraphemes } from "../../../src/shared/lib/text/truncate";
import type { HubPeek } from "./hub";
import { readMedia, type MediaAnalysis } from "./tool-media";
import { callResult, type CallResult } from "./tool-results";

const MAX_PRIMITIVE_SUMMARY_ITEMS = 60;

export type McpResourceSummary = {
  uri: string;
  name?: string;
  description?: string;
  mimeType?: string;
};

export type McpResourceTemplateSummary = {
  uriTemplate: string;
  name?: string;
  description?: string;
  mimeType?: string;
};

export type McpPromptArgumentSummary = {
  name: string;
  description?: string;
  required?: boolean;
};

export type McpPromptSummary = {
  name: string;
  description?: string;
  arguments?: McpPromptArgumentSummary[];
};

export type McpServerPrimitivesSummary = {
  resources?: McpResourceSummary[];
  resourceCount?: number;
  resourceTemplates?: McpResourceTemplateSummary[];
  resourceTemplateCount?: number;
  prompts?: McpPromptSummary[];
  promptCount?: number;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

export function untrustedRepoServerMessage(serverName: string): string {
  return `Repository MCP server "${serverName}" comes from a project configuration file and requires owner import in Bycoda Settings > MCP (or an interactive Bycoda session) before read-only access.`;
}

/** The part of a server name a person would say: `bycoda-huggingface-1a2b3c4d5e6f` is `huggingface`. */
export const serverNameCore = (name: string) =>
  name
    .toLowerCase()
    .replace(/^bycoda-/, "")
    .replace(/-[0-9a-f]{12}$/, "")
    .replace(/[^a-z0-9]/g, "");

/**
 * Names the server a caller meant by a short name or by its name in another project. A suggestion
 * only: resolving it silently could call a server the caller did not choose.
 */
export function similarServerHint(names: readonly string[], server: string): string {
  const core = serverNameCore(server);
  if (!core || names.includes(server)) return "";
  const similar = names.filter((name) => serverNameCore(name) === core).slice(0, 3);
  return similar.length ? ` Did you mean ${similar.map((name) => `"${name}"`).join(" or ")}?` : "";
}

export function summarizePeekPrimitives(
  peek: Pick<HubPeek, "resources" | "resourceTemplates" | "prompts"> | undefined,
): McpServerPrimitivesSummary {
  if (!peek) return {};
  const rawResources = Array.isArray(peek.resources) ? peek.resources : [];
  const resources: McpResourceSummary[] = [];
  for (const item of rawResources) {
    if (!isRecord(item) || typeof item.uri !== "string" || !item.uri || item.uri.length > 2048)
      continue;
    if (resources.length < MAX_PRIMITIVE_SUMMARY_ITEMS) {
      resources.push({
        uri: item.uri,
        ...(typeof item.name === "string" && item.name
          ? { name: truncateGraphemes(item.name, 120) }
          : {}),
        ...(typeof item.description === "string" && item.description
          ? { description: truncateGraphemes(item.description, 200) }
          : {}),
        ...(typeof item.mimeType === "string" && item.mimeType
          ? { mimeType: truncateGraphemes(item.mimeType, 120) }
          : {}),
      });
    }
  }

  const rawTemplates = Array.isArray(peek.resourceTemplates) ? peek.resourceTemplates : [];
  const resourceTemplates: McpResourceTemplateSummary[] = [];
  for (const item of rawTemplates) {
    if (
      !isRecord(item) ||
      typeof item.uriTemplate !== "string" ||
      !item.uriTemplate ||
      item.uriTemplate.length > 2048
    )
      continue;
    if (resourceTemplates.length < MAX_PRIMITIVE_SUMMARY_ITEMS) {
      resourceTemplates.push({
        uriTemplate: item.uriTemplate,
        ...(typeof item.name === "string" && item.name
          ? { name: truncateGraphemes(item.name, 120) }
          : {}),
        ...(typeof item.description === "string" && item.description
          ? { description: truncateGraphemes(item.description, 200) }
          : {}),
        ...(typeof item.mimeType === "string" && item.mimeType
          ? { mimeType: truncateGraphemes(item.mimeType, 120) }
          : {}),
      });
    }
  }

  const rawPrompts = Array.isArray(peek.prompts) ? peek.prompts : [];
  const prompts: McpPromptSummary[] = [];
  for (const item of rawPrompts) {
    if (!isRecord(item) || typeof item.name !== "string" || !item.name || item.name.length > 200)
      continue;
    if (prompts.length < MAX_PRIMITIVE_SUMMARY_ITEMS) {
      const rawArgs = Array.isArray(item.arguments) ? item.arguments : [];
      const args = rawArgs
        .filter(
          (arg): arg is Record<string, unknown> =>
            isRecord(arg) && typeof arg.name === "string" && arg.name.length > 0,
        )
        .slice(0, 32)
        .map((arg) => ({
          name: truncateGraphemes(String(arg.name), 100),
          ...(typeof arg.description === "string" && arg.description
            ? { description: truncateGraphemes(arg.description, 160) }
            : {}),
          ...(typeof arg.required === "boolean" ? { required: arg.required } : {}),
        }));
      prompts.push({
        name: item.name,
        ...(typeof item.description === "string" && item.description
          ? { description: truncateGraphemes(item.description, 200) }
          : {}),
        ...(args.length ? { arguments: args } : {}),
      });
    }
  }

  return {
    ...(resources.length ? { resources, resourceCount: rawResources.length } : {}),
    ...(resourceTemplates.length
      ? { resourceTemplates, resourceTemplateCount: rawTemplates.length }
      : {}),
    ...(prompts.length ? { prompts, promptCount: rawPrompts.length } : {}),
  };
}

export function coercePromptArguments(
  rawArgs: Record<string, unknown> | undefined,
  maxBytes: number,
): Record<string, string> {
  if (!rawArgs) return {};
  const serialized = JSON.stringify(rawArgs);
  if (Buffer.byteLength(serialized) > maxBytes) {
    throw new Error("Prompt arguments are too large.");
  }
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(rawArgs)) {
    if (value === undefined || value === null) continue;
    if (typeof value === "string") out[key] = value;
    else if (typeof value === "number" || typeof value === "boolean") out[key] = String(value);
    else out[key] = JSON.stringify(value);
  }
  return out;
}

/**
 * Normalizes an MCP `resources/read` `{ contents: [...] }` response into a standard Hub `CallResult`
 * so text, JSON objects/arrays (including V8 ByFuse plans), images, audio, and PDFs share one bounded pipeline.
 */
export async function normalizeResourceReadResult(
  reply: Record<string, any>,
  forPlan = false,
  analysis?: MediaAnalysis,
  signal?: AbortSignal,
): Promise<CallResult> {
  const contents = Array.isArray(reply.contents) ? reply.contents : [];
  const content: unknown[] = [];
  const textChunks: { text: string; mimeType?: string }[] = [];

  for (const item of contents) {
    if (!isRecord(item)) continue;
    const mimeType = typeof item.mimeType === "string" ? item.mimeType : undefined;
    if (typeof item.text === "string") {
      content.push({ type: "text", text: item.text });
      textChunks.push({ text: item.text, mimeType });
    } else if (typeof item.blob === "string") {
      content.push({
        type: "resource",
        resource: {
          ...(typeof item.uri === "string" ? { uri: item.uri } : {}),
          ...(mimeType ? { mimeType } : {}),
          blob: item.blob,
        },
      });
    }
  }

  let structuredContent: Record<string, unknown> | undefined;
  if (textChunks.length === 1) {
    const single = textChunks[0];
    const trimmed = single.text.trim();
    if (
      (single.mimeType?.toLowerCase().includes("json") ||
        trimmed.startsWith("{") ||
        trimmed.startsWith("[")) &&
      trimmed.length > 0
    ) {
      try {
        const parsed = JSON.parse(trimmed);
        if (isRecord(parsed)) {
          structuredContent = parsed;
        }
      } catch {
        // Not valid JSON; keep plain text representation.
      }
    }
  }

  const syntheticReply = {
    isError: reply.isError === true,
    ...(structuredContent ? { structuredContent } : {}),
  };
  return callResult(
    syntheticReply,
    content,
    undefined,
    forPlan,
    await readMedia(content, analysis, undefined, signal),
  );
}
