import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  createAntigravityOutcomeWatcher,
  parseAntigravityErrorPayload,
} from "./antigravity-outcome";

const tempDirs: string[] = [];

function makeTempProfile(): string {
  const dir = mkdtempSync(join(tmpdir(), "bycoda-agy-outcome-"));
  tempDirs.push(dir);
  mkdirSync(join(dir, "antigravity-cli", "conversations"), { recursive: true });
  return dir;
}

function makeStepsDb(
  file: string,
  rows: { idx: number; type: number; status: number; payload?: string }[],
) {
  const db = new DatabaseSync(file);
  try {
    db.exec(
      "CREATE TABLE IF NOT EXISTS steps (idx INTEGER PRIMARY KEY, step_type INTEGER NOT NULL, status INTEGER NOT NULL, step_payload BLOB)",
    );
    const insert = db.prepare(
      "INSERT INTO steps (idx, step_type, status, step_payload) VALUES (?, ?, ?, ?)",
    );
    for (const row of rows) {
      insert.run(
        row.idx,
        row.type,
        row.status,
        row.payload !== undefined ? Buffer.from(row.payload, "utf8") : null,
      );
    }
  } finally {
    db.close();
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("antigravity-outcome", () => {
  it("parses Google API, quota, verification and invalid thinking signature payloads", () => {
    expect(
      parseAntigravityErrorPayload(
        Buffer.from("Error 429, Message: Quota exceeded for model, Status: RESOURCE_EXHAUSTED"),
      ),
    ).toBe("Quota exceeded for model");

    expect(
      parseAntigravityErrorPayload(
        Buffer.from(
          '{"error":{"code":403,"status":"PERMISSION_DENIED","details":[{"reason":"VALIDATION_REQUIRED","metadata":{"validation_url":"https://accounts.google.com/verify"}}]}}',
        ),
      ),
    ).toContain("https://accounts.google.com/verify");

    expect(
      parseAntigravityErrorPayload(
        Buffer.from("messages.4.content.0.thinking.signature: Field required"),
      ),
    ).toMatch(/thinking signature/i);

    expect(
      parseAntigravityErrorPayload(Buffer.from("INTERNAL (code 500): Backend unavailable")),
    ).toBe("Backend unavailable");
  });

  it("recovers a retired silent turn when the native DB ends with PLANNER_RESPONSE + DONE", async () => {
    const profile = makeTempProfile();
    const dbFile = join(profile, "antigravity-cli", "conversations", "sess-1.db");
    makeStepsDb(dbFile, [{ idx: 0, type: 15, status: 3, payload: "earlier" }]);

    const watch = createAntigravityOutcomeWatcher(profile);
    const check = await watch("sess-1");
    expect(check).not.toBeNull();

    // New turn wrote a completed planner response but wire response dropped.
    makeStepsDb(dbFile, [{ idx: 1, type: 15, status: 3, payload: "finished reply" }]);
    expect(await check!({ retired: true })).toEqual({ kind: "completed" });
    // Non-retired normal end_turn returns undefined (normal completion).
    expect(await check!({ retired: false })).toBeUndefined();
  });

  it("surfaces ERROR_MESSAGE steps added during the turn even on normal end_turn", async () => {
    const profile = makeTempProfile();
    const dbFile = join(profile, "antigravity-cli", "conversations", "sess-2.db");
    makeStepsDb(dbFile, [{ idx: 0, type: 15, status: 3 }]);

    const watch = createAntigravityOutcomeWatcher(profile);
    const check = await watch("sess-2");
    expect(check).not.toBeNull();

    makeStepsDb(dbFile, [
      {
        idx: 1,
        type: 17,
        status: 3,
        payload: "Error 502, Message: Upstream gateway timeout, Status: 502 Bad Gateway",
      },
    ]);
    expect(await check!({ retired: false })).toEqual({
      kind: "error",
      message: "Upstream gateway timeout",
    });
  });

  it("rejects unsafe session ids and handles missing databases quietly", async () => {
    const profile = makeTempProfile();
    const watch = createAntigravityOutcomeWatcher(profile);
    expect(await watch("../escape")).toBeNull();
    const check = await watch("nonexistent-session");
    expect(check).not.toBeNull();
    expect(await check!({ retired: true })).toBeUndefined();
  });
});
