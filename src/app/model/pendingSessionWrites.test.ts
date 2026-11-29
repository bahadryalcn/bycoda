import { beforeEach, expect, it } from "vitest";
import { applyHarnessEvent, stopStreaming } from "../../integrations/harness/core/apply";
import { newSession, type Session } from "../../features/sessions/model/session";
import {
  getShellSessions,
  resetSessionsStore,
  sessionsRef,
  setSessions,
} from "../../features/sessions/model/sessionsStore";
import { takePendingSessionWrites } from "./pendingSessionWrites";

beforeEach(() => {
  resetSessionsStore([]);
});

function chat(): Session {
  return {
    ...newSession("codex", "/repo"),
    busy: true,
    blocks: [{ id: "user", role: "user", text: "Fix it", startedAt: 100 }],
  };
}

it("does not overwrite a newer reply with the snapshot that scheduled a delayed save", () => {
  const initial = applyHarnessEvent(chat(), {
    type: "message.delta",
    text: "Fixed",
  });
  resetSessionsStore([initial]);
  const pending = new Map([[initial.id, initial]]);
  setSessions((sessions) =>
    sessions.map((session) =>
      applyHarnessEvent(session, {
        type: "message.delta",
        text: " and verified.",
      }),
    ),
  );
  // Text-only frames do not update the shell's captured session.
  expect(getShellSessions()[0]).toBe(initial);

  const writes = takePendingSessionWrites(pending, sessionsRef.current);
  expect(writes).toHaveLength(1);
  expect(writes[0].blocks.at(-1)?.text).toBe("Fixed and verified.");
  expect(pending.size).toBe(0);
});

it("saves the completed reply and its final duration from live state", () => {
  const initial = chat();
  const pending = new Map([[initial.id, initial]]);
  const finished = stopStreaming(
    applyHarnessEvent(initial, {
      type: "message.delta",
      text: "Done.",
    }),
    1_100,
  );
  resetSessionsStore([finished]);
  const writes = takePendingSessionWrites(pending, sessionsRef.current);
  expect(writes).toEqual([finished]);
  expect(writes[0].blocks.at(-1)?.text).toBe("Done.");
  expect(writes[0].blocks[0].durationMs).toBe(1_000);
});

it("does not rewrite a detached or deleted session from a stale pending snapshot", () => {
  const initial = chat();
  const pending = new Map([[initial.id, initial]]);
  expect(takePendingSessionWrites(pending, [])).toEqual([]);
  expect(pending.size).toBe(0);
});
