import { expect, it, vi } from "vitest";
import { withChatCitations } from "../../src/features/sessions/model/chatCitation";
import {
  createMessageReferences,
  expandOwnerCommand,
  readOutsideReferences,
} from "./owner-message";

const note = (slug: string, body: string) => ({ id: `id-${slug}`, slug, title: slug, body });
const none = {
  noteBySlug: async () => null,
  files: async () => ({ paths: [], complete: true }),
  checkServer: async () => "saved" as const,
  noteImage: async () => ({ path: "/data/a.png", mimeType: "image/png", size: 1 }),
  readWorkItems: async () => [],
};
const chat = { id: "chat", cwd: "/shop", harness: "claude" as const, projectId: "shop" };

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
  const files = vi.fn(async () => ({
    paths: ["src/chrome/Composer.tsx", "docs/read me.md", "a/b.ts"],
    complete: true,
  }));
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
  const files = vi.fn(async () => ({ paths: ["plan"], complete: true }));
  const references = createMessageReferences({ ...none, files });
  expect(await references.files("Mail me@example.com about @note/plan", "/p")).toBe("");
  expect(files).not.toHaveBeenCalled();
});

it("ignores references inside quoted content", async () => {
  const noteBySlug = vi.fn(async (slug: string) => note(slug, "secret"));
  const files = vi.fn(async () => ({ paths: ["src/App.tsx"], complete: true }));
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

it("reads the work items the owner typed, for this chat, and none in quoted content", async () => {
  const readWorkItems = vi.fn(async () => [{ kind: "issue" as const, body: "Description" }]);
  const references = createMessageReferences({ ...none, readWorkItems });
  const stop = new AbortController().signal;
  const quote = "see @jira:HIDDEN-1";
  const text = withChatCitations("Fix @jira:SHOP-12", [
    {
      version: 1,
      id: "quote",
      sessionId: "chat",
      blockId: "block",
      text: quote,
      sourceText: quote,
      occurrence: 0,
      comment: "",
    },
  ]);
  const details = await references.workItems(text, chat, stop);
  expect(details).toContain("Description");
  expect(details).not.toContain("HIDDEN");
  expect(readWorkItems).toHaveBeenCalledExactlyOnceWith(
    [expect.objectContaining({ provider: "jira", ref: "SHOP-12" })],
    chat,
    stop,
  );
});

it("asks the other programs at the same time", async () => {
  let answer!: (text: string) => void;
  const lookup = {
    servers: vi.fn(() => new Promise<string>((resolve) => (answer = resolve))),
    workItems: vi.fn(async () => "Details"),
  };
  const read = readOutsideReferences(lookup, "Fix it", chat, () => true);
  expect(lookup.servers).toHaveBeenCalledOnce();
  expect(lookup.workItems).toHaveBeenCalledOnce();
  answer("Servers");
  expect(await read).toEqual({ servers: "Servers", workItems: "Details" });
});

it("ends the server check too when the message is not sent any more", async () => {
  vi.useFakeTimers();
  try {
    let current = true;
    let stop: AbortSignal | undefined;
    const lookup = {
      servers: (_text: string, _session: object, signal: AbortSignal) => {
        stop = signal;
        return new Promise<string>(() => {});
      },
      workItems: async () => "",
    };
    const read = readOutsideReferences(lookup, "Fix it", chat, () => current);
    current = false;
    await vi.advanceTimersByTimeAsync(100);
    expect(await read).toBeNull();
    expect(stop?.aborted).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it("stops waiting soon after the message is not sent any more", async () => {
  vi.useFakeTimers();
  try {
    let current = true;
    let stop: AbortSignal | undefined;
    const lookup = {
      servers: async () => "",
      workItems: vi.fn((_text: string, _chat: object, signal: AbortSignal) => {
        stop = signal;
        return new Promise<string>(() => {});
      }),
    };
    const read = readOutsideReferences(lookup, "Fix it", chat, () => current);
    current = false;
    await vi.advanceTimersByTimeAsync(100);
    expect(await read).toBeNull();
    expect(stop?.aborted).toBe(true);
    expect(await readOutsideReferences(lookup, "Fix it", chat, () => current)).toBeNull();
    expect(lookup.workItems).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});
