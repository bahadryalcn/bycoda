import { describe, expect, it } from "vitest";
import { isImageOnlyMarkdownBlock, mergeConsecutiveImageBlocks } from "./markdownImageGallery";

describe("markdownImageGallery", () => {
  it("recognizes blocks that contain only Markdown images", () => {
    expect(isImageOnlyMarkdownBlock("![Mavi kıvrımlar](C:/Windows/Web/Wallpaper/img14.jpg)")).toBe(
      true,
    );
    expect(
      isImageOnlyMarkdownBlock("![One](https://example.com/a.png) ![Two](<C:/My Pictures/b.jpg>)"),
    ).toBe(true);
    expect(isImageOnlyMarkdownBlock("Intro text\n![One](C:/Windows/Web/Wallpaper/img14.jpg)")).toBe(
      false,
    );
    expect(isImageOnlyMarkdownBlock("[Link](C:/Windows/Web/Wallpaper/img14.jpg)")).toBe(false);
    expect(isImageOnlyMarkdownBlock("")).toBe(false);
  });

  it("merges consecutive image-only blocks while preserving surrounding prose", () => {
    const blocks = [
      "Beş farklı görsel seçtim.\n\n",
      "![Mavi kıvrımlar](C:/Windows/Web/Wallpaper/Spotlight/img14.jpg)\n\n",
      "![Mor ışık halkası](C:/Windows/Web/Wallpaper/ThemeA/img20.jpg)\n\n",
      "![Renkli cam formlar](C:/Windows/Web/Wallpaper/ThemeB/img24.jpg)\n\n",
      "Sonuç açıklaması.",
    ];
    expect(mergeConsecutiveImageBlocks(blocks)).toEqual([
      "Beş farklı görsel seçtim.\n\n",
      [
        "![Mavi kıvrımlar](C:/Windows/Web/Wallpaper/Spotlight/img14.jpg)",
        "![Mor ışık halkası](C:/Windows/Web/Wallpaper/ThemeA/img20.jpg)",
        "![Renkli cam formlar](C:/Windows/Web/Wallpaper/ThemeB/img24.jpg)",
      ].join("\n"),
      "Sonuç açıklaması.",
    ]);
  });
});
