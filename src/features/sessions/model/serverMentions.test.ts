import { describe, expect, it } from "vitest";
import { findServerMentionIds } from "./serverMentionIds";
import { deleteScopedMentionAtCaret, scopedMentionParts } from "./composerMentionScopes";
import { serverMentionRows } from "./serverMentions";

describe("server mentions", () => {
  const servers = [
    {
      id: "saved-one",
      name: "Production",
      kind: "ssh",
      sshEndpoint: { host: "secret-host", identityFile: "secret-file" },
    },
    { id: "saved-two", name: "Production", kind: "ssh" },
    { id: "saved-host", name: "Production Host", kind: "host" },
  ];

  it("offers both prefixes and picks by stable ID with duplicate labels", () => {
    expect(serverMentionRows("se", servers)[0]?.relative).toBe("server:");
    expect(serverMentionRows("sr", servers)[0]?.relative).toBe("srv:");
    expect(serverMentionRows("server:prod", servers).map(({ relative }) => relative)).toEqual([
      "server:saved-one",
      "server:saved-two",
    ]);
  });

  it("deduplicates IDs and ignores code, quotes, and malformed tokens", () => {
    expect(scopedMentionParts("Check @srv:Saved_1, not `@srv:other`")).toEqual([
      { text: "Check " },
      { text: "@srv:Saved_1", kind: "server" },
      { text: ", not `@srv:other`" },
    ]);
    expect(deleteScopedMentionAtCaret("@server:saved-one ", 18, "back")?.text).toBe("");
    expect(
      findServerMentionIds(
        "@srv:saved-one; @SERVER:saved-one `@srv:other` email@srv:other\n> @srv:quote\n~~~\n@srv:code\n~~~\n@server:saved-two @srv:invalid/part",
      ),
    ).toEqual(["saved-one", "saved-two"]);
  });
});
