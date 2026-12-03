import { describe, expect, it } from "vitest";
import { newSession, type Session } from "../../../features/sessions/model/session";
import { applyHarnessEvent, applyHarnessEvents, isSupersededToolUpdate } from "./apply";
import type { HarnessEvent } from "./types";

type ToolUpdate = Extract<HarnessEvent, { type: "tool.updated" }>;
import { snapshotRemainder } from "./streamText";

function content(session: Session) {
  return {
    ...session,
    blocks: session.blocks.map(({ id: _id, ...block }) => block),
  };
}

function conversation(): Session {
  return {
    ...newSession("codex", "/repo"),
    blocks: [
      { id: "user", role: "user", text: "Help" },
      { id: "reply", role: "assistant", text: "Hello", streaming: true },
    ],
  };
}

describe("batched harness events", () => {
  it("preserves repeated tokens, whitespace and message boundaries", () => {
    const events: HarnessEvent[] = [
      { type: "message.delta", text: " " },
      { type: "message.delta", text: "Hello world" },
      { type: "message.delta", text: "Hello world" },
      { type: "message.delta", text: "\n" },
      { type: "message.delta", text: "\n" },
      { type: "status", text: "Working" },
      { type: "message.delta", text: "Next paragraph" },
      { type: "message.delta", text: "." },
      { type: "message.completed" },
      { type: "message.delta", text: "New message" },
      { type: "message.delta", text: "!" },
      { type: "reasoning.delta", text: "" },
      { type: "reasoning.delta", text: "Think" },
      { type: "reasoning.delta", text: "Think carefully" },
      { type: "reasoning.completed" },
      { type: "tool.started", callId: "read", title: "Read" },
      {
        type: "approval.requested",
        callId: "read",
        requestId: 1,
        title: "Read",
      },
      { type: "approval.resolved", requestId: 1, decision: "allow" },
      { type: "tool.updated", callId: "read", status: "completed" },
      { type: "message.delta", text: "Done" },
      { type: "message.delta", text: "." },
    ];
    const session = conversation();
    expect(content(applyHarnessEvents(session, events))).toEqual(
      content(events.reduce(applyHarnessEvent, session)),
    );
    expect(session.blocks[1].text).toBe("Hello");
  });

  it("does not treat combined token fragments as a snapshot of existing text", () => {
    const session = conversation();
    session.blocks[1].text = "abc";
    const events: HarnessEvent[] = [
      { type: "message.delta", text: "a" },
      { type: "message.delta", text: "bc" },
    ];
    expect(applyHarnessEvents(session, events).blocks[1].text).toBe("abcabc");
  });

  it("retains identity for empty reasoning and repeated full snapshots", () => {
    const session = conversation();
    expect(applyHarnessEvents(session, [])).toBe(session);
    expect(
      applyHarnessEvents(session, [
        { type: "reasoning.delta", text: "" },
        { type: "reasoning.delta", text: "" },
      ]),
    ).toBe(session);
    expect(
      applyHarnessEvents(session, [
        { type: "message.delta", text: snapshotRemainder("Hello", "Hello") },
        { type: "message.delta", text: snapshotRemainder("Hello", "Hello") },
      ]),
    ).toBe(session);
  });

  it("applies consecutive output updates of a running command as the last one", () => {
    const start: HarnessEvent = {
      type: "tool.started",
      callId: "cmd",
      title: "tail -f logs/build.log",
      kind: "execute",
      status: "in_progress",
    };
    const preview = { kind: "shell" as const, title: "Bash", path: "logs/build.log" };
    // Codex: output in detail, the preview object shared by every chunk.
    const codex: HarnessEvent[] = ["a", "ab", "abc"].map((detail) => ({
      type: "tool.updated",
      callId: "cmd",
      kind: "execute",
      status: "in_progress",
      detail,
      preview,
    }));
    // Claude's polled command: output in a preview rebuilt on every poll.
    const claude: HarnessEvent[] = ["a", "ab", "abc"].map((output) => ({
      type: "tool.updated",
      callId: "cmd",
      preview: { ...preview, output },
    }));
    for (const events of [codex, claude]) {
      const session = applyHarnessEvent(conversation(), start);
      const batched = applyHarnessEvents(session, events);
      expect(content(batched)).toEqual(
        content(events.reduce((value, event) => applyHarnessEvent(value, event), session)),
      );
      const tool = batched.blocks.at(-1)?.tool;
      expect(tool?.detail ?? tool?.preview?.output).toBe("abc");
      // Only the last update of the run is applied.
      expect(isSupersededToolUpdate(events[0] as ToolUpdate, events[1])).toBe(true);
      expect(isSupersededToolUpdate(events[1] as ToolUpdate, events[2])).toBe(true);
    }
    // Not when anything but the output changes.
    expect(
      isSupersededToolUpdate(claude[0] as ToolUpdate, {
        type: "tool.updated",
        callId: "cmd",
        preview: { ...preview, path: "logs/other.log", output: "ab" },
      }),
    ).toBe(false);
    expect(
      isSupersededToolUpdate(codex[0] as ToolUpdate, {
        ...(codex[1] as ToolUpdate),
        status: "completed",
      }),
    ).toBe(false);
  });

  it("keeps an earlier output that a later update does not replace", () => {
    const session = applyHarnessEvent(conversation(), {
      type: "tool.started",
      callId: "cmd",
      title: "Run",
      kind: "execute",
      status: "in_progress",
    });
    const preview = { kind: "shell" as const, path: "logs/build.log" };
    const cases: HarnessEvent[][] = [
      // A preview without output keeps the earlier one in the reducer.
      [
        { type: "tool.updated", callId: "cmd", preview: { ...preview, output: "kept" } },
        { type: "tool.updated", callId: "cmd", preview, detail: "next" },
      ],
      // So does an empty detail.
      [
        { type: "tool.updated", callId: "cmd", detail: "kept" },
        { type: "tool.updated", callId: "cmd", detail: "" },
      ],
    ];
    for (const events of cases) {
      const batched = applyHarnessEvents(session, events);
      expect(content(batched)).toEqual(
        content(events.reduce((value, event) => applyHarnessEvent(value, event), session)),
      );
      const tool = batched.blocks.at(-1)?.tool;
      expect([tool?.detail, tool?.preview?.output]).toContain("kept");
    }
  });

  it("handles ten simultaneous long histories without cloning history blocks", () => {
    const events: HarnessEvent[] = Array.from({ length: 64 }, (_, index) => ({
      type: "message.delta",
      text: ` token-${index}`,
    }));
    for (let thread = 0; thread < 10; thread++) {
      const session = conversation();
      session.blocks = [
        ...Array.from({ length: 2_000 }, (_, index) => ({
          id: `history-${index}`,
          role: "user" as const,
          text: `History ${index}`,
        })),
        ...session.blocks,
      ];
      const next = applyHarnessEvents(session, events);
      expect(next).toEqual(events.reduce(applyHarnessEvent, session));
      for (let index = 0; index < 2_001; index++) {
        expect(next.blocks[index]).toBe(session.blocks[index]);
      }
    }
  });
});
