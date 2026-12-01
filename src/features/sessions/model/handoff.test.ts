import { describe, expect, it } from "vitest";
import {
  appendNextHandoff,
  appendPreparingHandoff,
  appendReadyHandoff,
  buildDeterministicHandoff,
  buildHandoffComposerCard,
  buildOutgoingHandoffPrompt,
  chooseHandoffBrief,
  completeHandoff,
  cancelHandoff,
  consumeHandoff,
  failHandoff,
  finishHandoffDelivery,
  handoffTurnCard,
  hasSessionEdits,
  holdHandoff,
  pendingHandoff,
  pendingHarnessSwitch,
  planComposerSwitch,
  sessionChildHarnesses,
  sessionThroughTurn,
  releaseHandoffSource,
  setPreparingHandoffBrief,
  settleHandoffDelivery,
  startHandoffDelivery,
  isPreparingHandoff,
  shouldAskOutgoingAgent,
  userMessagesAfterHandoff,
  withAccountHandoff,
  withTransferredAccount,
  wrapHandoffPrompt,
} from "./handoff";
import { newSession, type Block, type Session } from "./session";
import { withChatCitations } from "./chatCitation";
import { terminalResultFixture } from "./terminalResult.fixture";

function sessionWith(blocks: Block[], extra?: Partial<Session>): Session {
  return {
    ...newSession("cursor", "/tmp/project"),
    blocks,
    ...extra,
  };
}

describe("planComposerSwitch", () => {
  it("only updates the composer on an empty session", () => {
    expect(planComposerSwitch(newSession("cursor", "/tmp"), "claude")).toEqual({
      kind: "empty",
      forget: "cursor",
    });
  });

  it("arms a handoff for later instead of running it on picker change", () => {
    const session = sessionWith([{ id: "u1", role: "user", text: "hey" }], {
      providerSessionId: "acp-1",
    });
    expect(planComposerSwitch(session, "fx")).toEqual({
      kind: "arm",
      pending: {
        from: "cursor",
        fromModel: session.model,
        fromSettings: session.modelSettings,
        fromProviderSessionId: "acp-1",
      },
    });
  });

  it("keeps the original provider when retargeting before send", () => {
    const session = sessionWith([{ id: "u1", role: "user", text: "hey" }], {
      harness: "fx",
      pendingSwitch: {
        from: "cursor",
        fromModel: "cursor:composer-2",
        fromSettings: {},
        fromProviderSessionId: "acp-1",
      },
    });
    const plan = planComposerSwitch(session, "claude");
    expect(plan).toMatchObject({
      kind: "arm",
      pending: { from: "cursor", fromProviderSessionId: "acp-1" },
    });
  });

  it("reverts to the original provider if the user switches back", () => {
    const session = sessionWith([{ id: "u1", role: "user", text: "hey" }], {
      harness: "fx",
      pendingSwitch: {
        from: "cursor",
        fromModel: "cursor:composer-2",
        fromSettings: {},
        fromProviderSessionId: "acp-1",
      },
    });
    expect(planComposerSwitch(session, "cursor")).toEqual({
      kind: "revert",
      restoreProviderSessionId: "acp-1",
    });
  });
});

describe("deterministic handoff", () => {
  it("recaps the chat and files edited, without a Goal heading", () => {
    const brief = buildDeterministicHandoff(
      sessionWith(
        [
          { id: "u1", role: "user", text: "hey whats up" },
          { id: "a1", role: "assistant", text: "Hey — ready to help." },
          {
            id: "t-read",
            role: "tool",
            text: "Read CHANGELOG.md",
            tool: {
              title: "Read CHANGELOG.md",
              kind: "read",
              preview: { kind: "read", path: "/tmp/project/CHANGELOG.md" },
            },
          },
          {
            id: "t-edit",
            role: "tool",
            text: "Edited src/index.css",
            tool: {
              title: "Edited src/index.css",
              kind: "edit",
              preview: { kind: "write", path: "/tmp/project/src/index.css" },
            },
          },
          { id: "u2", role: "user", text: "add dark mode" },
        ],
        { cwd: "/tmp/project" },
      ),
      "add dark mode",
    );
    expect(brief).not.toMatch(/##\s*Goal/i);
    expect(brief).not.toContain("add dark mode");
    expect(brief).toContain("hey whats up");
    expect(brief).toContain("src/index.css");
    expect(brief).not.toContain("CHANGELOG.md");
  });

  it("labels live task progress separately from an authored plan", () => {
    const brief = buildDeterministicHandoff(
      sessionWith([
        { id: "u1", role: "user", text: "fix it" },
        { id: "tasks", role: "tasks", text: "[x] Inspect\n[~] Implement" },
        { id: "plan", role: "plan", text: "Use two layers." },
      ]),
    );
    expect(brief).toContain("## Plan\nUse two layers.");
    expect(brief).toContain("## Current tasks\n[x] Inspect\n[~] Implement");
  });

  it("names an earlier terminal result instead of its raw marker", () => {
    const text = withChatCitations("Why does [quote1] fail?", [terminalResultFixture]);
    const brief = buildDeterministicHandoff(
      sessionWith([
        { id: "u1", role: "user", text },
        { id: "a1", role: "assistant", text: "A price is wrong." },
        { id: "u2", role: "user", text: "Fix it" },
      ]),
    );
    expect(brief).toContain("Why does pnpm test fail?");
    expect(brief).not.toContain("bycoda-citation:");
  });

  it("never grows past what a handoff card takes", () => {
    const text = "👨‍👩‍👧‍👦".repeat(3_000);
    const brief = buildDeterministicHandoff(
      sessionWith([
        { id: "u1", role: "user", text, ciContext: text },
        { id: "a1", role: "assistant", text },
        { id: "p1", role: "plan", text },
        { id: "t1", role: "tasks", text },
      ]),
    );
    expect(brief.length).toBeLessThanOrEqual(16_000);
    expect(brief.isWellFormed()).toBe(true);
  });

  it("keeps a short recent recap instead of the whole transcript", () => {
    const brief = buildDeterministicHandoff(
      sessionWith([
        { id: "u1", role: "user", text: "first" },
        { id: "a1", role: "assistant", text: "long ".repeat(400) },
        { id: "u2", role: "user", text: "second" },
        { id: "a2", role: "assistant", text: "ok" },
        { id: "u3", role: "user", text: "third" },
        {
          id: "a3",
          role: "assistant",
          text: "Ready to dig into agent-os whenever you are. ".repeat(20),
        },
        { id: "u4", role: "user", text: "fourth" },
      ]),
      "fourth",
    );
    expect(brief).not.toMatch(/##\s*Goal/i);
    expect(brief).not.toContain("fourth");
    expect(brief).toContain("third");
    expect(brief).toContain("earlier messages omitted");
    expect(brief).not.toContain("first");
    expect(brief.length).toBeLessThan(2_100);
  });

  it("does not treat a greeting-only chat as having session edits", () => {
    const session = sessionWith([
      { id: "u1", role: "user", text: "hey" },
      { id: "a1", role: "assistant", text: "hello" },
      {
        id: "t1",
        role: "tool",
        text: "Read src/App.tsx",
        tool: {
          title: "Read src/App.tsx",
          kind: "read",
          preview: { kind: "read", path: "/tmp/project/src/App.tsx" },
        },
      },
    ]);
    expect(hasSessionEdits(session)).toBe(false);
    expect(
      shouldAskOutgoingAgent({
        ...session,
        pendingSwitch: {
          from: "cursor",
          fromModel: session.model,
          fromSettings: {},
          fromProviderSessionId: "acp-1",
        },
      }),
    ).toBe(false);
  });

  it("prefers a long agent recap over the fallback and drops a Goal heading", () => {
    const agent =
      "## Goal\nadd dark mode\n\n## Session so far\nShipped tokens.\n\n## Files edited in this session\n- src/index.css";
    const session = sessionWith([{ id: "u1", role: "user", text: "fallback packet" }]);
    expect(chooseHandoffBrief(agent, session)).toContain("Shipped tokens");
    expect(chooseHandoffBrief(agent, session)).toContain("src/index.css");
    expect(chooseHandoffBrief(agent, session)).not.toMatch(/##\s*Goal/i);
    expect(chooseHandoffBrief("too short", session)).toBe(
      "## Session so far\nUser: fallback packet",
    );
  });
});

describe("handoff block lifecycle", () => {
  const originalSource = () => ({
    from: "claude" as const,
    fromModel: "claude:sonnet",
    fromSettings: { thinking: "high", custom: "" },
    fromProviderSessionId: "claude-thread",
    fromProviderAccountId: "claude-account",
  });

  it("terminalizes failed cleanup while retaining the original source and every chat block", () => {
    const source = originalSource();
    const user: Block = {
      id: "original-user",
      role: "user",
      text: "Preserve this exact request",
      attachments: [
        {
          id: "file",
          kind: "file",
          name: "draft.txt",
          path: "/tmp/draft.txt",
          size: 8,
          mimeType: "text/plain",
        },
      ],
    };
    const error: Block = {
      id: "error",
      role: "system",
      notice: "error",
      text: "Original cleanup unknown",
    };
    const prepared = appendPreparingHandoff(
      sessionWith([user], { harness: "codex", pendingSwitch: source }),
      "claude",
      "codex",
      source,
    );
    const failed = failHandoff(
      { ...prepared, blocks: [...prepared.blocks, error] },
      source,
      error.text,
    );
    expect(isPreparingHandoff(failed)).toBe(false);
    expect(failed.blocks[0]).toBe(user);
    expect(failed.blocks.at(-1)).toBe(error);
    expect(failed.blocks[1].handoff).toMatchObject({
      status: "failed",
      pending: false,
      source,
      error: error.text,
    });
    expect(failed.pendingSwitch).toEqual(source);
    expect(pendingHandoff(failed)).toBeNull();
    expect(planComposerSwitch(failed, "grok")).toEqual({ kind: "arm", pending: source });
    source.fromSettings.thinking = "changed later";
    expect(failed.pendingSwitch?.fromSettings.thinking).toBe("high");
    expect(failed.blocks[1].handoff?.source?.fromSettings.thinking).toBe("high");
  });

  it("recovers failed source provenance after the transient pending plan is gone", () => {
    const source = originalSource();
    const failed = failHandoff(
      appendPreparingHandoff(sessionWith([], { harness: "codex" }), "claude", "codex", source),
      source,
      "cleanup unknown",
    );
    const reopened = { ...failed, pendingSwitch: undefined };
    expect(pendingHarnessSwitch(reopened)).toEqual(source);
    expect(planComposerSwitch(reopened, "grok")).toEqual({ kind: "arm", pending: source });
    expect(sessionChildHarnesses(reopened).sort()).toEqual(["claude", "codex"]);
  });

  it("cancels only preparing work without claiming the incoming provider accepted it", () => {
    const source = originalSource();
    const prepared = appendPreparingHandoff(
      sessionWith([], { harness: "codex", pendingSwitch: source }),
      "claude",
      "codex",
      source,
    );
    const cancelled = cancelHandoff(prepared);
    expect(cancelled.blocks.at(-1)?.handoff).toMatchObject({
      status: "cancelled",
      pending: false,
      source,
    });
    expect(cancelled.pendingSwitch).toEqual(source);
    expect(isPreparingHandoff(cancelled)).toBe(false);
    expect(pendingHandoff(cancelled)).toBeNull();
    expect(cancelHandoff(completeHandoff(prepared, "Existing context"))).toEqual(
      completeHandoff(prepared, "Existing context"),
    );
  });

  it("does not restore the outgoing source after its real cleanup succeeded", () => {
    const source = originalSource();
    const preparing = appendPreparingHandoff(
      sessionWith([], { harness: "codex", pendingSwitch: source }),
      "claude",
      "codex",
      source,
    );
    const released = releaseHandoffSource(preparing);
    const cancelled = cancelHandoff(released);
    expect(cancelled.pendingSwitch).toBeUndefined();
    expect(cancelled.blocks.at(-1)?.handoff?.source).toBeUndefined();
    expect(pendingHarnessSwitch(cancelled)).toBeUndefined();
    expect(
      failHandoff(released, undefined, "Incoming startup failed").pendingSwitch,
    ).toBeUndefined();
  });

  it("keeps a context-only retry packet when outgoing cleanup succeeded before target preparation failed", () => {
    const source = originalSource();
    const preparing = setPreparingHandoffBrief(
      appendPreparingHandoff(
        sessionWith([], { harness: "codex", pendingSwitch: source }),
        "claude",
        "codex",
        source,
      ),
      "The original Claude context and edited files remain available.",
    );
    const failed = failHandoff(
      releaseHandoffSource(preparing),
      undefined,
      "History archive unavailable",
    );
    expect(failed.blocks.at(-1)?.handoff).toMatchObject({ status: "failed", pending: true });
    expect(pendingHarnessSwitch(failed)).toBeUndefined();
    expect(pendingHandoff(failed)).toEqual({
      from: "claude",
      to: "codex",
      text: "The original Claude context and edited files remain available.",
    });
    expect(planComposerSwitch(failed, "grok")).toMatchObject({
      kind: "arm",
      pending: { from: "codex" },
    });
    expect(pendingHandoff(cancelHandoff(releaseHandoffSource(preparing)))?.text).toBe(
      pendingHandoff(failed)?.text,
    );
  });

  it("keeps the inject pending until the incoming harness accepts a turn", () => {
    let session = appendPreparingHandoff(
      sessionWith([{ id: "u1", role: "user", text: "go" }]),
      "cursor",
      "claude",
    );
    session = completeHandoff(session, "Left: tests");
    expect(pendingHandoff(session)?.text).toContain("Left: tests");
    session = consumeHandoff(session);
    expect(pendingHandoff(session)).toBeNull();
  });

  it("keeps a ready divider pending so a failed first turn can retry the wrap", () => {
    const session = appendReadyHandoff(
      sessionWith([{ id: "u1", role: "user", text: "go" }]),
      "cursor",
      "fx",
      "Session so far: go",
    );
    expect(pendingHandoff(session)).toEqual({
      from: "cursor",
      to: "fx",
      text: "Session so far: go",
    });
    const afterFailedSend = {
      ...session,
      blocks: [
        ...session.blocks,
        { id: "u2", role: "user", text: "hey what is this" },
        { id: "e1", role: "system", text: "fx did not start. fx exited" },
      ],
    };
    expect(pendingHandoff(afterFailedSend)?.from).toBe("cursor");
    expect(userMessagesAfterHandoff(afterFailedSend)).toEqual(["hey what is this"]);
  });

  it("tracks the outgoing child while a switch is armed or preparing", () => {
    const armed = sessionWith([{ id: "u1", role: "user", text: "go" }], {
      harness: "claude",
      pendingSwitch: {
        from: "cursor",
        fromModel: "cursor:composer-2",
        fromSettings: {},
      },
    });
    expect(sessionChildHarnesses(armed).sort()).toEqual(["claude", "cursor"]);

    const preparing = {
      ...appendPreparingHandoff(
        sessionWith([{ id: "u1", role: "user", text: "go" }]),
        "cursor",
        "claude",
      ),
      harness: "claude" as const,
    };
    expect(sessionChildHarnesses(preparing).sort()).toEqual(["claude", "cursor"]);
  });
});

describe("sessionThroughTurn", () => {
  it("keeps blocks through the chosen turn and drops later ones", () => {
    const first: Block[] = [
      { id: "u1", role: "user", text: "go" },
      { id: "a1", role: "assistant", text: "working" },
    ];
    const later: Block[] = [{ id: "u2", role: "user", text: "keep going" }];
    const session = sessionWith([...first, ...later]);
    expect(sessionThroughTurn(session, first).blocks).toEqual(first);
  });

  it("returns the session when the turn is not in the transcript", () => {
    const session = sessionWith([{ id: "u1", role: "user", text: "go" }]);
    expect(
      sessionThroughTurn(session, [{ id: "missing", role: "user", text: "go" }]).blocks,
    ).toEqual(session.blocks);
  });
});

describe("handoff composer card", () => {
  it("keeps the recap and a short request for the chip", () => {
    expect(
      buildHandoffComposerCard({
        from: "claude",
        to: "codex",
        brief: "Session so far: footer",
        userRequest: "  fix the footer\nplease  ",
        files: ["a.ts", "b.ts"],
      }),
    ).toEqual({
      from: "claude",
      to: "codex",
      brief: "Session so far: footer",
      request: "fix the footer please",
      files: 2,
    });
  });

  it("drops empty request and file fields on the transcript card", () => {
    expect(
      handoffTurnCard(
        buildHandoffComposerCard({
          from: "cursor",
          to: "pi",
          brief: "hello",
          userRequest: "   ",
          files: [],
        }),
      ),
    ).toEqual({ from: "cursor", to: "pi", kind: "handoff" });
  });
});

describe("wrapHandoffPrompt", () => {
  it("leads with the user request and says this is not a new session", () => {
    const prompt = wrapHandoffPrompt("Session so far: hello", "cursor", "do the sidebar");
    expect(prompt).toContain("not a new session");
    expect(prompt).toContain("do the sidebar");
    expect(prompt).toContain("Cursor");
    expect(prompt.indexOf("do the sidebar")).toBeLessThan(prompt.indexOf("Session so far"));
  });

  it("does not forward a Goal heading in the recap", () => {
    const prompt = wrapHandoffPrompt(
      "## Goal\nhey whats happening\n\n## Session so far\nUser: hey",
      "cursor",
      "hey whats happening",
    );
    expect(prompt).toContain("hey whats happening");
    expect(prompt).toContain("Session so far");
    expect(prompt).not.toMatch(/##\s*Goal/i);
  });

  it("includes user messages sent after the switch when retrying", () => {
    const prompt = wrapHandoffPrompt("## Session so far\nhey what is this", "cursor", "hello", [
      "hey what is this",
    ]);
    expect(prompt).toContain("hello");
    expect(prompt).toContain("hey what is this");
    expect(prompt).toContain("before this message");
  });

  it("tells the outgoing agent not to inspect git", () => {
    expect(buildOutgoingHandoffPrompt("add dark mode")).toContain("Do not run git");
    expect(buildOutgoingHandoffPrompt("add dark mode")).toContain("add dark mode");
    expect(buildOutgoingHandoffPrompt("add dark mode")).toContain(
      "Do not paste the whole transcript",
    );
    expect(buildOutgoingHandoffPrompt("add dark mode")).not.toContain("Goal (the user request)");
  });
});

describe("account switch within one harness", () => {
  const limited = (extra?: Partial<Session>) =>
    sessionWith(
      [
        { id: "u1", role: "user", text: "fix the parser" },
        { id: "a1", role: "assistant", text: "Parser fixed in two places." },
      ],
      {
        harness: "claude",
        providerSessionId: "thread-1",
        providerAccountId: "account-a",
        usageLimit: {},
        ...extra,
      },
    );

  it("keeps the provider thread when the transcript moved with the account", () => {
    const next = withTransferredAccount(limited(), "account-b");
    expect(next.providerAccountId).toBe("account-b");
    expect(next.providerSessionId).toBe("thread-1");
    expect(next.usageLimit).toBeUndefined();
    expect(pendingHandoff(next)).toBeNull();
  });

  it("falls back to a deterministic recap that rides the next send", () => {
    const next = withAccountHandoff(limited(), "account-b");
    expect(next.providerAccountId).toBe("account-b");
    expect(next.providerSessionId).toBeUndefined();
    expect(next.usageLimit).toBeUndefined();
    const pending = pendingHandoff(next);
    expect(pending).toMatchObject({ from: "claude", to: "claude" });
    expect(pending?.text).toContain("fix the parser");
    expect(pending?.text).toContain("Parser fixed in two places.");
  });

  it("names the account move rather than a harness handoff", () => {
    const prompt = wrapHandoffPrompt("recap", "claude", "go on", [], "claude");
    expect(prompt).toContain("moved to a different Claude Code account");
    expect(wrapHandoffPrompt("recap", "claude", "go on")).toContain("handed off from Claude Code");
  });
});

describe("handoff from a usage-limited harness", () => {
  const edited = (extra?: Partial<Session>) =>
    sessionWith(
      [
        { id: "u1", role: "user", text: "edit it" },
        {
          id: "t1",
          role: "tool",
          text: "Edit src/a.ts",
          tool: { kind: "edit", title: "Edit src/a.ts" },
        } as Block,
      ],
      { providerSessionId: "acp-1", ...extra },
    );

  it("asks the outgoing agent when it is healthy", () => {
    expect(shouldAskOutgoingAgent(edited())).toBe(true);
  });

  it("uses the deterministic packet when the saved outgoing provider/model pair is corrupt", () => {
    const session = edited({
      harness: "antigravity",
      model: "antigravity:gemini-3.8-flash-high",
      pendingSwitch: {
        from: "codex",
        fromModel: "antigravity:gemini-3.8-flash-high",
        fromSettings: {},
        fromProviderSessionId: "codex-thread",
      },
    });
    expect(shouldAskOutgoingAgent(session)).toBe(false);
    expect(chooseHandoffBrief("", session)).toContain("User: edit it");
    expect(
      shouldAskOutgoingAgent({
        ...session,
        pendingSwitch: {
          ...session.pendingSwitch!,
          fromModel: "codex:gpt-6.1-sol",
        },
      }),
    ).toBe(true);
  });

  it("never asks a limited agent, even after the limit was cleared by the switch", () => {
    expect(shouldAskOutgoingAgent(edited({ usageLimit: {} }))).toBe(false);
    const armed = planComposerSwitch(edited({ usageLimit: {} }), "fx");
    expect(armed).toMatchObject({
      kind: "arm",
      pending: { fromUsageLimited: true },
    });
    if (armed.kind !== "arm") throw new Error("expected arm");
    expect(shouldAskOutgoingAgent(edited({ harness: "fx", pendingSwitch: armed.pending }))).toBe(
      false,
    );
  });
});

describe("the delivery of a handoff", () => {
  const ready = () => appendReadyHandoff(sessionWith([]), "cursor", "fx", "Shop context");
  const held = () => holdHandoff(ready(), "run");

  it("goes along with a newer handoff when it waits again, but not once it was sent", () => {
    const waiting = settleHandoffDelivery(held(), "run").session;
    const next = appendNextHandoff(waiting, "fx", "claude", "Newer recap");
    expect(pendingHandoff(next)?.text).toBe("Newer recap\n\nShop context");
    expect(next.blocks.filter((block) => block.handoff?.pending)).toHaveLength(1);
    const sent = finishHandoffDelivery(held(), "run");
    expect(pendingHandoff(appendNextHandoff(sent, "fx", "claude", "Newer recap"))?.text).toBe(
      "Newer recap",
    );
  });

  it("takes the handoff out of the next message", () => {
    expect(pendingHandoff(held())).toBeNull();
    const none = sessionWith([]);
    expect(holdHandoff(none, "run")).toBe(none);
  });

  it("makes a handoff that was certainly not sent wait again", () => {
    for (const { session, notice } of [
      settleHandoffDelivery(held(), "run"),
      settleHandoffDelivery(startHandoffDelivery(held(), "run"), "run", true),
    ]) {
      expect(notice).toBeUndefined();
      expect(pendingHandoff(session)?.text).toBe("Shop context");
      // A later run can take it again.
      expect(pendingHandoff(holdHandoff(session, "next"))).toBeNull();
    }
  });

  it("never sends a handoff again that may have been sent, and says so", () => {
    const { session, notice } = settleHandoffDelivery(startHandoffDelivery(held(), "run"), "run");
    expect(pendingHandoff(session)).toBeNull();
    expect(notice).toContain("may not have reached the agent");
    expect(settleHandoffDelivery(session, "run")).toEqual({ session });
  });

  it("says nothing once the provider has accepted it", () => {
    const sent = finishHandoffDelivery(startHandoffDelivery(held(), "run"), "run");
    expect(settleHandoffDelivery(sent, "run")).toEqual({ session: sent });
    expect(pendingHandoff(sent)).toBeNull();
  });

  it("leaves a newer handoff as it is and says that the older one was not sent", () => {
    const newer = appendReadyHandoff(held(), "fx", "claude", "Newer context");
    const { session, notice } = settleHandoffDelivery(newer, "run");
    expect(pendingHandoff(session)?.text).toBe("Newer context");
    expect(session.blocks.filter((block) => block.handoff?.pending)).toHaveLength(1);
    expect(notice).toContain("a newer handoff replaced it");
  });

  it("changes nothing for another run", () => {
    const session = held();
    expect(settleHandoffDelivery(session, "other")).toEqual({ session });
    expect(settleHandoffDelivery(session, undefined)).toEqual({ session });
    expect(startHandoffDelivery(session, "other")).toBe(session);
    expect(finishHandoffDelivery(session, "other")).toBe(session);
  });
});
