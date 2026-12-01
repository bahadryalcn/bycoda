import { describe, expect, it } from "vitest";
import type {
  HostSession,
  ContextualSessionInput,
} from "../../src/features/connections/model/protocol";
import { withChatCitations } from "../../src/features/sessions/model/chatCitation";
import { CUT_MARKER } from "../../src/features/sessions/model/quotedData";
import { SECOND_OPINION_MAX_CHARS } from "../../src/features/sessions/model/secondOpinion";
import { terminalResultFixture } from "../../src/features/sessions/model/terminalResult.fixture";
import { previewContextualSession } from "./contextual-session";
import {
  DELEGATION_LIMITS,
  isReservedDelegationKey,
} from "../../src/shared/model/host-contracts/delegation";
function source(): HostSession {
  return {
    projectId: "project",
    revision: 4,
    updatedAt: 1000,
    createdAt: 100,
    status: "idle",
    session: {
      id: "source",
      cwd: "/project",
      harness: "codex",
      model: "codex:test",
      modelSettings: {},
      runtimeMode: "supervised",
      title: "Search",
      blocks: [
        {
          id: "u",
          role: "user",
          text: "Implement search",
          turnModel: { harness: "codex", id: "codex:test", name: "Codex" },
        },
        {
          id: "t",
          role: "tool",
          text: "Read source",
          tool: { callId: "read", kind: "read", status: "completed", output: "Read output" },
        },
        { id: "a", role: "assistant", text: "Search is implemented." },
      ],
    },
  };
}
const input: ContextualSessionInput = {
  sessionId: "source",
  sourceBlockId: "a",
  expectedRevision: 4,
  mode: "secondOpinion",
  harness: "claude",
  model: "claude:test",
  modelSettings: {},
};
describe("authoritative contextual preview", () => {
  it.each(["crossSubagents", "crossAdvisor", "crossSubagentMaxEffort", "imageModels"])(
    "admits command-sized %s and retains ordinary setting bounds",
    (key) => {
      expect(isReservedDelegationKey(key)).toBe(true);
      const value = source();
      value.session.modelSettings = { [key]: "x".repeat(DELEGATION_LIMITS.valueBytes) };
      expect(() => previewContextualSession(value, input)).not.toThrow();
      value.session.modelSettings[key] += "x";
      expect(() => previewContextualSession(value, input)).toThrow(/review limit/);
      value.session.modelSettings = { ordinary: "x".repeat(129) };
      expect(() => previewContextualSession(value, input)).toThrow(/review limit/);
      value.session.modelSettings.ordinary = "x".repeat(128);
      expect(() => previewContextualSession(value, input)).not.toThrow();
    },
  );
  it("bounds the outgoing packet independently of huge historical tool output", () => {
    const value = source();
    value.session.blocks[1]!.tool!.output = "unrelated output ".repeat(100_000);
    const preview = previewContextualSession(value, input);
    expect(JSON.stringify(preview).length).toBeLessThan(16_000);
    expect(preview.contextText).toContain("Search is implemented");
    expect(preview.contextText).not.toContain("unrelated output");
    expect(previewContextualSession(value, { ...input, model: "other" }).digest).not.toBe(
      preview.digest,
    );
    value.session.blocks[2]!.text = "Changed report";
    expect(previewContextualSession(value, input).digest).not.toBe(preview.digest);
  });
  describe.each(["secondOpinion", "handoff"] as const)("a long turn in a %s", (mode) => {
    const max = mode === "handoff" ? 16_000 : SECOND_OPINION_MAX_CHARS;
    const preview = (value: HostSession) => previewContextualSession(value, { ...input, mode });

    it("shortens a long request and names a large terminal result", () => {
      const long = source();
      long.session.blocks[0]!.text = "Check the shop. ".repeat(5_000);
      expect(preview(long).request.length).toBeLessThanOrEqual(2_000);
      expect(preview(long).request).toContain(CUT_MARKER);

      const result = source();
      result.session.blocks[0]!.text = withChatCitations("Why does [quote1] fail?", [
        { ...terminalResultFixture, text: "✓ şğıİöçü ".repeat(2_000) },
      ]);
      expect(result.session.blocks[0]!.text.length).toBeGreaterThan(16_000);
      const { request, contextText } = preview(result);
      expect(request).toBe("Why does pnpm test fail?");
      expect(contextText).toContain("Why does pnpm test fail?");
      expect(contextText).not.toContain("bycoda-citation:");
    });

    it("takes a turn with thousands of blocks and binds all of them", () => {
      const value = source();
      const tools = Array.from({ length: 3_000 }, (_, index) => ({
        id: `tool-${index}`,
        role: "tool" as const,
        text: "Tool",
      }));
      value.session.blocks.splice(1, 0, ...tools);
      const first = preview(value);
      expect(first.turnBlockIds).toHaveLength(200);
      // Beyond the listed ids, so only the digest can tell.
      value.session.blocks = value.session.blocks.map((block) =>
        block.id === "tool-2999" ? { ...block, id: "changed" } : block,
      );
      expect(preview(value).digest).not.toBe(first.digest);
    });

    it("fits its message when every field is too long", () => {
      // Each of these gets longer in JSON, or is many UTF-16 units per visible character.
      for (const text of ["\u0001", "`", '"\\\n', "👨‍👩‍👧‍👦", "界", "şç✓ "]) {
        const value = source();
        value.session.blocks[0]!.text = text.repeat(6_000);
        value.session.blocks[0]!.ciContext = text.repeat(2_000);
        value.session.blocks[2]!.text = `Reply ${text.repeat(40_000)} end`;
        value.session.blocks.splice(
          2,
          0,
          ...Array.from({ length: 60 }, (_, index) => ({
            id: `edit-${index}`,
            role: "tool" as const,
            text: "Edit",
            tool: {
              callId: `edit-${index}`,
              kind: "edit",
              status: "completed" as const,
              preview: {
                kind: "write" as const,
                path: `${index}${text.trim().repeat(5_000)}/${index}.ts`,
              },
            },
          })),
        );
        const result = preview(value);
        expect(result.contextText.length).toBeLessThanOrEqual(max);
        expect(result.files.every((file) => file.length <= 300)).toBe(true);
        expect(result.contextText.isWellFormed()).toBe(true);
      }
    });
  });

  it("sends a normal reply whole and marks a longer one", () => {
    const value = source();
    const reply = `First finding. ${"The shop total is wrong. ".repeat(700)}Last finding.`;
    value.session.blocks[2]!.text = reply;
    expect(previewContextualSession(value, input).contextText).toContain(reply);
    value.session.blocks[2]!.text = reply.repeat(2);
    const { contextText } = previewContextualSession(value, input);
    expect(contextText).toContain(`${CUT_MARKER}\\n`);
    expect(contextText).toContain("Last finding.");
  });

  it("uses only the selected completed turn and never leaks a later reply into its review", () => {
    const value = source();
    value.session.blocks.push(
      { id: "u2", role: "user", text: "Later private request" },
      { id: "a2", role: "assistant", text: "Later private answer" },
    );
    for (const mode of ["secondOpinion", "handoff"] as const) {
      const preview = previewContextualSession(value, { ...input, mode });
      expect(preview.contextText).toContain("Search is implemented");
      expect(preview.contextText).not.toContain("Later private");
      expect(preview.turnBlockIds).toEqual(["u", "t", "a"]);
      expect(preview.sourceProvider).toBe("codex");
    }
    expect(() => previewContextualSession({ ...value, status: "running" }, input)).toThrow(
      /finish/,
    );
    expect(() => previewContextualSession(value, { ...input, sourceBlockId: "t" })).toThrow(
      /completed reply/,
    );
  });
});
