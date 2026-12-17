import { describe, expect, it } from "vitest";
import {
  composeChoiceMessage,
  extractTrailingChoiceOptions,
  inlineAnswerText,
  inlineQuestionPrompt,
  latestTrailingChoices,
  parseInlineQuestionAnswers,
  withoutQuestionEcho,
} from "./inlineChoiceOptions";
import type { Block } from "./session";

it("hides only the current printed questions between the final text chunk and the composer", () => {
  const text = "Intro\nPackages?\n[1] Patch\n[2] Major\n\nCards?\n[1] All\n[2] Owner";
  const blocks = [assistantBlock("a", text)];
  const choices = latestTrailingChoices(blocks)!;
  expect(
    withoutQuestionEcho([assistantBlock("a", text, true)], undefined, "streaming")[0]?.text,
  ).toBe("Intro");
  expect(withoutQuestionEcho(blocks, undefined, "streaming")[0]?.text).toBe("Intro");
  expect(withoutQuestionEcho(blocks, undefined, choices)[0]?.text).toBe("Intro");
  expect(withoutQuestionEcho(blocks)[0]?.text).toBe(text);
  const changed = [assistantBlock("a", text + "\nMore detail")];
  expect(withoutQuestionEcho(changed, undefined, choices)).toBe(changed);
  expect(withoutQuestionEcho(changed, undefined, "streaming")).toBe(changed);
  const answered = [...blocks, userBlock("b", "Done")];
  expect(withoutQuestionEcho(answered, undefined, "streaming")).toBe(answered);
  const questions = choices.questions!;
  expect(inlineQuestionPrompt("a", questions).questions.map((q) => q.prompt)).toEqual([
    "Packages?",
    "Cards?",
  ]);
  expect(inlineAnswerText(questions, { kind: "answered", answers: { 1: ["1"], 2: ["2"] } })).toBe(
    "1) [1] Patch\n2) [2] Owner",
  );
  expect(
    inlineAnswerText(questions, {
      kind: "answered",
      answers: { 2: ["2"] },
      custom: { 1: "Only security fixes" },
    }),
  ).toBe("1) Only security fixes\n2) [2] Owner");
});

it("projects answered printed questions into QuestionAnswerCard entries and strips the raw echo", () => {
  const text = [
    "Intro",
    "WebAuthn ikinci faktörü ADR D4'ü karşılamıyor. İlk sürümde ne yapalım?",
    "- [1] (Önerilen) Yalnız TOTP + kurtarma kodları — WebAuthn sonraya",
    "- [2] WebAuthn'u açalım",
    "",
    "Geçiş nasıl yürüsün?",
    "- [1] (Önerilen) Tek dikey dilim",
    "- [2] Keycloak'ı hemen kapat",
  ].join("\n");
  const assistant = assistantBlock("a", text);
  const answer = userBlock("u", "1) bu nedemek\n2) [1] Tek dikey dilim\nÖnce web ile başlayalım");
  const projected = withoutQuestionEcho([assistant, answer]);
  expect(projected[0]?.text).toBe("Intro");
  expect(projected[1]?.questionAnswers).toEqual([
    {
      prompt: "WebAuthn ikinci faktörü ADR D4'ü karşılamıyor. İlk sürümde ne yapalım?",
      answers: ["bu nedemek"],
    },
    {
      prompt: "Geçiş nasıl yürüsün?",
      answers: ["Tek dikey dilim", "Önce web ile başlayalım"],
    },
  ]);
  // Re-running with the same settled block objects returns stable projected references.
  const again = withoutQuestionEcho([assistant, answer]);
  expect(again[0]).toBe(projected[0]);
  expect(again[1]).toBe(projected[1]);
  // Unrelated follow-up messages are never misclassified as question answers.
  const unrelated = [assistant, userBlock("u2", "tamam devam et")];
  expect(withoutQuestionEcho(unrelated)).toBe(unrelated);
  const partial = [assistant, userBlock("u3", "1) sadece ilk soru")];
  expect(withoutQuestionEcho(partial)).toBe(partial);
  expect(
    parseInlineQuestionAnswers(
      latestTrailingChoices([assistant])!.questions!,
      "1) a\n2) [2] Keycloak'ı hemen kapat",
    ),
  ).toEqual([
    {
      prompt: "WebAuthn ikinci faktörü ADR D4'ü karşılamıyor. İlk sürümde ne yapalım?",
      answers: ["a"],
    },
    {
      prompt: "Geçiş nasıl yürüsün?",
      answers: ["Keycloak'ı hemen kapat"],
    },
  ]);
});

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
    expect(extractTrailingChoiceOptions("\n")).toBeNull();
    expect(extractTrailingChoiceOptions("\n\n  \r\n")).toBeNull();
    expect(extractTrailingChoiceOptions("Intro\n[1] First only\n\n")).toBeNull();
  });

  it("extracts CRLF and alphabetic trailing choice lists with trailing blank lines", () => {
    const crlf = "Choose?\r\n- [A] Alpha\r\n- [b] Beta\r\n\r\n";
    const parsed = extractTrailingChoiceOptions(crlf);
    expect(parsed).not.toBeNull();
    expect(parsed!.body).toBe("Choose?");
    expect(parsed!.options.map((option) => `${option.index}:${option.title}`)).toEqual([
      "A:Alpha",
      "B:Beta",
    ]);
  });

  it("returns the original blocks array when streaming text only contains earlier bracketed references", () => {
    const streaming = [
      assistantBlock("s", "[2] Reference near top\n" + "ordinary text\n".repeat(100), true),
    ];
    expect(withoutQuestionEcho(streaming, undefined, "streaming")).toBe(streaming);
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
