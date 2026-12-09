import { expect, it } from "vitest";
import { formatPublication } from "./publication";
import type { InventoryDefinition } from "./inventory";

const def = (
  name: string,
  aliases: InventoryDefinition["aliases"],
  sources = aliases.map((alias) => alias.provider),
): InventoryDefinition => ({
  name,
  source: "claude",
  sources,
  aliases,
  kind: "stdio",
  command: "server",
});

it("lists the names ACP agents load from their own configuration", () => {
  const publication = formatPublication(
    1,
    "http://127.0.0.1:4555",
    [
      {
        def: def("docs", [
          { provider: "claude", name: "docs" },
          { provider: "cursor", name: "docs" },
        ]),
        enabled: true,
        hosted: true,
        projectAccount: false,
      },
      {
        def: def("docs-2", [
          { provider: "cursor", name: "docs" },
          { provider: "grok", name: "Docs" },
        ]),
        enabled: false,
        hosted: true,
        projectAccount: false,
      },
    ],
    [],
    new Set(),
    { version: 1, mode: "always", direct: [], revision: 0 },
  );
  expect(publication.servers.map((server) => server.name)).toEqual(["docs"]);
  // A disabled connection still runs in the agent's own configuration.
  expect(publication.native).toEqual({ cursor: ["docs"], grok: ["Docs"] });
});
