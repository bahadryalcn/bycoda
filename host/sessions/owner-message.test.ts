import { expect, it, vi } from "vitest";
import { withChatCitations } from "../../src/features/sessions/model/chatCitation";
import { createMessageReferences, expandOwnerCommand, namedReferences } from "./owner-message";

const note = (slug: string, body: string) => ({ id: `id-${slug}`, slug, title: slug, body });
const none = {
  noteBySlug: async () => null,
  files: async () => [],
  checkServer: async () => "saved" as const,
  noteImage: async () => ({ path: "/data/a.png", mimeType: "image/png", size: 1 }),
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
    namedReferences("Compare @jira:SHOP-12 with @gh:acme/shop#7 on @srv:build-1.", "Checked"),
  ).toEqual([
    "Referenced work items: @jira:SHOP-12, @gh:acme/shop#7. Read their details with the inbox tools when you need them.",
    "Checked",
  ]);
  expect(namedReferences("Nothing here", "")).toEqual([]);
  // Only checked servers are named.
  expect(namedReferences("On @srv:build-1", "")).toEqual([]);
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
