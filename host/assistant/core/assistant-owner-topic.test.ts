import { expect, it } from "vitest";
import { mentionsOwnerTopic } from "./assistant-questions";

it("flags Turkish owner topics written with Turkish capitals", () => {
  for (const text of ["İzin verilsin mi?", "ŞİFRE", "SATIN", "KİMLİK BİLGİSİ", "YAYIN", "izin"])
    expect(mentionsOwnerTopic(text), text).toBe(true);
});

it("does not flag routine text", () => {
  expect(mentionsOwnerTopic("Hangi renk? Mavi")).toBe(false);
});
