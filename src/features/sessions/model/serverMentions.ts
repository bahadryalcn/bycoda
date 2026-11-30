import { invoke } from "@tauri-apps/api/core";
import type { RankedFile } from "../../files";
import { fuzzyMatch } from "../../../shared/lib/fuzzy";
import { withTimeout } from "../../../shared/lib/withTimeout";
import { SERVER_ID_PATTERN } from "./serverMentionIds";

type InventoryEntry = { id: string; name: string; kind: string };
type ServerMention = { token: string; hint: boolean };
type ServerMentionRow = RankedFile & { server: ServerMention };
const aliases = ["srv", "server"];

export function serverMentionOf(file: { path: string }): ServerMention | undefined {
  return (file as Partial<ServerMentionRow>).server;
}

export function parseServerMentionQuery(query: string) {
  const match = /^(srv|server):(.*)$/i.exec(query);
  return match ? { alias: match[1]!.toLowerCase(), needle: match[2]! } : null;
}

export function serverMentionAliasHint(query: string) {
  return aliases.find((value) => value.startsWith(query.toLowerCase()));
}

export function serverMentionRows(query: string, inventory: readonly InventoryEntry[]) {
  const servers = inventory.filter(({ kind, id }) => kind === "ssh" && SERVER_ID_PATTERN.test(id));
  const scoped = parseServerMentionQuery(query);
  if (!servers.length) return [];
  if (!scoped) {
    const alias = serverMentionAliasHint(query);
    return alias
      ? [serverMentionRow("Servers", "server-mention-hint", `${alias}:`, [], 0, true)]
      : [];
  }
  return servers
    .flatMap(({ id, name }) => {
      const match = fuzzyMatch(scoped.needle, name);
      if (!match && !id.toLowerCase().includes(scoped.needle.toLowerCase())) return [];
      return [
        serverMentionRow(
          name,
          `server-mention/${id}`,
          `${scoped.alias}:${id}`,
          match?.positions ?? [],
          match?.score ?? 0,
          false,
        ),
      ];
    })
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, 10);
}

function serverMentionRow(
  name: string,
  path: string,
  token: string,
  positions: number[],
  score: number,
  hint: boolean,
): ServerMentionRow {
  return { name, path, relative: token, score, positions, server: { token, hint } };
}

/** Only the picker display name and stable identity leave the native inventory response. */
export async function loadServerMentionInventory(): Promise<InventoryEntry[]> {
  const records = await withTimeout(
    invoke<InventoryEntry[]>("server_inventory_list"),
    1500,
    "Saved servers",
  );
  return records.map(({ id, name, kind }) => ({ id, name, kind }));
}
