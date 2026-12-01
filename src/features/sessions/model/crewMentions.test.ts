import { describe, expect, it } from "vitest";
import type { CrewDefinition, SavedCrewAgent } from "../../crews/public/mentions";
import {
  crewMentionTargets,
  delegationNote,
  mentionSlug,
  rankCrewMentions,
  resolveCrewMentions,
  type CrewMentionSource,
} from "./crewMentions";

function agent(id: string, name: string, handle?: string, role = "specialist"): SavedCrewAgent {
  return {
    id,
    name,
    role,
    instructions: "",
    selection: "automatic",
    candidates: [],
    handle,
    updatedAt: 1,
  } as unknown as SavedCrewAgent;
}

function crew(id: string, name: string, members: SavedCrewAgent[]): CrewDefinition {
  return { id, name, agents: members, updatedAt: 1 } as unknown as CrewDefinition;
}

const dba = agent("m1", "Database Admin", "dba");
const ui = agent("m2", "UI Designer", "pixel");
const plain = agent("m3", "Release Manager");
const source = (over: Partial<CrewMentionSource> = {}): CrewMentionSource => ({
  machineId: "host",
  projectId: "p",
  agents: [dba, ui, plain],
  definitions: [crew("c1", "Data Team", [dba]), crew("c2", "Empty", [])],
  memberAsk: true,
  ...over,
});

describe("rankCrewMentions", () => {
  it("ranks a handle prefix before a name match", () => {
    const rows = rankCrewMentions(
      source({
        agents: [agent("a", "Data Wizard", "wiz"), agent("b", "Other", "data")],
        definitions: [],
      }),
      "da",
    );
    expect(rows.map((row) => row.relative)).toEqual(["data", "wiz"]);
  });

  it("lists members before crews and uses reserved paths", () => {
    const rows = rankCrewMentions(source(), "da");
    expect(rows.map((row) => row.path)).toEqual(["crew-member/m1", "crew/c1"]);
    expect(rows[0]!.relative).toBe("dba");
    expect(rows[1]!.relative).toBe("data-team");
  });

  it("matches words and substrings of names, not unrelated rows", () => {
    expect(rankCrewMentions(source(), "admin").map((row) => row.relative)).toEqual(["dba"]);
    expect(rankCrewMentions(source(), "zzz")).toEqual([]);
  });

  it("shows everything for an empty query except crews without members", () => {
    const rows = rankCrewMentions(source(), "");
    expect(rows.map((row) => row.relative)).toEqual([
      "dba",
      "release-manager",
      "pixel",
      "data-team",
    ]);
  });

  it("omits members when the Host cannot ask them", () => {
    const rows = rankCrewMentions(source({ memberAsk: false }), "");
    expect(rows.map((row) => row.relative)).toEqual(["data-team"]);
  });

  it("gives a member without a handle a slug token, and leaves a handle to its member", () => {
    expect(mentionSlug("Release Manager")).toBe("release-manager");
    expect(mentionSlug("日本語")).toBeUndefined();
    const targets = crewMentionTargets(
      source({ agents: [agent("a", "Zed", "zed"), agent("b", "Zed")] }),
    );
    expect(targets.filter((target) => target.token === "zed")).toHaveLength(1);
    expect(targets.find((target) => target.id === "b")?.token).toMatch(/^zed-\w{4}$/);
    expect(resolveCrewMentions("@zed", targets).found.map(({ id }) => id)).toEqual(["a"]);
  });

  it("gives same-named crews, and names without Latin letters, tokens that work", () => {
    const definitions = [
      crew("c1", "Data Team", [dba]),
      crew("c2", "Data  team", [dba]),
      crew("c3", "設計", [dba]),
    ];
    const targets = crewMentionTargets(source({ agents: [], definitions }));
    expect(new Set(targets.map(({ token }) => token)).size).toBe(3);
    for (const target of targets)
      expect(resolveCrewMentions(`Ask @crews:${target.token}.`, targets).found).toEqual([target]);
    expect(resolveCrewMentions("Ask @data-team", targets)).toEqual({
      found: [],
      refused: [
        {
          token: "data-team",
          reason: "ambiguous",
          choices: targets.slice(0, 2).map(({ token }) => token),
        },
      ],
    });
    // The unique token still works after the other crew is gone.
    const alone = crewMentionTargets(source({ agents: [], definitions: [definitions[0]!] }));
    expect(resolveCrewMentions(`@${targets[0]!.token}`, alone).found[0]?.id).toBe("c1");
  });
});

describe("resolveCrewMentions", () => {
  const targets = crewMentionTargets(source());
  const tokens = (text: string) => resolveCrewMentions(text, targets).found.map((t) => t.token);

  it("resolves handles and crew tokens once each, in order", () => {
    expect(tokens("ask @dba and @data-team, then @dba again")).toEqual(["dba", "data-team"]);
    expect(tokens("@pixel.")).toEqual(["pixel"]);
    expect(tokens("(@pixel) ok")).toEqual([]);
  });

  it("resolves scoped crew and member handles alongside legacy mentions", () => {
    expect(tokens("Ask @crews:dba and @crews:data-team, then @dba.")).toEqual(["dba", "data-team"]);
    expect(tokens("@crews: @crews:dba-extra @notes:dba")).toEqual([]);
    expect(tokens("> @crews:dba")).toEqual([]);
  });

  it("ignores unknown tokens, emails and code", () => {
    expect(tokens("@nobody please")).toEqual([]);
    expect(tokens("mail me at a@dba now")).toEqual([]);
    expect(tokens("foo@dba.com")).toEqual([]);
    expect(tokens("use `@dba` here")).toEqual([]);
    expect(tokens("```\n@dba\n```")).toEqual([]);
    expect(tokens("> @dba said so")).toEqual([]);
    expect(tokens("@dba.com is a host")).toEqual([]);
  });

  it.each([
    "~~~\n@dba deploy\n~~~",
    "~~~~\n~~~\n@dba deploy\n~~~~",
    "```\n@dba deploy",
    "Run `` @dba `` now",
    "Run `` a ` @dba `` now",
  ])("ignores the code in %j", (text) => {
    expect(resolveCrewMentions(text, targets)).toEqual({ found: [], refused: [] });
  });

  it("starts nothing for a bare name that is also a file, unless a clear form names it", () => {
    const isFile = (token: string) => token === "dba" || token === "data-team";
    const resolve = (text: string) => resolveCrewMentions(text, targets, { isFile });
    expect(resolve("Look at @DBA and @pixel")).toMatchObject({
      found: [{ token: "pixel" }],
      refused: [{ token: "dba", reason: "file", choices: ["dba"] }],
    });
    expect(resolve("@crews:data-team reads @data-team")).toMatchObject({
      found: [{ token: "data-team" }],
      refused: [],
    });
  });

  it("counts the target of /crew toward the limit and names it once", () => {
    const many = crewMentionTargets(
      source({
        agents: [],
        definitions: ["a1", "b1", "c1", "d1", "e1", "f1"].map((name) => crew(name, name, [dba])),
      }),
    );
    const text = "@b1 @a1 @c1 @d1 @e1 @f1";
    const { found, refused } = resolveCrewMentions(text, many, { first: many[0] });
    expect(found.map(({ token }) => token)).toEqual(["a1", "b1", "c1", "d1", "e1"]);
    expect(refused).toEqual([{ token: "f1", reason: "limit", choices: [] }]);
  });

  it("does not resolve a prefix of a longer token", () => {
    expect(tokens("@db or @dba2")).toEqual([]);
  });
});

describe("delegationNote", () => {
  it("writes one note per delegation", () => {
    expect(delegationNote({ kind: "member", token: "dba" }, "t1")).toBe(
      "Delegated to @dba (task t1); results will appear here.",
    );
    expect(delegationNote({ kind: "crew", token: "data-team" }, undefined)).toBe(
      "Delegated to @data-team; the owner can follow, open and stop it on the Work board.",
    );
  });
});
