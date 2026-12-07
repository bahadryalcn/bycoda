import { describe, expect, it } from "vitest";
import { splitMarkdownBlocks } from "./markdownBlocks";

describe("splitMarkdownBlocks", () => {
  it("preserves frontmatter separately and keeps exact character offsets for every block", () => {
    const doc = [
      "---",
      "title: Release Notes",
      "---",
      "",
      "# Sürüm Notları",
      "",
      "İlk paragraf satırı.",
      "İkinci satır.",
      "",
      "- Madde 1",
      "- Madde 2",
      "",
      "```ts",
      "const x = 1;",
      "```",
      "",
      "> Alıntı satırı",
    ].join("\n");

    const parsed = splitMarkdownBlocks(doc);
    expect(parsed.frontmatter).toBe("title: Release Notes");
    expect(parsed.blocks).toHaveLength(5);

    for (const block of parsed.blocks) {
      expect(doc.slice(block.from, block.to)).toBe(block.raw);
    }

    expect(parsed.blocks[0].raw).toBe("# Sürüm Notları");
    expect(parsed.blocks[1].raw).toBe("İlk paragraf satırı.\nİkinci satır.");
    expect(parsed.blocks[2].raw).toBe("- Madde 1\n- Madde 2");
    expect(parsed.blocks[3].raw).toBe("```ts\nconst x = 1;\n```");
    expect(parsed.blocks[4].raw).toBe("> Alıntı satırı");
  });

  it("handles CRLF line endings cleanly", () => {
    const doc = "# Title\r\n\r\nHello world\r\n";
    const parsed = splitMarkdownBlocks(doc);
    expect(parsed.blocks).toHaveLength(2);
    expect(doc.slice(parsed.blocks[0].from, parsed.blocks[0].to)).toBe("# Title");
    expect(doc.slice(parsed.blocks[1].from, parsed.blocks[1].to)).toBe("Hello world");
  });
});
