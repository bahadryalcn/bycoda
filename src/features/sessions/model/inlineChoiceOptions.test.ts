import { describe, expect, it } from "vitest";
import { extractTrailingChoiceOptions } from "./inlineChoiceOptions";

describe("extractTrailingChoiceOptions", () => {
  it("extracts trailing bracketed choice options with recommended badge and description", () => {
    const reply = [
      "publish-update.mjs --check geçti. Nasıl ilerleyelim?",
      "",
      "- [1] (Recommended) EAS Update ile Build 11'e yayınla — app.json/versiyon değişmeden OTA çık",
      "- [2] Sürümü 0.1.2 ve build'i 12 yap (sadece yerel dosyaları güncelle, yayınlama)",
      "- [3] Sadece build numarasını 11 → 12 yap (0.1.1 kalsın, sadece yerel dosyaları güncelle)",
      "- [4] Sürümü 0.1.2 / build 12 yap ve yeni Store Build (Android + iOS) sürecini başlat",
    ].join("\n");

    const parsed = extractTrailingChoiceOptions(reply);
    expect(parsed).not.toBeNull();
    expect(parsed!.body).toBe("publish-update.mjs --check geçti. Nasıl ilerleyelim?");
    expect(parsed!.options).toHaveLength(4);
    expect(parsed!.options[0]).toEqual({
      index: "1",
      title: "EAS Update ile Build 11'e yayınla",
      description: "app.json/versiyon değişmeden OTA çık",
      recommended: true,
      insertText: "1. EAS Update ile Build 11'e yayınla",
    });
    expect(parsed!.options[1]).toEqual({
      index: "2",
      title: "Sürümü 0.1.2 ve build'i 12 yap",
      description: "sadece yerel dosyaları güncelle, yayınlama",
      recommended: false,
      insertText: "2. Sürümü 0.1.2 ve build'i 12 yap",
    });
  });

  it("ignores bracketed items inside an unclosed fenced code block", () => {
    const reply = ["```txt", "- [1] First", "- [2] Second"].join("\n");
    expect(extractTrailingChoiceOptions(reply)).toBeNull();
  });

  it("ignores non-sequential bracketed references or single items", () => {
    expect(extractTrailingChoiceOptions("- [1] Only one option")).toBeNull();
    expect(extractTrailingChoiceOptions("- [2] Second\n- [4] Fourth")).toBeNull();
  });
});
