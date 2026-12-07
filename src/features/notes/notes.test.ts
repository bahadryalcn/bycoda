import { describe, expect, it } from "vitest";
import { setLanguagePreference } from "../../shared/i18n";
import {
  deleteNote,
  appendNoteReference,
  composeNoteMessage,
  isNoteMentionPath,
  noteCardMeta,
  noteMentionLabel,
  notePreview,
  noteSourceProject,
  notesAsProjectFiles,
  normalizeNoteTags,
  noteTitle,
  noteTitleError,
  upsertNote,
  rankNoteFiles,
  type Note,
  withoutAssistantNotes,
  type NoteMetadata,
} from "./notes";
import { noteReferences, noteSlugsInText } from "./noteContext";

function note(partial: Partial<Note> & Pick<Note, "id" | "slug" | "title">): Note {
  return {
    body: "",
    tags: [],
    createdAt: 1,
    updatedAt: 1,
    ...partial,
  };
}

describe("noteTitle", () => {
  it("rejects oversized explicit writes before invoking persistence", async () => {
    await expect(
      upsertNote({ id: "new", title: "😀".repeat(201), body: "Keep body", tags: [] }),
    ).rejects.toThrow("at most 200 characters");
  });
  it("validates the 200 Unicode scalar title boundary before persistence", () => {
    expect(noteTitleError("a".repeat(200))).toBeUndefined();
    expect(noteTitleError("a".repeat(201))).toContain("200");
    expect(noteTitleError("😀".repeat(200))).toBeUndefined();
    expect(noteTitleError("😀".repeat(201))).toContain("200");
  });
  it("uses the first heading", () => {
    expect(noteTitle("intro\n# Auth approach\n\nbody")).toBe("Auth approach");
  });

  it("falls back to the first prose line", () => {
    expect(noteTitle("Ship the notes overlay first.")).toBe("Ship the notes overlay first.");
  });

  it("returns Untitled when empty", () => {
    expect(noteTitle("   \n```\ncode\n```\n")).toBe("Untitled");
  });
});

describe("normalizeNoteTags", () => {
  it("normalizes, deduplicates, and drops empty tags", () => {
    expect(normalizeNoteTags([" Ideas ", "#Project Docs", "ideas", "###"])).toEqual([
      "ideas",
      "project-docs",
    ]);
  });
});

describe("astral characters at a cut", () => {
  const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  it("never leaves half an emoji in a tag cut at 48 units", () => {
    const [tag] = normalizeNoteTags([`${"a".repeat(47)}🚀`]);
    expect(tag).toBe("a".repeat(47));
    expect(lone.test(tag!)).toBe(false);
  });

  it("never leaves half an emoji in a title cut at 200 units", () => {
    expect(lone.test(noteTitle(`# ${"a".repeat(199)}🚀`))).toBe(false);
    expect(lone.test(noteTitle(`${"a".repeat(199)}🚀`))).toBe(false);
  });
});

describe("notePreview", () => {
  it("skips the title heading", () => {
    expect(notePreview("# Auth\n\nKeep it global.", "Auth")).toBe("Keep it global.");
  });
});

describe("noteSourceProject", () => {
  it("uses the folder name", () => {
    expect(noteSourceProject("/Users/me/code/agent-terminal")).toBe("agent-terminal");
  });

  it("returns null when there is no project", () => {
    expect(noteSourceProject(undefined)).toBeNull();
    expect(noteSourceProject("~")).toBeNull();
    expect(noteSourceProject("/")).toBeNull();
  });
});

describe("note mentions", () => {
  it("leaves quoted note references literal while collecting active mentions", () => {
    expect(
      noteSlugsInText(
        "> Example @note/private\r\n   >> @note/nested\r\n> @note/auth\r\nUse @note/auth and @note/plan.",
      ),
    ).toEqual(["auth", "plan"]);
    expect(noteSlugsInText("> @note/private")).toEqual([]);
  });
  it("collects unique @note/slug tokens", () => {
    expect(noteSlugsInText("See @note/auth and @note/auth plus @note/plan-2.")).toEqual([
      "auth",
      "plan-2",
    ]);
  });

  it("resolves scoped notes and deduplicates legacy references to the same note", () => {
    expect(
      noteSlugsInText("> @notes:hidden\nRead @notes:auth and @note/auth, then @notes:plan-2."),
    ).toEqual(["auth", "plan-2"]);
    expect(noteSlugsInText("@notes: @crews:auth")).toEqual([]);
  });

  it("writes each referenced note with its title and full body", () => {
    expect(
      noteReferences([
        { title: "Auth", body: "Use a cookie.\n" },
        { title: " ", body: "Second" },
      ]),
    ).toBe('Referenced note "Auth":\n\nUse a cookie.\nReferenced note "Untitled":\n\nSecond');
    expect(noteReferences([])).toBe("");
  });

  it("maps notes to mention files", () => {
    const files = notesAsProjectFiles([note({ id: "abc", slug: "auth", title: "Auth" })]);
    expect(files[0]).toEqual({
      name: "Auth",
      path: "note:abc",
      relative: "note/auth",
    });
    expect(isNoteMentionPath(files[0]!.path)).toBe(true);
    expect(noteMentionLabel(note({ id: "abc", slug: "auth", title: "Auth" }))).toBe("note/auth");
  });
});

describe("composeNoteMessage", () => {
  const card = {
    id: "n1",
    slug: "auth",
    title: "Auth",
    body: "Use a cookie.",
  };

  it("sends a lead-in plus the note when the textarea is empty", () => {
    expect(composeNoteMessage(card, "  ")).toBe(
      'Use this note.\n\n---\nReferenced note "Auth":\n\nUse a cookie.',
    );
  });

  it("keeps the user's message and appends the note", () => {
    expect(composeNoteMessage(card, "Start with the cookie.")).toBe(
      'Start with the cookie.\n\n---\nReferenced note "Auth":\n\nUse a cookie.',
    );
  });

  it("passes the draft through when there is no card", () => {
    expect(composeNoteMessage(undefined, " hello ")).toBe("hello");
  });
});

describe("noteCardMeta", () => {
  it("drops the body so the thread chip can persist without the prompt dump", () => {
    expect(
      noteCardMeta({
        id: "n1",
        slug: "overview",
        title: "Overview",
        body: "long secret body",
        sourceCwd: "/tmp/project",
      }),
    ).toEqual({
      id: "n1",
      slug: "overview",
      title: "Overview",
      sourceCwd: "/tmp/project",
    });
  });
});

describe("appendNoteReference", () => {
  it("separates from existing draft text", () => {
    expect(appendNoteReference("hello", "Auth", "Use a cookie.")).toBe(
      "hello\n\nNote: Auth\n\nUse a cookie.\n\n",
    );
    expect(appendNoteReference("", "Auth", "Use a cookie.")).toBe(
      "Note: Auth\n\nUse a cookie.\n\n",
    );
  });
});

describe("rankNoteFiles", () => {
  const notes = [
    note({ id: "a", slug: "alpha", title: "Alpha", updatedAt: 2 }),
    note({ id: "b", slug: "beta", title: "Beta plan", updatedAt: 3 }),
  ];

  it("keeps recency order without a query", () => {
    expect(rankNoteFiles(notes, "").map((file) => file.path)).toEqual(["note:b", "note:a"]);
  });

  it("fuzzy-matches titles", () => {
    expect(rankNoteFiles(notes, "plan").map((file) => file.path)).toEqual(["note:b"]);
  });

  it("fuzzy-matches tags", () => {
    const tagged = [
      note({
        id: "a",
        slug: "reference",
        title: "Reference",
        tags: ["important-links"],
      }),
    ];
    expect(rankNoteFiles(tagged, "important").map((file) => file.path)).toEqual(["note:a"]);
  });
});

describe("noteMentionLabel", () => {
  it("prefixes the slug", () => {
    expect(noteMentionLabel(note({ id: "n", slug: "auth", title: "Auth" }))).toBe("note/auth");
  });
});

describe("withoutAssistantNotes", () => {
  const note = (id: string, extra: Partial<NoteMetadata>): NoteMetadata => ({
    id,
    slug: id,
    title: id,
    tags: [],
    createdAt: 1,
    updatedAt: 1,
    ...extra,
  });

  it("hides only the voice assistant's unscoped notebook notes", () => {
    const notes = [
      note("assistant", { tags: ["assistant"] }),
      note("owner", { tags: ["idea"] }),
      note("project", { tags: ["assistant"], sourceCwd: "/repo" }),
      note("session", { tags: ["assistant"], sourceSessionId: "s1" }),
    ];
    expect(withoutAssistantNotes(notes).map((item) => item.id)).toEqual([
      "owner",
      "project",
      "session",
    ]);
  });
});

describe("note operation feedback", () => {
  it("localizes the stale-delete refusal before persistence", async () => {
    await setLanguagePreference("tr");
    try {
      await expect(deleteNote("note-1")).rejects.toThrow("Silmeden önce bu notu yenileyin.");
    } finally {
      await setLanguagePreference("en");
    }
  });
});
