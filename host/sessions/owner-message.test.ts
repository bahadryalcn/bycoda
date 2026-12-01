import { describe, expect, it, vi } from "vitest";
import { PROJECTLESS_PROJECT_ID } from "../../src/shared/model/host-contracts/projectless-sessions";
import { withChatCitations } from "../../src/features/sessions/model/chatCitation";
import type { SavedCrewAgent } from "../../src/features/crews/public/handles";
import { createMessageReferences, expandOwnerCommand, namedReferences } from "./owner-message";

const note = (slug: string, body: string) => ({ id: `id-${slug}`, slug, title: slug, body });
const none = {
  noteBySlug: async () => null,
  files: async () => [],
  checkServer: async () => "saved" as const,
  noteImage: async () => ({ path: "/data/a.png", mimeType: "image/png", size: 1 }),
  crewLibrary: async () => ({ agents: [], definitions: [] }),
  delegate: async () => undefined,
};

it("expands a work command, and only /subagents in Plan mode", () => {
  expect(expandOwnerCommand("/epic Rebuild")).toContain("epics.create");
  expect(expandOwnerCommand("/crew:Review Check")).toContain("bycoda handles the command itself");
  // Without a name or request, the Host says what is missing; the model never gets the bare text.
  expect(expandOwnerCommand("/crew")).toContain("bycoda handles the command itself");
  expect(expandOwnerCommand("/epic Rebuild", "plan")).toBe("/epic Rebuild");
  expect(expandOwnerCommand("/subagents Check", "plan")).toContain("Delegation requested");
});

it("leaves every other text alone", () => {
  for (const text of [
    "Rebuild",
    "Use /epic later",
    "/epic",
    "/subagents",
    // The app handles these itself; no message may stand in for them.
    "/task Rebuild",
    "/automation Every day",
  ])
    expect(expandOwnerCommand(text)).toBe(text);
});

it("gives a provider its own command under the provider's name for it", () => {
  // `/compact` alone is bycoda's command, so the menu writes the provider's as `/pi:compact`.
  expect(expandOwnerCommand("/pi:compact now", undefined, "pi")).toBe("/compact now");
  expect(expandOwnerCommand("/pi:compact now", undefined, "claude")).toBe("/pi:compact now");
});

it("adds each note the text refers to once, names unknown ones and skips quoted ones", async () => {
  const notes: Record<string, ReturnType<typeof note>> = {
    plan: note("plan", " Step one \n"),
    auth: note("auth", "Use a cookie."),
  };
  const noteBySlug = vi.fn(async (slug: string) => notes[slug] ?? null);
  const references = createMessageReferences({ ...none, noteBySlug });
  expect(
    await references.notes("> @note/hidden\nRead @notes:plan, @note/plan, @note/gone, @note/auth"),
  ).toBe(
    'Referenced note "plan":\n\nStep one\nReferenced note "auth":\n\nUse a cookie.\nThese notes do not exist on this computer. Tell the owner: @notes:gone',
  );
  expect(noteBySlug.mock.calls.map(([slug]) => slug)).toEqual(["plan", "gone", "auth"]);
  expect(await references.notes("No references")).toBe("");
});

it("names the real path of a short or encoded file label", async () => {
  const files = vi.fn(async () => ["src/chrome/Composer.tsx", "docs/read me.md", "a/b.ts"]);
  const references = createMessageReferences({ ...none, files });
  expect(await references.files("See @Composer.tsx, @docs/read-me.md and @a/b.ts", "/p")).toBe(
    [
      "Referenced with @ above:",
      "- @Composer.tsx → src/chrome/Composer.tsx",
      "- @docs/read-me.md → docs/read me.md",
    ].join("\n"),
  );
  expect(files).toHaveBeenCalledExactlyOnceWith("/p");
  expect(await references.files("See @missing.ts", "/p")).toContain("@missing.ts");
});

it("does not list files for a text without a file reference", async () => {
  const files = vi.fn(async () => ["plan"]);
  const references = createMessageReferences({ ...none, files });
  expect(await references.files("Mail me@example.com about @note/plan", "/p")).toBe("");
  expect(files).not.toHaveBeenCalled();
});

it("names the work items and saved servers a text refers to", () => {
  expect(
    namedReferences("Compare @jira:SHOP-12 with @gh:acme/shop#7 on @srv:build-1. Not `@srv:x`."),
  ).toEqual([
    "Referenced work items: @jira:SHOP-12, @gh:acme/shop#7. Read their details with the inbox tools when you need them.",
    "Saved server references (resolve by id using servers.get): build-1",
  ]);
  expect(namedReferences("Nothing here")).toEqual([]);
  // A checked result replaces the unchecked ids, also when it is empty.
  expect(namedReferences("On @srv:build-1", "Checked")).toEqual(["Checked"]);
  expect(namedReferences("On @srv:build-1", "")).toEqual([]);
});

describe("crew mentions", () => {
  const agent = { id: "agent-1", name: "Reviewer", handle: "reviewer" } as SavedCrewAgent;
  const definition = { id: "crew-1", name: "Release crew", agents: [agent] } as never;
  const session = { id: "chat", projectId: "project" };
  const setup = () => {
    const delegate = vi.fn(async (_target: unknown, input: { requestId: string }) => input && "r1");
    const crewLibrary = vi.fn(async () => ({ agents: [agent], definitions: [definition] }));
    return {
      delegate,
      crewLibrary,
      references: createMessageReferences({ ...none, crewLibrary, delegate }),
    };
  };

  it("hands the message to each named member and crew, and tells the agent", async () => {
    const { references, delegate } = setup();
    expect(
      await references.crews(
        { id: "message", text: "Ask @reviewer and @release-crew, not `@reviewer`" },
        session,
      ),
    ).toBe(
      "Delegated to @reviewer (task r1); results will appear here.\nDelegated to @release-crew (run r1); results will appear here.",
    );
    expect(delegate.mock.calls.map(([target, input]) => [target, input])).toEqual([
      [
        expect.objectContaining({ kind: "member", id: "agent-1" }),
        expect.objectContaining({
          projectId: "project",
          sessionId: "chat",
          prompt: "Ask @reviewer and @release-crew, not `@reviewer`",
        }),
      ],
      [expect.objectContaining({ kind: "crew", id: "crew-1" }), expect.anything()],
    ]);
  });

  it("repeats the same valid request id for the same message only", async () => {
    const { references, delegate } = setup();
    const text = "Ask @reviewer and @release-crew";
    await references.crews({ id: "message", text }, session);
    await references.crews({ id: "message", text }, session);
    await references.crews({ id: "other", text }, session);
    const ids = delegate.mock.calls.map(([, input]) => input.requestId);
    expect(ids.slice(0, 2)).toEqual(ids.slice(2, 4));
    expect(new Set(ids).size).toBe(4);
    // `crews.start` refuses any other shape.
    for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
  });

  it("tells the agent about a failure and still hands the rest over", async () => {
    const { references, delegate } = setup();
    delegate.mockRejectedValueOnce(new Error("The crew is full"));
    expect(
      await references.crews({ id: "message", text: "Ask @reviewer and @release-crew" }, session),
    ).toBe(
      "Could not delegate to @reviewer: The crew is full. Tell the owner and do not start this work yourself.\nDelegated to @release-crew (run r1); results will appear here.",
    );
  });

  it("starts nothing without a mention, in quoted content, or outside a project", async () => {
    const { references, delegate, crewLibrary } = setup();
    await references.crews({ id: "message", text: "No mention" }, session);
    await references.crews(
      { id: "message", text: "@reviewer" },
      { id: "chat", projectId: PROJECTLESS_PROJECT_ID },
    );
    expect(crewLibrary).not.toHaveBeenCalled();
    expect(
      await references.crews({ id: "message", text: "> @reviewer\nmail@reviewer" }, session),
    ).toBe("");
    expect(delegate).not.toHaveBeenCalled();
  });
});

it("ignores references inside quoted content", async () => {
  const noteBySlug = vi.fn(async (slug: string) => note(slug, "secret"));
  const files = vi.fn(async () => ["src/App.tsx"]);
  const references = createMessageReferences({ ...none, noteBySlug, files });
  const text = withChatCitations("Explain this", [
    {
      version: 1,
      id: "quote",
      sessionId: "chat",
      blockId: "block",
      text: "see @note/private and @App.tsx",
      sourceText: "see @note/private and @App.tsx",
      occurrence: 0,
      comment: "",
    },
  ]);
  expect(await references.notes(text)).toBe("");
  expect(await references.files(text, "/p")).toBe("");
  expect(noteBySlug).not.toHaveBeenCalled();
  expect(files).not.toHaveBeenCalled();
});
