import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readCursorSubagentRuns, readCursorToolCalls } from "./cursor-store";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "cursor-store-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function store(path: string, meta: unknown, messages: [string, unknown][]) {
  mkdirSync(join(path, ".."), { recursive: true });
  const database = new DatabaseSync(path);
  database.exec(
    "PRAGMA journal_mode=WAL; CREATE TABLE blobs (id TEXT PRIMARY KEY, data BLOB); CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);",
  );
  database
    .prepare("INSERT INTO meta VALUES ('0', ?)")
    .run(Buffer.from(JSON.stringify(meta)).toString("hex"));
  const insert = database.prepare("INSERT INTO blobs VALUES (?, ?)");
  for (const [id, message] of messages) insert.run(id, Buffer.from(JSON.stringify(message)));
  database.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  database.close();
}

describe("Cursor store reader", () => {
  it("recovers tool-call arguments by either half of a composite id", () => {
    store(join(root, "acp-sessions", "s1", "store.db"), { agentId: "s1" }, [
      ["a", { role: "assistant", content: [{ type: "text", text: "hi" }] }],
      [
        "b",
        {
          role: "assistant",
          content: [
            {
              type: "tool-call",
              toolCallId: "call-12345678\nfc_abcdefgh",
              toolName: "read",
              args: { path: "a.ts" },
            },
          ],
        },
      ],
    ]);
    expect(readCursorToolCalls("s1", ["fc_abcdefgh", "missing-id"], root)).toEqual([
      { toolCallId: "fc_abcdefgh", toolName: "read", args: { path: "a.ts" } },
    ]);
  });

  it("rejects ids that could leave the store folder", () => {
    expect(() => readCursorToolCalls("../x", ["call-12345678"], root)).toThrow(
      "Invalid session id",
    );
    expect(() => readCursorToolCalls("s1", ["a/b"], root)).toThrow("Invalid tool call id");
  });

  it("finds only the exact child lineage and skips unchanged revisions", () => {
    const child = (agent: string, parent: string) =>
      store(
        join(root, "chats", "project", agent, "store.db"),
        {
          agentId: agent,
          subagentInfo: {
            parentAgentId: parent,
            toolCallId: "call-12345678\nfc_abcdefgh",
            typeName: "generalPurpose",
          },
        },
        [
          [
            "u",
            {
              role: "user",
              content: "<user_query>Review it</user_query>",
            },
          ],
          [
            "i",
            {
              role: "assistant",
              content: [{ type: "text", text: "Reviewing." }],
              providerOptions: { cursor: { systemPromptFingerprint: { model: "auto" } } },
            },
          ],
          [
            "t",
            {
              role: "assistant",
              content: [{ type: "tool-call", toolCallId: "c1", toolName: "grep", args: { q: 1 } }],
            },
          ],
          [
            "r",
            {
              role: "tool",
              content: [{ type: "tool-result", toolCallId: "c1", result: "found" }],
            },
          ],
        ],
      );
    child("child", "parent");
    child("unrelated", "other-parent");
    child("nested", "child");

    const runs = readCursorSubagentRuns("parent", ["fc_abcdefgh"], {}, root, 1_000);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      toolCallId: "fc_abcdefgh",
      agentId: "child",
      agentType: "generalPurpose",
      prompt: "Review it",
      model: "auto",
    });
    expect(runs[0]!.steps.map((step) => [step.kind, step.text, step.status])).toEqual([
      ["message", "Reviewing.", undefined],
      ["tool", "", "completed"],
    ]);
    expect(runs[0]!.steps[1]!.output).toBe("found");
    const known = { child: runs[0]!.revision };
    expect(readCursorSubagentRuns("parent", ["fc_abcdefgh"], known, root, 1_001)).toEqual([]);
    expect(readCursorSubagentRuns("parent", ["other-call"], {}, root, 1_002)).toEqual([]);
  });
});
