import { BYWIRE_LABEL } from "../../../shared/model/bycoda-tool-guidance";
import { consumeDelegationCommand } from "./delegationCommands";
import type { HarnessId } from "./session";
import { consumeWorkCommand } from "./workCommands";
import {
  MCP_PROVIDER_LABELS,
  type McpConnection,
  type McpHubServer,
} from "../../settings/public/mcp";

export type HubMcpChoice = Omit<McpConnection, "provider"> & {
  provider: "hub";
  label: string;
};
export type McpChoice = McpConnection | HubMcpChoice;

export function hubMcpChoices(
  inventory: readonly McpHubServer[],
  native: readonly McpConnection[],
  harness: HarnessId,
): HubMcpChoice[] {
  return inventory.flatMap((server) => {
    if (server.gatewayClient) return [];
    // The provider row remains the native choice for this provider. Other
    // providers can refer to the canonical Host name through the conversation gateway.
    if (
      !server.connectionScope &&
      server.aliases.some(
        (alias) =>
          alias.provider === harness &&
          native.some((row) => row.provider === harness && row.name === alias.name),
      )
    )
      return [];
    return [
      {
        provider: "hub",
        name: server.name,
        label:
          server.managed?.name ??
          (server.connectionScope ? server.name : (server.aliases[0]?.name ?? server.name)),
        scope:
          server.connectionScope ??
          server.managed?.scope ??
          (server.source.endsWith("-project") ? "project" : "user"),
        configPath: "",
        transport: server.kind,
        enabled: (server.managed ?? server.imported)?.enabled,
      },
    ];
  });
}

export type McpPickerServer = McpChoice & {
  availability: "available" | "authentication" | "unavailable";
  detail: string;
};

export type McpTag = { server: McpChoice; token: string };

export function newMcpTag(server: McpChoice, existing: McpTag[]): McpTag {
  const used = new Set(existing.map((tag) => tag.token));
  const base = `@mcp/${server.provider === "hub" ? server.label : server.name}`;
  const candidates = [
    base,
    `@mcp/${server.provider}/${server.name}`,
    `@mcp/${server.provider}/${server.scope}/${server.name}`,
  ];
  let token = candidates.find((candidate) => !used.has(candidate));
  if (!token) {
    let suffix = 2;
    while (used.has(`${candidates[2]}-${suffix}`)) suffix += 1;
    token = `${candidates[2]}-${suffix}`;
  }
  return { server, token };
}

export function mcpTagParts(text: string, tags: McpTag[]): { text: string; tag?: McpTag }[] {
  if (!text || tags.length === 0) return text ? [{ text }] : [];
  const parts: { text: string; tag?: McpTag }[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    let hit: { start: number; tag: McpTag } | undefined;
    for (const tag of tags) {
      let start = text.indexOf(tag.token, cursor);
      while (start >= 0) {
        const end = start + tag.token.length;
        const before = start === 0 || /[\s([{]/.test(text[start - 1]);
        const after = end === text.length || /[\s)\]}.!?;,]/.test(text[end]);
        if (before && after) break;
        start = text.indexOf(tag.token, start + 1);
      }
      if (
        start >= 0 &&
        (!hit ||
          start < hit.start ||
          (start === hit.start && tag.token.length > hit.tag.token.length))
      ) {
        hit = { start, tag };
      }
    }
    if (!hit) break;
    if (hit.start > cursor) parts.push({ text: text.slice(cursor, hit.start) });
    parts.push({ text: hit.tag.token, tag: hit.tag });
    cursor = hit.start + hit.tag.token.length;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor) });
  return parts;
}

export function taggedMcpServers(text: string, tags: McpTag[]): McpChoice[] {
  const present = new Set(
    mcpTagParts(text, tags).flatMap((part) => (part.tag ? [part.tag.token] : [])),
  );
  return tags.filter((tag) => present.has(tag.token)).map((tag) => tag.server);
}

export function mcpPickerServers(
  connections: McpChoice[],
  harness: HarnessId,
  claudeStatus: ReadonlyMap<string, string>,
  query: string,
): McpPickerServer[] {
  const search = query.trim().toLowerCase();
  const priority = { available: 0, authentication: 1, unavailable: 2 };
  return connections
    .filter((server) =>
      `${server.name} ${server.provider === "hub" ? `${server.label} ${BYWIRE_LABEL}` : MCP_PROVIDER_LABELS[server.provider]} ${server.scope}`
        .toLowerCase()
        .includes(search),
    )
    .map((server) => {
      const status = server.provider === "claude" ? claudeStatus.get(server.name) : undefined;
      const matches = server.provider === "hub" || server.provider === harness;
      const disabled = server.enabled === false;
      const authentication =
        matches && status != null && /auth|sign.?in|log.?in|unauthorized/i.test(status);
      const failed =
        matches && status != null && /failed|error|offline|unreachable|disconnected/i.test(status);
      return {
        ...server,
        availability:
          !matches || disabled || failed
            ? ("unavailable" as const)
            : authentication
              ? ("authentication" as const)
              : ("available" as const),
        detail: !matches
          ? "Different provider"
          : disabled
            ? "Disabled in provider configuration"
            : failed
              ? "Connection unavailable"
              : server.provider === "hub"
                ? BYWIRE_LABEL
                : "Configured for this provider",
      };
    })
    .sort(
      (a, b) =>
        priority[a.availability] - priority[b.availability] ||
        a.name.localeCompare(b.name) ||
        a.provider.localeCompare(b.provider),
    );
}

/** Names the tagged servers. A leading work command keeps its place, or it would go out as text. */
export function mcpContextText(servers: McpChoice[], text: string): string {
  if (servers.length === 0) return text;
  const command = consumeWorkCommand(text) ?? consumeDelegationCommand(text);
  // No turn reads these two, and a task keeps the owner's words unchanged.
  if (command?.name === "task" || command?.name === "automation") return text;
  const names = servers
    .map(
      (server) =>
        `${JSON.stringify(server.name)} (${server.provider === "hub" ? "bycoda Host MCP gateway" : server.provider})`,
    )
    .join(", ");
  const note = `MCP context: Use the configured server${servers.length === 1 ? "" : "s"} ${names} when relevant to this request.`;
  // A command without a request stays without one, so it is still refused.
  if (command) return command.request ? `${text}\n\n${note}` : text;
  return `${note}\n\n${text}`;
}
