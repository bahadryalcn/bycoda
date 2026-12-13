import { describe, expect, it } from "vitest";
import {
  composeChoiceMessage,
  extractTrailingChoiceOptions,
  latestTrailingChoices,
  withoutQuestionEcho,
} from "./inlineChoiceOptions";
import type { Block } from "./session";

it("only suppresses exact pending question echoes in the current reply", () => {
  const pending = {
    questions: [
      {
        prompt: "Which?",
        options: [
          { id: "a", label: "A" },
          { id: "b", label: "B" },
        ],
      },
    ],
  };
  const blocks = [assistantBlock("a", "Context\n\n**Which?**\n- [1] A\n- [2] B")];
  expect(withoutQuestionEcho(blocks, pending)[0]).toMatchObject({ text: "Context" });
  expect(withoutQuestionEcho(blocks)).toBe(blocks);
  expect(blocks[0]).toMatchObject({ text: expect.stringContaining("Which?") });
  const different = [assistantBlock("b", "Which?\n- [1] A\n- [2] C")];
  expect(withoutQuestionEcho(different, pending)).toBe(different);
  const older = [...blocks, userBlock("c", "A")];
  expect(withoutQuestionEcho(older, pending)).toBe(older);
  expect(
    withoutQuestionEcho([assistantBlock("d", "Explain?")], {
      questions: [{ prompt: "Explain?", options: [] }],
    })[0],
  ).toMatchObject({ text: "" });
  expect(
    latestTrailingChoices([assistantBlock("e", "Intro\nWhich?\n\nWhich?\n[1] A\n[2] B")])?.questions
      ?.body,
  ).toBe("Intro");
});

function assistantBlock(id: string, text: string, streaming = false): Block {
  return { id, role: "assistant", text, streaming };
}

function userBlock(id: string, text: string): Block {
  return { id, role: "user", text };
}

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

describe("latestTrailingChoices", () => {
  const choiceReply = [
    "Nasıl ilerleyeyim?",
    "",
    "- [1] (Recommended) Yalnızca hazır admin sürümünü yayınla — staging ve production",
    "- [2] Bekleyen değişiklikleri de commitle ve yayınla",
  ].join("\n");

  it("extracts choices for the latest completed assistant block", () => {
    const result = latestTrailingChoices([
      userBlock("u1", "Durum ne?"),
      assistantBlock("a1", choiceReply),
    ]);
    expect(result).not.toBeNull();
    expect(result!.blockId).toBe("a1");
    expect(result!.options).toEqual([
      {
        index: "1",
        title: "Yalnızca hazır admin sürümünü yayınla",
        description: "staging ve production",
        recommended: true,
        insertText: "1. Yalnızca hazır admin sürümünü yayınla",
      },
      {
        index: "2",
        title: "Bekleyen değişiklikleri de commitle ve yayınla",
        description: undefined,
        recommended: false,
        insertText: "2. Bekleyen değişiklikleri de commitle ve yayınla",
      },
    ]);
  });

  it("returns null once a user message or system notice follows or while streaming", () => {
    expect(
      latestTrailingChoices([assistantBlock("a1", choiceReply), userBlock("u2", "1")]),
    ).toBeNull();
    expect(latestTrailingChoices([assistantBlock("a1", choiceReply, true)])).toBeNull();
    expect(
      latestTrailingChoices([
        assistantBlock("a1", choiceReply),
        { id: "s1", role: "system", text: "Stopped" },
      ]),
    ).toBeNull();
  });
});

describe("composeChoiceMessage", () => {
  const option = {
    index: "1",
    title: "Yalnızca hazır admin sürümünü yayınla",
    recommended: true,
    insertText: "1. Yalnızca hazır admin sürümünü yayınla",
  };

  it("sends the selected option alone or appends the composer note", () => {
    expect(composeChoiceMessage(option, "")).toBe("1. Yalnızca hazır admin sürümünü yayınla");
    expect(composeChoiceMessage(option, "   ")).toBe("1. Yalnızca hazır admin sürümünü yayınla");
    expect(composeChoiceMessage(option, "Önce staging'i doğrula")).toBe(
      "1. Yalnızca hazır admin sürümünü yayınla\nÖnce staging'i doğrula",
    );
  });
});
