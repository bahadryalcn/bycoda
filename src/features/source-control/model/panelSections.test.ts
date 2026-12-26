import { describe, expect, it } from "vitest";
import { parseGitPanelSections } from "./panelSections";

describe("parseGitPanelSections", () => {
  it("shows every section unless explicitly hidden", () => {
    const all = { stashes: true, pullRequest: true, graph: true };
    expect(parseGitPanelSections(null)).toEqual(all);
    expect(parseGitPanelSections("not json")).toEqual(all);
    expect(parseGitPanelSections("[]")).toEqual(all);
    expect(parseGitPanelSections('{"graph":"no"}')).toEqual(all);
  });

  it("keeps a hidden section hidden", () => {
    expect(parseGitPanelSections('{"stashes":false}')).toEqual({
      stashes: false,
      pullRequest: true,
      graph: true,
    });
    expect(parseGitPanelSections('{"graph":false,"stashes":true}')).toEqual({
      stashes: true,
      pullRequest: true,
      graph: false,
    });
    expect(parseGitPanelSections('{"pullRequest":false}')).toEqual({
      stashes: true,
      pullRequest: false,
      graph: true,
    });
  });

  it("opens the pull request and the graph, and keeps stashes closed, until the owner chooses", () => {
    const defaults = { stashes: false, pullRequest: true, graph: true };
    expect(parseGitPanelSections(null, defaults)).toEqual(defaults);
    expect(parseGitPanelSections('{"stashes":true,"graph":false}', defaults)).toEqual({
      stashes: true,
      pullRequest: true,
      graph: false,
    });
  });
});
