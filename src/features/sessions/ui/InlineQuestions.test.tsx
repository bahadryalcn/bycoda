// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { latestTrailingChoices } from "../model/inlineChoiceOptions";
import { InlineQuestions } from "./InlineQuestions";
import { TranscriptChoiceContext } from "./TranscriptChoiceContext";

it("keeps three trailing questions independent and hands off the selected qualifiers together", () => {
  const text = [
    "Summary",
    "",
    "Paketlerde nasıl ilerleyelim?",
    "- [1] (Önerilen) Güvenli güncelleme (Prisma 8 RC hariç)",
    "- [2] Major",
    "- [3] Atla",
    "",
    "Hangi alanlar?",
    "- [1] Hepsi",
    "- [2] Klinik",
    "- [3] Owner",
    "- [4] Diğer",
    "",
    "Nasıl sıralayalım?",
    "- [1] Birlikte",
    "- [2] Önce test",
    "",
  ].join("\r\n");
  const questions = latestTrailingChoices([{ role: "assistant", id: "a", text }])!.questions!;
  expect(questions.body).toBe("Summary");
  expect(questions.groups.map((group) => group.options.length)).toEqual([3, 4, 2]);
  const append = vi.fn();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    act(() =>
      root.render(
        <TranscriptChoiceContext.Provider value={append}>
          <InlineQuestions questions={questions} />
        </TranscriptChoiceContext.Provider>,
      ),
    );
    const options = host.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    expect(options).toHaveLength(12);
    expect(host.textContent?.split("Hangi alanlar?")).toHaveLength(2);
    expect(host.querySelector("input:checked")).toBeNull();
    for (const index of [0, 6, 10]) act(() => options[index]!.click());
    expect(append).not.toHaveBeenCalled();
    act(() => host.querySelector("button")!.click());
    expect(append).toHaveBeenCalledWith(
      "1) [1] Güvenli güncelleme — Prisma 8 RC hariç\n2) [3] Owner\n3) [2] Önce test",
    );
    act(() => options[3]!.click());
    expect(host.querySelector("textarea")).toBeTruthy();
    expect(host.querySelector("button")).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
