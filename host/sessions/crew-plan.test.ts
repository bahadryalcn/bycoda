import { describe, expect, it } from "vitest";
import type { CrewDefinition, SavedCrewAgent } from "../../src/features/crews/public/handles";
import { fileMentionNames } from "../../src/features/files/model/fileMentions";
import { crewMentionTargets } from "../../src/features/sessions/model/crewMentions";
import { namesBareTarget, planCrewStarts } from "./crew-plan";

const agent = { id: "agent-1", name: "Reviewer", handle: "reviewer" } as SavedCrewAgent;
const crew = (name: string) =>
  ({ id: `id-${name}`, name, agents: [agent] }) as unknown as CrewDefinition;
const targets = crewMentionTargets({
  agents: [agent],
  definitions: ["Docs", "Release Team", "c1", "c2", "c3", "c4"].map(crew),
  memberAsk: true,
});
const none = new Set<string>();
const plan = (text: string, files: ReadonlySet<string> = none) => {
  const { targets: found, request, notes } = planCrewStarts(text, targets, files);
  return { started: found.map(({ token }) => token), request, notes };
};

describe("code", () => {
  it.each([
    "~~~\n@reviewer @crews:docs\n~~~",
    "~~~\n@crews:docs",
    "Use `` @crews:docs `` here",
    "    @crews:docs at the start",
    "Text\n\n    @crews:docs after a blank line",
    "Text\n\n\t@crews:docs after a tab",
    "# Title\n    @crews:docs after a heading",
    "- ~~~\n  @crews:docs\n  ~~~",
    "1. Step\n\n   ~~~\n   @crews:docs\n   ~~~",
    "- Step\n\n      @crews:docs in an item",
    "- ```\n  @crews:docs",
    "<pre>\n@crews:docs\n</pre>",
    "<!--\n@crews:docs\n-->",
    "    /crew:docs Go",
    "\t/crew:docs Go",
    "~~~\n/crew:docs Go\n~~~",
  ])("starts nothing for %j", (text) => {
    expect(plan(text)).toMatchObject({ started: [], notes: [] });
    expect(namesBareTarget(text, targets)).toBe(false);
  });

  it.each([
    "- Step\n    - @crews:docs in a nested list",
    "Text\n    @crews:docs in the same paragraph",
    "Use `code` with @crews:docs",
    "~~~\ncode\n~~~\n@crews:docs",
  ])("starts the crew named outside code in %j", (text) => {
    expect(plan(text).started).toEqual(["docs"]);
  });

  it.each([
    "/operator\n    @crews:release-team",
    "/operator     @crews:release-team",
    "/epic\r\n\t@crews:release-team",
  ])("starts nothing for code directly after the command in %j", (text) => {
    expect(plan(text)).toMatchObject({ started: [], notes: [] });
  });

  it.each(["/crew:docs\n    @crews:release-team", '/crew:"Docs"\n    @crews:release-team'])(
    "starts only the crew of the command in %j",
    (text) => {
      expect(plan(text).started).toEqual(["docs"]);
    },
  );

  it.each(["/operator @crews:docs", "/operator\n@crews:docs"])(
    "starts the crew named in plain text after the command in %j",
    (text) => {
      expect(plan(text).started).toEqual(["docs"]);
    },
  );

  it("ignores code in the request of a command", () => {
    expect(plan("/crew:docs Go\n\n    @crews:release-team").started).toEqual(["docs"]);
  });
});

describe("quotes", () => {
  it.each([
    "> @reviewer deploy",
    "- > @reviewer deploy",
    "1. > @crews:docs go",
    "- Step\n\n  > @crews:docs in an item",
    "- Step\n  - Part\n\n    > @crews:docs in a nested item",
    "- > First\n  > @crews:docs on the second line",
    "- > > @crews:docs in two quotes",
    "<? @crews:docs\n@reviewer ?>",
  ])("starts nothing for %j", (text) => {
    expect(plan(text)).toMatchObject({ started: [], notes: [] });
    expect(namesBareTarget(text, targets)).toBe(false);
  });

  it.each([
    "> Quote\n@crews:docs",
    "- > @reviewer said so\n  @crews:docs",
    "- > @reviewer said so\n\n  @crews:docs",
    "1. > @reviewer said so\n\n@crews:docs",
    "<? @reviewer ?>\n@crews:docs",
  ])("starts the crew the owner names after the quote in %j", (text) => {
    expect(plan(text).started).toEqual(["docs"]);
  });
});

describe("line ends", () => {
  it.each(["\n", "\r\n", "\r"])("finds code and quotes after %j", (end) => {
    for (const lines of [
      ["x", "", "    @crews:docs"],
      ["", "    /crew:docs Go"],
      ["~~~", "@crews:docs", "~~~"],
      ["/operator", "    @crews:docs"],
      ["- > @crews:docs"],
    ])
      expect(plan(lines.join(end))).toMatchObject({ started: [], notes: [] });
    // Only the quoted line is ignored.
    for (const lines of [
      ["- > @reviewer said so", "  @crews:docs"],
      ["> @reviewer said so", "@crews:docs"],
    ])
      expect(plan(lines.join(end)).started).toEqual(["docs"]);
  });
});

describe("hidden parts of HTML and links", () => {
  it.each([
    'See <img alt="ask @reviewer now"> here',
    'See <img title="one\nask @reviewer now"> here',
    '[x](url "see @reviewer now")',
    '![x](url "see @reviewer now")',
    "[x](< @reviewer >)",
    '[x]: url "see @reviewer now"\n\nText',
    "See <? ask @reviewer now ?> here",
  ])("starts only the crew the owner names next to %j", (text) => {
    expect(plan(text)).toMatchObject({ started: [], notes: [] });
    expect(plan(`${text} \n\nAsk @crews:docs`).started).toEqual(["docs"]);
  });

  it.each([
    '<img alt="ask @reviewer now"> @crews:docs',
    '@crews:docs [x](url "see @reviewer now")',
    "[ @crews:docs ](url)",
  ])("starts the crew in the shown text of %j", (text) => {
    expect(plan(text).started).toEqual(["docs"]);
  });
});

describe("a path at the start", () => {
  it.each(["/src/app.ts", "/README.md"])("is no command: %s", (path) => {
    expect(plan(`${path}\n    @crews:docs fix it`).started).toEqual(["docs"]);
  });

  it.each([
    "/operator",
    "/mono",
    "/bycoda",
    "/epic",
    "/subagents",
    "/task",
    "/automation",
    "/plan",
    "/release-notes",
    "/tools:release",
  ])("is a command or skill: %s", (name) => {
    expect(plan(`${name}\n    @crews:docs fix it`).started).toEqual([]);
    expect(plan(`${name} @crews:docs fix it`).started).toEqual(["docs"]);
  });
});

describe("names that are also files or folders", () => {
  it.each([
    ["a folder and a crew", "@docs", "docs/intro.md"],
    ["a file and a crew", "@Docs", "Docs"],
    ["a folder and a handle", "@reviewer", "reviewer/a.ts"],
    ["a file and a handle", "@reviewer", "tools/Reviewer"],
    ["a folder with a space and a crew", "@release-team", "Release Team/plan.md"],
  ])("starts nothing for %s, and says how to", (_, name, path) => {
    const { started, notes } = plan(`Read ${name}`, fileMentionNames([path]));
    expect(started).toEqual([]);
    expect(notes).toHaveLength(1);
    expect(notes[0]!.owner).toContain(`write @crews:${name.slice(1).toLowerCase()}`);
    // The owner may mean the file, so the agent must not be told to leave the work.
    expect(notes[0]!.agent).toContain("go on with the message");
    expect(notes[0]!.agent).not.toContain("do not do this work");
  });

  it("starts nothing for a name that several files share", () => {
    const files = fileMentionNames(["tools/Reviewer", "old/Reviewer"]);
    expect(plan("Ask @reviewer", files).started).toEqual([]);
    expect(plan("Ask @crews:reviewer", files).started).toEqual(["reviewer"]);
  });

  it("still starts the clear forms and typed handles that name no file", () => {
    const files = fileMentionNames(["docs/intro.md", "src/docs-old.ts"]);
    expect(plan("Ask @crews:docs about @docs, and @reviewer", files)).toMatchObject({
      started: ["docs", "reviewer"],
      notes: [],
    });
    expect(plan("/crew:docs Update @docs", files)).toMatchObject({ started: ["docs"], notes: [] });
  });

  it("starts nothing for a bare name when the files are unknown", () => {
    const planned = planCrewStarts("@reviewer and @crews:docs", targets, undefined);
    expect(planned.targets.map(({ token }) => token)).toEqual(["docs"]);
    expect(planned.notes[0]!.owner).toMatch(/could not be compared.*@crews:reviewer/);
  });

  it("needs the files only for a bare name of a crew or member", () => {
    expect(namesBareTarget("See @App.tsx and @crews:docs", targets)).toBe(false);
    expect(namesBareTarget("See @docs", targets)).toBe(true);
  });
});

describe("a command with mentions", () => {
  it("gives every target the request without the command", () => {
    expect(plan("/crew:docs Ship it with @crews:release-team")).toEqual({
      started: ["docs", "release-team"],
      request: "Ship it with @crews:release-team",
      notes: [],
    });
    // Also when the command itself starts nothing.
    expect(plan("/crew:gone Ship it with @reviewer")).toMatchObject({
      started: ["reviewer"],
      request: "Ship it with @reviewer",
      notes: [{ owner: "This project has no crew named gone." }],
    });
  });

  it("never reads the command's own name as a mention", () => {
    expect(plan('/crew:"Ask @reviewer" Go').started).toEqual([]);
  });

  it("starts at most five targets, the command's included", () => {
    const { started, notes } = plan("/crew:docs Go @release-team @c1 @c2 @c3 @c4");
    expect(started).toEqual(["docs", "release-team", "c1", "c2", "c3"]);
    expect(notes[0]!.owner).toContain("@c4 was not started");
  });
});
