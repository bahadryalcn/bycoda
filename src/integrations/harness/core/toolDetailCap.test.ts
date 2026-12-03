import { describe, expect, it } from "vitest";
import { newSession } from "../../../features/sessions/model/session";
import { MAX_TOOL_DETAIL_CHARS, applyHarnessEvent } from "./apply";
import type { HarnessEvent } from "./types";

const run = (events: HarnessEvent[]) =>
  events.reduce(applyHarnessEvent, newSession("codex", "/repo")).blocks[0].tool;

const started: HarnessEvent = { type: "tool.started", callId: "c1", kind: "execute" };

describe("tool detail truncation flag (CMD-03)", () => {
  it("leaves outputTruncated unset when the detail fits", () => {
    const tool = run([started, { type: "tool.updated", callId: "c1", detail: "ok\n" }]);
    expect(tool?.detail).toBe("ok");
    expect(tool).not.toHaveProperty("outputTruncated");
  });

  it("sets outputTruncated when the core cap drops text", () => {
    const tool = run([
      started,
      { type: "tool.updated", callId: "c1", detail: "x".repeat(MAX_TOOL_DETAIL_CHARS + 50) },
    ]);
    expect(tool?.outputTruncated).toBe(true);
  });

  it("sets it on a first update that creates the block", () => {
    const tool = run([
      { type: "tool.updated", callId: "c1", detail: "x".repeat(MAX_TOOL_DETAIL_CHARS + 1) },
    ]);
    expect(tool?.outputTruncated).toBe(true);
  });

  it("honors a provider-reported drop and clears it when a complete result replaces it", () => {
    const partial = run([
      started,
      { type: "tool.updated", callId: "c1", detail: "tail", detailTruncated: true },
    ]);
    expect(partial?.outputTruncated).toBe(true);
    const done = run([
      started,
      { type: "tool.updated", callId: "c1", detail: "tail", detailTruncated: true },
      { type: "tool.updated", callId: "c1", detail: "full", status: "completed" },
    ]);
    expect(done?.detail).toBe("full");
    expect(done).not.toHaveProperty("outputTruncated");
  });

  it("keeps the start and a larger end of a finished call's long output", () => {
    const lines = Array.from({ length: 2_000 }, (_, index) => `line ${index}`).join("\n");
    const tool = run([
      started,
      { type: "tool.updated", callId: "c1", detail: lines, status: "completed" },
    ]);
    const detail = tool?.detail ?? "";
    const marker = /\n… (\d+) characters omitted …\n/.exec(detail);
    expect(marker).not.toBeNull();
    const head = detail.slice(0, marker!.index);
    const tail = detail.slice(marker!.index + marker![0].length);
    expect(detail.length).toBeLessThanOrEqual(MAX_TOOL_DETAIL_CHARS);
    expect(lines.startsWith(head)).toBe(true);
    expect(lines.endsWith(tail)).toBe(true);
    expect(tail.endsWith("line 1999")).toBe(true);
    expect(tail.length).toBeGreaterThan(head.length);
    expect(head.length + Number(marker![1]) + tail.length).toBe(lines.length);
    expect(tool?.outputTruncated).toBe(true);
  });

  it("leaves a finished call's short output and output at exactly the limit whole", () => {
    expect(
      run([started, { type: "tool.updated", callId: "c1", detail: "done", status: "completed" }])
        ?.detail,
    ).toBe("done");
    const detail = "y".repeat(MAX_TOOL_DETAIL_CHARS);
    const tool = run([started, { type: "tool.updated", callId: "c1", detail, status: "failed" }]);
    expect(tool?.detail).toBe(detail);
    expect(tool).not.toHaveProperty("outputTruncated");
  });

  it("cuts a finished call's output between whole characters at both ends", () => {
    // A family emoji is one character of 8 UTF-16 units; 8,000 is not a multiple of 3 * 8.
    const family = "👨‍👩‍👧";
    const flag = "🇹🇷";
    const detail = `${family}${flag}x`.repeat(1_000);
    const tool = run([
      started,
      { type: "tool.updated", callId: "c1", detail, status: "completed" },
    ]);
    const kept = tool?.detail ?? "";
    const marker = /\n… (\d+) characters omitted …\n/.exec(kept)!;
    const head = kept.slice(0, marker.index);
    const tail = kept.slice(marker.index + marker[0].length);
    expect(detail.startsWith(head)).toBe(true);
    expect(detail.endsWith(tail)).toBe(true);
    // Whole clusters only: what remains of the repeated unit is one of its cluster edges.
    expect(head.replaceAll(`${family}${flag}x`, "")).toMatch(/^(|👨‍👩‍👧|👨‍👩‍👧🇹🇷)$/u);
    expect(tail.replaceAll(`${family}${flag}x`, "")).toMatch(/^(|x|🇹🇷x)$/u);
    expect(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(kept),
    ).toBe(false);
    expect(kept.length).toBeLessThanOrEqual(MAX_TOOL_DETAIL_CHARS);
  });

  it("keeps a running call's output as before", () => {
    const detail = "z".repeat(MAX_TOOL_DETAIL_CHARS + 10);
    const tool = run([
      started,
      { type: "tool.updated", callId: "c1", detail, status: "in_progress" },
    ]);
    expect(tool?.detail).not.toContain("characters omitted");
    expect(tool?.outputTruncated).toBe(true);
  });

  it("keeps the flag when an update carries no detail", () => {
    const tool = run([
      started,
      { type: "tool.updated", callId: "c1", detail: "tail", detailTruncated: true },
      { type: "tool.updated", callId: "c1", status: "completed" },
    ]);
    expect(tool?.outputTruncated).toBe(true);
  });
});
