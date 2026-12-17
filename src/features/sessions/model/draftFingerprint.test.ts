import { describe, expect, it } from "vitest";
import { attachmentDataMetrics, draftFingerprint, inspectDraftData } from "./draftFingerprint";

describe("draftFingerprint", () => {
  it("matches equal content held in separate strings", () => {
    const first = "A".repeat(1_000_000) + "tail";
    const second = ["A".repeat(1_000_000), "tail"].join("");
    expect(draftFingerprint(first)).toBe(draftFingerprint(second));
  });

  it("separates same-length content that differs in one character", () => {
    const base = "A".repeat(100_000);
    expect(draftFingerprint(base + "B")).not.toBe(draftFingerprint(base + "C"));
    expect(draftFingerprint("ab")).not.toBe(draftFingerprint("ba"));
  });

  it("stays tiny however large the input is", () => {
    expect(draftFingerprint("A".repeat(8_000_000)).length).toBeLessThan(40);
  });

  it("never equals the draft store's stale sentinel", () => {
    expect(draftFingerprint("stale")).not.toBe("stale");
    expect(draftFingerprint("")).toMatch(/^fp:0:/);
  });
});

describe("inspectDraftData", () => {
  const encoder = new TextEncoder();

  it("matches draftFingerprint and exact UTF-8 JSON byte length across all escape and Unicode classes", () => {
    const allLatin1 = Array.from({ length: 256 }, (_, code) => String.fromCharCode(code)).join("");
    const samples = [
      "",
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=",
      allLatin1,
      '"\\\b\f\n\r\t\x00\x0b\x1f\x20\x21\x22\x23\x5c\x7f',
      "\u0080\u07ff\u0800\ud7ff\ue000\uffff",
      "😀🚀",
      "\ud800",
      "\udfff",
      "\ud83d\ud83d\ude00\udc00\ud800",
    ];
    for (const sample of samples) {
      const metrics = inspectDraftData(sample);
      expect(metrics.fingerprint).toBe(draftFingerprint(sample));
      expect(metrics.jsonBytes).toBe(encoder.encode(JSON.stringify(sample)).byteLength);
    }
  });

  it("reuses cached attachment metrics for unchanged strings and invalidates on in-place mutation", () => {
    const file: { data?: string } = { data: "A".repeat(100_000) };
    const first = attachmentDataMetrics(file);
    expect(attachmentDataMetrics(file)).toBe(first);

    file.data = "A".repeat(99_999) + "B";
    const mutated = attachmentDataMetrics(file);
    expect(mutated).not.toBe(first);
    expect(mutated.fingerprint).not.toBe(first.fingerprint);
    expect(mutated.jsonBytes).toBe(first.jsonBytes);
  });
});
