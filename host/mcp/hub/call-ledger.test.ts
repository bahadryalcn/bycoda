import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { callLedgerPath, McpCallLedger, type CallLedgerOptions } from "./call-ledger";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const setup = () => {
  const dir = mkdtempSync(join(tmpdir(), "bycoda-mcp-ledger-"));
  dirs.push(dir);
  const path = callLedgerPath(dir);
  const clock = { now: 1_000_000 };
  const open = (options: CallLedgerOptions = {}) =>
    new McpCallLedger(path, { now: () => clock.now, ...options });
  const sql = (statement: string) => {
    const db = new DatabaseSync(path);
    try {
      db.exec(statement);
    } finally {
      db.close();
    }
  };
  return { dir, path, clock, open, sql };
};

const refusal = (work: () => unknown) => {
  try {
    work();
  } catch (error) {
    return (error as { reason?: string }).reason;
  }
  return undefined;
};

describe("McpCallLedger", () => {
  it("only relaxes the duplicate window for completed writes without a client ID", () => {
    const { open, clock } = setup();
    const send = () => open().reserve("scope", "call", true);
    const original = send();
    original.markDispatched();
    clock.now += 31000;
    expect(refusal(send)).toBe("unknown");
    original.settle("ok");
    expect(refusal(send)).toBe("completed");
    clock.now += 30000;
    expect(refusal(() => open().reserve("scope", "call"))).toBe("completed");
    send().release();
  });
  it("accepts an identical unkeyed write 10 minutes after an unknown outcome", () => {
    const { open, clock } = setup();
    const ledger = open();
    const send = (unkeyed = true) => ledger.reserve("scope", "call", unkeyed);
    const first = send();
    first.markDispatched();
    first.abandon();
    clock.now += 9 * 60_000;
    expect(send).toThrow(/result is unknown.*again in 1 minutes.*requestId/);
    // A write with its own key keeps the full protection.
    expect(refusal(() => send(false))).toBe("unknown");
    clock.now += 60_000;
    expect(() => ledger.checkRead("scope", true)).not.toThrow();
    expect(refusal(() => send(false))).toBe("unknown");
    send().release();
  });

  it("blocks a reclassified read for the lifetime of the original write", () => {
    const { open, clock } = setup();
    const ledger = open({ retentionMs: 1000 });
    ledger.checkRead("s\0r");
    const write = ledger.reserve("s\0r", "call");
    write.markDispatched();
    expect(refusal(() => open().checkRead("s\0r"))).toBe("unknown");
    write.settle("ok");
    expect(refusal(() => open().checkRead("s\0r"))).toBe("completed");
    open().checkRead("other\0r");
    clock.now += 1001;
    open().checkRead("s\0r");
  });
  it("keeps a finished write refused after reopening without storing the call", () => {
    const { path, open } = setup();
    const first = open();
    const attempt = first.reserve("session-secret-id\0req-7", '["notes","save","api-key-value"]');
    attempt.markDispatched();
    attempt.settle("ok");

    const reopened = open();
    expect(() =>
      reopened.reserve("session-secret-id\0req-7", '["notes","save","api-key-value"]'),
    ).toThrow(/already ran.*it succeeded/);
    expect(refusal(() => reopened.reserve("session-secret-id\0req-7", '["notes","other"]'))).toBe(
      "different-call",
    );
    // Another session or requestId is a separate scope.
    reopened.reserve("other-session\0req-7", '["notes","save","api-key-value"]').release();

    const bytes = readFileSync(path).toString("latin1");
    for (const raw of ["session-secret-id", "req-7", "api-key-value", "notes"])
      expect(bytes).not.toContain(raw);
  });

  it("reports an unknown outcome when the Host stopped after dispatch", () => {
    const { open } = setup();
    open().reserve("s\0r", "call").markDispatched();
    const afterRestart = open();
    expect(() => afterRestart.reserve("s\0r", "call")).toThrow(/outcome unknown/);
    const errored = open().reserve("s\0e", "call");
    errored.markDispatched();
    errored.settle("error");
    expect(() => open().reserve("s\0e", "call")).toThrow(/it returned an error/);
  });

  it("reclaims an unsent reservation only when no attempt can still be starting", () => {
    const { clock, open, sql } = setup();
    open().reserve("s\0r", "call");
    const next = open({ processAlive: () => true });
    expect(refusal(() => next.reserve("s\0r", "call"))).toBe("pending");
    clock.now += 3 * 60 * 1000;
    next.reserve("s\0r", "call").markDispatched();

    open().reserve("s\0dead", "call");
    sql("UPDATE calls SET owner = '2147483646:gone' WHERE state = 'reserved'");
    open({ processAlive: () => false })
      .reserve("s\0dead", "call")
      .release();
  });

  it("lets a call that ended before dispatch run again", () => {
    const { open } = setup();
    const ledger = open();
    ledger.reserve("s\0r", "call").release();
    const retry = ledger.reserve("s\0r", "call");
    retry.markDispatched();
    retry.settle("ok");
    expect(refusal(() => ledger.reserve("s\0r", "call"))).toBe("completed");
  });

  it("admits one of several concurrent attempts, in one instance or across two", () => {
    const { open } = setup();
    const ledger = open();
    const winner = ledger.reserve("s\0r", "call");
    expect(refusal(() => ledger.reserve("s\0r", "call"))).toBe("pending");
    expect(refusal(() => open({ processAlive: () => true }).reserve("s\0r", "call"))).toBe(
      "pending",
    );
    winner.markDispatched();
    expect(refusal(() => open().reserve("s\0r", "call"))).toBe("unknown");
  });

  it("refuses dispatch when the reservation was lost", () => {
    const { clock, open } = setup();
    const lost = open().reserve("s\0r", "call");
    clock.now += 3 * 60 * 1000;
    open().reserve("s\0r", "call");
    expect(refusal(() => lost.markDispatched())).toBe("unavailable");
  });

  it("forgets entries after retention and evicts only old finished ones under pressure", () => {
    const { clock, open } = setup();
    const ledger = open({ capacity: 3, minProtectionMs: 1_000, retentionMs: 10_000 });
    const finish = (scope: string) => {
      const attempt = ledger.reserve(scope, "call");
      attempt.markDispatched();
      attempt.settle("ok");
    };
    finish("a");
    clock.now += 10;
    finish("b");
    clock.now += 10;
    ledger.reserve("live", "call");
    clock.now += 500;
    // Nothing is old enough to evict, so the new write fails closed.
    expect(refusal(() => ledger.reserve("c", "call"))).toBe("full");
    clock.now += 1_000;
    // Evicts "a", the oldest finished entry; "b" and the live reservation stay protected.
    finish("c");
    expect(refusal(() => ledger.reserve("b", "call"))).toBe("completed");
    expect(refusal(() => ledger.reserve("live", "call"))).toBe("pending");
    ledger.reserve("a", "call").release();
    clock.now += 10_000;
    // Past retention every entry is forgotten, including a reservation nobody finished.
    ledger.reserve("c", "call").release();
    ledger.reserve("live", "call").release();
  });

  it("fails closed when the ledger cannot be opened or trusted", () => {
    const { dir, path, open, sql } = setup();
    expect(refusal(() => new McpCallLedger("").reserve("s\0r", "call"))).toBe("unavailable");
    const blocked = join(dir, "file");
    writeFileSync(blocked, "x");
    expect(
      refusal(() => new McpCallLedger(join(blocked, "ledger.sqlite3")).reserve("s\0r", "call")),
    ).toBe("unavailable");

    open().reserve("s\0r", "call").markDispatched();
    sql("UPDATE meta SET value = '2' WHERE key = 'format'");
    expect(refusal(() => open().reserve("s\0x", "call"))).toBe("unavailable");
    sql("DELETE FROM meta");
    // Rows without their secret can never be matched again; do not start over.
    expect(refusal(() => open().reserve("s\0r", "call"))).toBe("unavailable");

    writeFileSync(path, "not a database");
    expect(refusal(() => open().reserve("s\0r", "call"))).toBe("unavailable");
  });
});
