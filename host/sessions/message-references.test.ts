import { afterEach, expect, it, vi } from "vitest";
import {
  REFERENCE_LIMITS,
  resolveFiles,
  resolveNoteImages,
  resolveNotes,
  resolveServers,
  type ServerCheck,
} from "./message-references";

afterEach(() => vi.restoreAllMocks());

const note = (slug: string, body = slug) => ({ id: `id-${slug}`, slug, title: slug, body });

it("names a deleted note and reads each note once", async () => {
  const bySlug = vi.fn(async (slug: string) => (slug === "gone" ? null : note(slug)));
  const text = await resolveNotes("(@notes:plan) @note/plan @notes:gone `@notes:code`", bySlug);
  expect(text).toBe(
    'Referenced note "plan":\n\nplan\nThese notes do not exist on this computer. Tell the owner: @notes:gone',
  );
  expect(bySlug).toHaveBeenCalledTimes(2);
});

it("bounds the notes' number and text, and says so", async () => {
  const long = await resolveNotes("@notes:a @notes:b", async (slug) =>
    note(slug, "x".repeat(REFERENCE_LIMITS.noteCharacters - 1)),
  );
  expect(long.match(/x/g)).toHaveLength(REFERENCE_LIMITS.noteCharacters);
  expect(long).toContain("This note was cut to fit");

  const bySlug = vi.fn(async (slug: string) => note(slug));
  const many = Array.from({ length: REFERENCE_LIMITS.notes + 2 }, (_, i) => `@notes:n${i}`);
  expect(await resolveNotes(many.join(" "), bySlug)).toContain("2 more were not added");
  expect(bySlug).toHaveBeenCalledTimes(REFERENCE_LIMITS.notes);
});

it("names missing files and folders, but not people or packages", async () => {
  const list = async () => ["src/App.tsx"];
  const text = await resolveFiles(
    "@App.tsx @src/Gone.tsx, @old/ @types/node @reviewer @notes:plan @srv:build `@x.ts`",
    "/shop",
    list,
  );
  expect(text).toContain("- @App.tsx → src/App.tsx");
  expect(text).toContain("@src/Gone.tsx, @old/.");
  for (const other of ["types/node", "reviewer", "plan", "build", "x.ts"])
    expect(text).not.toContain(other);
});

it("says when the project's files could not be listed", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const list = async () => {
    throw new Error("offline");
  };
  expect(await resolveFiles("@src/App.tsx", "/shop", list)).toContain("could not be listed");
  expect(await resolveFiles("@reviewer", "/shop", list)).toBe("");
});

it("separates saved, removed and unchecked servers", async () => {
  const check = vi.fn(async (id: string): Promise<ServerCheck> => {
    if (id === "offline") throw new Error("offline");
    return id === "gone" ? "missing" : "saved";
  });
  const text = await resolveServers("@srv:build @server:build @srv:gone @srv:offline", check);
  const [saved, missing, unknown] = text.split("\n");
  expect(saved).toBe("Saved server references (resolve by id using servers.get): build");
  expect(missing).toMatch(/do not exist.*: gone$/);
  expect(unknown).toMatch(/could not be checked.*: offline$/);
  expect(check).toHaveBeenCalledTimes(3);
});

it("attaches each image of the named notes once, within the message's limit", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const asset = (name: string) => `/note-assets/n1/${name}.png`;
  const body = ["a", "a", "b", "gone"].map((name) => `![${name}](${asset(name)})`).join(" ");
  const ports = {
    bySlug: async (slug: string) => (slug === "plan" ? note(slug, body) : null),
    image: async (path: string) => {
      if (path === asset("gone")) throw new Error("Note image was not found");
      return { path: `/data${path}`, mimeType: "image/png", size: 10 };
    },
  };
  const found = await resolveNoteImages("@notes:plan @note/plan @notes:other", 0, ports);
  expect(found.files.map(({ name, path }) => [name, path])).toEqual([
    ["a.png", `/data${asset("a")}`],
    ["b.png", `/data${asset("b")}`],
  ]);
  expect(found.note).toContain("could not be attached: 1.");

  const full = await resolveNoteImages("@notes:plan", REFERENCE_LIMITS.attachments - 1, ports);
  expect(full.files).toHaveLength(1);
  expect(await resolveNoteImages("> @notes:plan", 0, ports)).toEqual({ files: [], note: "" });
});
