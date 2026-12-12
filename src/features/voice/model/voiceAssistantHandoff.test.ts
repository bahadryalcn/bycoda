import { describe, expect, it } from "vitest";
import {
  isVoiceDurableHandoff,
  voiceHandoffFallback,
  voiceHandoffHeld,
  voiceHandoffOutcome,
  voiceHandoffTaken,
  voiceHandoffWorst,
} from "./voiceAssistantHandoff";

const create = {
  family: "workspace",
  action: "workspace.sessions.create",
  input: { submit: true },
};
const submit = { family: "workspace", action: "workspace.sessions.submit", input: {} };

describe("voiceHandoffOutcome needs positive evidence", () => {
  it("treats empty, unknown and unrecognized results as uncertain, never taken", () => {
    for (const result of [
      {},
      { status: "unknown" },
      { submitted: false },
      null,
      "ok",
      [],
      { ok: true },
    ]) {
      expect(voiceHandoffTaken(result)).toBe(false);
      expect(voiceHandoffOutcome(result)).toBe("uncertain");
    }
    for (const name of ["give_jobs", "submit_work"]) {
      expect(voiceHandoffOutcome({}, name)).toBe("uncertain");
      expect(voiceHandoffOutcome({ status: "unknown" }, name)).toBe("uncertain");
    }
    expect(voiceHandoffOutcome({}, "app_tool_call", submit)).toBe("uncertain");
    expect(voiceHandoffOutcome({ status: "accepted" }, "app_tool_call", create)).toBe("uncertain");
  });

  it("reads give_jobs receipts: started or queued, held, partial, failed and uncertain", () => {
    const row = (status: string, extra = {}) => ({
      id: `j-${status}`,
      title: "t",
      status,
      ...extra,
    });
    const accepted = (...jobs: unknown[]) => ({ status: "accepted", jobs, next: "" });
    expect(voiceHandoffOutcome(accepted(row("running", { started: true })), "give_jobs")).toBe(
      "accepted",
    );
    expect(voiceHandoffOutcome(accepted(row("queued")), "give_jobs")).toBe("accepted");
    expect(voiceHandoffOutcome(accepted(row("queued", { holdReason: "hours" })), "give_jobs")).toBe(
      "held",
    );
    expect(voiceHandoffHeld(accepted(row("paused")), "give_jobs")).toBe(true);
    expect(voiceHandoffOutcome({ status: "awaiting_review", reviewId: "r1" }, "give_jobs")).toBe(
      "held",
    );
    expect(voiceHandoffOutcome({ status: "awaiting_review" }, "give_jobs")).toBe("uncertain");
    expect(
      voiceHandoffOutcome(
        {
          status: "partial",
          jobs: [row("running")],
          unresolved: [{ title: "b", reason: "refused" }],
        },
        "give_jobs",
      ),
    ).toBe("partial");
    expect(voiceHandoffOutcome(accepted(row("running"), row("failed")), "give_jobs")).toBe(
      "partial",
    );
    expect(voiceHandoffOutcome(accepted(row("cancelled")), "give_jobs")).toBe("failed");
    // Accepted without proof of a job, or with a row that is not a receipt, proves nothing.
    expect(voiceHandoffOutcome(accepted(), "give_jobs")).toBe("uncertain");
    expect(voiceHandoffOutcome(accepted({ status: "running" }), "give_jobs")).toBe("uncertain");
    expect(voiceHandoffOutcome(accepted(row("mystery")), "give_jobs")).toBe("uncertain");
    expect(voiceHandoffOutcome({ status: "uncertain", jobs: [row("running")] }, "give_jobs")).toBe(
      "uncertain",
    );
    for (const result of [
      { status: "rejected", error: "Another job proposal is being handled." },
      { status: "refused", accepted: false },
      { status: "cancelled", reason: "no_answer" },
    ])
      expect(voiceHandoffOutcome(result, "give_jobs")).toBe("failed");
    // A repeated exact request dispatched nothing new; it is not proof this turn handed work off.
    expect(voiceHandoffOutcome({ status: "already_started", workId: "w" }, "give_jobs")).toBe(
      "uncertain",
    );
  });

  it("reads submit_work and workspace session results", () => {
    expect(
      voiceHandoffOutcome({ accepted: true, verification: "Read the session." }, "submit_work"),
    ).toBe("accepted");
    expect(voiceHandoffOutcome({ accepted: false }, "submit_work")).toBe("failed");
    expect(voiceHandoffOutcome({ accepted: "yes" }, "submit_work")).toBe("uncertain");
    const base = { action: "workspace.sessions.submit", sessionId: "s1", projectPath: "/p" };
    expect(
      voiceHandoffOutcome({ ...base, status: "accepted", accepted: true }, "app_tool_call", submit),
    ).toBe("accepted");
    expect(
      voiceHandoffOutcome(
        { ...base, status: "accepted", requestId: "r", alreadySubmitted: false },
        "app_tool_call",
        submit,
      ),
    ).toBe("accepted");
    expect(
      voiceHandoffOutcome(
        { ...base, status: "rejected", accepted: false },
        "app_tool_call",
        submit,
      ),
    ).toBe("failed");
    expect(
      voiceHandoffOutcome({ ...base, status: "uncertain", error: "x" }, "app_tool_call", submit),
    ).toBe("uncertain");
    const created = { action: "workspace.sessions.create", sessionId: "s2", projectPath: "/p" };
    expect(
      voiceHandoffOutcome(
        { ...created, status: "accepted", submitted: true },
        "app_tool_call",
        create,
      ),
    ).toBe("accepted");
    expect(
      voiceHandoffOutcome(
        { ...created, status: "accepted", submitted: false, error: "did not accept the work" },
        "app_tool_call",
        create,
      ),
    ).toBe("failed");
    expect(
      voiceHandoffOutcome(
        { ...created, status: "uncertain", submissionId: "r", error: "x" },
        "app_tool_call",
        create,
      ),
    ).toBe("uncertain");
  });

  it("combines several handoffs by the least certain outcome", () => {
    expect(voiceHandoffWorst([])).toBeUndefined();
    expect(voiceHandoffWorst(["accepted", "uncertain"])).toBe("uncertain");
    expect(voiceHandoffWorst(["accepted", "failed"])).toBe("partial");
    expect(voiceHandoffWorst(["accepted", "held"])).toBe("held");
    expect(voiceHandoffWorst(["failed", "failed"])).toBe("failed");
  });
});

describe("isVoiceDurableHandoff", () => {
  it("never treats a quick note or automation as a handoff", () => {
    const job = (extra: Record<string, unknown>) => ({ title: "t", request: "r", ...extra });
    expect(isVoiceDurableHandoff("give_jobs", { jobs: [job({ kind: "project" })] })).toBe(true);
    expect(
      isVoiceDurableHandoff("give_jobs", {
        jobs: [job({ kind: "quick", quickAction: { kind: "note", title: "n", body: "b" } })],
      }),
    ).toBe(false);
    expect(
      isVoiceDurableHandoff("give_jobs", {
        jobs: [job({ kind: "project" }), job({ quickAction: { kind: "automation" } })],
      }),
    ).toBe(false);
    expect(isVoiceDurableHandoff("give_jobs", { jobs: [] })).toBe(false);
    expect(isVoiceDurableHandoff("give_jobs", {})).toBe(false);
  });
});

describe("voiceHandoffFallback", () => {
  it("states each outcome without promising approval, a start or completion", () => {
    for (const language of ["en", "tr"]) {
      const accepted = voiceHandoffFallback("x", language, "accepted");
      const held = voiceHandoffFallback("x", language, "held");
      const partial = voiceHandoffFallback("x", language, "partial");
      const uncertain = voiceHandoffFallback("x", language, "uncertain");
      expect(new Set([accepted, held, partial, uncertain]).size).toBe(4);
      for (const text of [accepted, held, partial, uncertain]) {
        expect(text).not.toMatch(/approv|review|onay|you'll hear|bitince haber|continue|devam et/i);
      }
    }
    expect(voiceHandoffFallback("x", "en", "held")).toContain("hasn't started");
    expect(voiceHandoffFallback("x", "tr", "held")).toContain("henüz başlamadı");
    expect(voiceHandoffFallback("x", "en", "uncertain")).toContain("couldn't confirm");
  });

  it("uses the shared language guess when no language is known", () => {
    expect(voiceHandoffFallback("Testleri bitir lütfen", undefined, "accepted")).toContain(
      "kabul edildi",
    );
    expect(voiceHandoffFallback("Finish the tests", undefined, "accepted")).toContain("accepted");
  });
});
