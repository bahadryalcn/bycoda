// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { type LockSnapshot } from "../../group-lock/public/lockState";

const EMPTY_LOCK: LockSnapshot = {
  lockedGroupIds: new Set(),
  lockedProjectKeys: new Set(),
};
import type { CrewDefinition, SavedCrewAgent } from "./crew";
import type { CrewRunView } from "./crewClient";
import {
  buildCrewJumpItems,
  filterCrewJumpGroups,
  shouldTriggerCrewsJumpShortcut,
} from "./crewJump";

function makeDefinition(id: string, name: string): CrewDefinition {
  return {
    id,
    name,
    agents: [
      {
        id: `${id}-lead`,
        name: "Lead",
        role: "coordinator",
        instructions: "",
        selection: "fixed",
        candidates: [],
      },
    ],
    policy: {
      maxParallel: 2,
      maxAssignments: 10,
      maxRunMinutes: 60,
      allowSubagents: false,
    },
    updatedAt: 1,
  };
}

function makeAgent(id: string, name: string, extra: Partial<SavedCrewAgent> = {}): SavedCrewAgent {
  return {
    id,
    name,
    role: "specialist",
    instructions: "Focus on accessibility",
    selection: "fixed",
    candidates: [],
    updatedAt: 1,
    ...extra,
  };
}

function makeRun(id: string, title: string, definition: CrewDefinition): CrewRunView {
  return {
    id,
    title,
    projectId: "p1",
    definition,
    status: "active",
    assignments: [],
    messages: [],
    notifications: {},
    tasks: [],
    createdAt: 1,
    updatedAt: 50,
  } as CrewRunView;
}

describe("crewJump", () => {
  const webCrew = makeDefinition("d-web", "Website Crew");
  const mobileCrew = makeDefinition("d-mobile", "Mobile Crew");
  const data = {
    definitions: [webCrew, mobileCrew],
    agents: [
      makeAgent("a1", "UI Designer", { handle: "ui", groups: ["Design"] }),
      makeAgent("a2", "API Engineer", { role: "reviewer" }),
    ],
    runs: [makeRun("r1", "Ship settings page", webCrew)],
  };

  it("builds grouped items for actions, teams, runs, and members and filters multi-word queries", () => {
    const items = buildCrewJumpItems({ cwd: "/repo", lock: EMPTY_LOCK, data });
    const allGroups = filterCrewJumpGroups(items, "");
    expect(allGroups.map((group) => group.id)).toEqual(["actions", "teams", "runs", "members"]);

    const designGroups = filterCrewJumpGroups(items, "ui design");
    expect(designGroups).toHaveLength(1);
    expect(designGroups[0]!.id).toBe("members");
    expect(designGroups[0]!.items.map((item) => item.id)).toEqual(["member:a1"]);

    const runGroups = filterCrewJumpGroups(items, "settings website");
    expect(runGroups).toHaveLength(1);
    expect(runGroups[0]!.id).toBe("runs");
    expect(runGroups[0]!.items.map((item) => item.id)).toEqual(["run:r1"]);
  });

  it("omits all project teams, members, and runs when the project is locked", () => {
    const locked: LockSnapshot = {
      lockedGroupIds: new Set(["g1"]),
      lockedProjectKeys: new Set(["/repo"]),
    };
    const items = buildCrewJumpItems({ cwd: "/repo", lock: locked, data });
    expect(items.every((item) => item.group === "actions")).toBe(true);
    expect(items.find((item) => item.id === "action:new-crew")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "action:new-member")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "action:view-work")?.disabled).toBeUndefined();
    expect(JSON.stringify(items)).not.toContain("Website Crew");
    expect(JSON.stringify(items)).not.toContain("UI Designer");
    expect(JSON.stringify(items)).not.toContain("Ship settings page");
  });

  it("respects defaultPrevented, IME composition, editable inputs, and open modals for Mod+K", () => {
    const base = {
      defaultPrevented: false,
      altKey: false,
      shiftKey: false,
      metaKey: true,
      ctrlKey: false,
      key: "k",
      target: document.body,
      isComposing: false,
      keyCode: 75,
    };

    expect(shouldTriggerCrewsJumpShortcut(base, { dialogOpen: false, hasActiveModal: false })).toBe(
      true,
    );
    expect(
      shouldTriggerCrewsJumpShortcut(
        { ...base, defaultPrevented: true },
        { dialogOpen: false, hasActiveModal: false },
      ),
    ).toBe(false);
    expect(
      shouldTriggerCrewsJumpShortcut(
        { ...base, isComposing: true },
        { dialogOpen: false, hasActiveModal: false },
      ),
    ).toBe(false);
    expect(
      shouldTriggerCrewsJumpShortcut(
        { ...base, keyCode: 229 },
        { dialogOpen: false, hasActiveModal: false },
      ),
    ).toBe(false);
    expect(shouldTriggerCrewsJumpShortcut(base, { dialogOpen: false, hasActiveModal: true })).toBe(
      false,
    );
    // Allowed to close when the Crews command dialog itself is open.
    expect(shouldTriggerCrewsJumpShortcut(base, { dialogOpen: true, hasActiveModal: true })).toBe(
      true,
    );

    const input = document.createElement("input");
    document.body.append(input);
    expect(
      shouldTriggerCrewsJumpShortcut(
        { ...base, target: input },
        { dialogOpen: false, hasActiveModal: false },
      ),
    ).toBe(false);
    input.remove();

    const wrapper = document.createElement("div");
    wrapper.setAttribute("data-crews-command-dialog", "");
    const searchInput = document.createElement("input");
    wrapper.append(searchInput);
    document.body.append(wrapper);
    expect(
      shouldTriggerCrewsJumpShortcut(
        { ...base, target: searchInput },
        { dialogOpen: true, hasActiveModal: true },
      ),
    ).toBe(true);
    wrapper.remove();
  });
});
