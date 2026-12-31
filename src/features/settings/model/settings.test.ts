import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AUTOSAVE_DEFAULT,
  COLLAPSED_PROJECT_RAIL_MODE_DEFAULT,
  searchSettings,
  SETTINGS_SEARCH_LIMIT,
  SETTINGS_INDEX,
  SETTINGS_SECTIONS,
  settingsSectionsByGroup,
  settingsSectionForAnchor,
  loadSettingsSection,
  saveSettingsSection,
  MODEL_CONTROLS_DEFAULT,
  DIFF_LAYOUT_DEFAULT,
  DIFF_VIEWER_DEFAULT,
  FORMAT_ON_SAVE_DEFAULT,
  FILE_TAB_MODE_DEFAULT,
  SUBAGENT_VIEW_MODE_DEFAULT,
  CREW_SCENE_ENABLED_DEFAULT,
  KEYBINDINGS,
  LIVE_AGENTS_ENABLED_DEFAULT,
  TAB_ANIMATIONS_ENABLED_DEFAULT,
  loadAutosave,
  loadCollapsedProjectRailMode,
  loadModelControls,
  loadDiffLayout,
  loadDiffViewer,
  loadKeybindingOverrides,
  prepareKeybindingOverride,
  loadFormatOnSave,
  loadFileTabMode,
  loadSubagentViewMode,
  loadCrewSceneEnabled,
  loadLiveAgentsEnabled,
  loadNotesEnabled,
  keybindingPressed,
  matchCustomKeybinding,
  shortcutMatches,
  withKeybindingSnapshot,
  loadQuickComposerShortcut,
  loadTabAnimationsEnabled,
  NOTES_ENABLED_DEFAULT,
  saveAutosave,
  saveCollapsedProjectRailMode,
  saveModelControls,
  saveDiffLayout,
  saveDiffViewer,
  saveFormatOnSave,
  saveFileTabMode,
  saveSubagentViewMode,
  saveCrewSceneEnabled,
  saveLiveAgentsEnabled,
  saveNotesEnabled,
  saveKeybindingOverride,
  type KeybindingOverride,
  saveQuickComposerShortcut,
  saveTabAnimationsEnabled,
  CREW_GROWTH_ENABLED_DEFAULT,
  loadCrewGrowthEnabled,
  saveCrewGrowthEnabled,
  loadCrewTheme,
  saveCrewTheme,
  WORKING_MASCOT_DEFAULT,
  loadWorkingMascot,
  saveWorkingMascot,
} from "./settings";
import { ALT, IS_LINUX, IS_MAC, MOD, SHIFT } from "../../../platform/tauri/platform";
import { NOTES_PANEL_COMMAND } from "../../notes/notesPanel";
import { saveExperimentalFeature } from "./experimentalFeatures";

const MODEL_CONTROLS_KEY = "bycoda.modelControls";
const LEGACY_EFFORT_VISIBLE_KEY = "bycoda.composerEffortVisible";
const NOTES_KEY = "bycoda.notesEnabled";
const KEYBINDING_OVERRIDES_KEY = "bycoda.keybindingOverrides";
const QUICK_COMPOSER_SHORTCUT_KEY = "bycoda.quickComposerShortcut";
const LIVE_AGENTS_KEY = "bycoda.liveAgentsEnabled";
const CREW_SCENE_KEY = "bycoda.crewSceneEnabled";
const DIFF_VIEWER_KEY = "bycoda.diffViewer";
const DIFF_LAYOUT_KEY = "bycoda.diffLayout";
const FORMAT_ON_SAVE_KEY = "bycoda.formatOnSave";
const AUTOSAVE_KEY = "bycoda.autosave";
const FILE_TAB_MODE_KEY = "bycoda.fileTabMode";
const TAB_ANIMATIONS_KEY = "bycoda.tabAnimationsEnabled";
const COLLAPSED_PROJECT_RAIL_MODE_KEY = "bycoda.collapsedProjectRailMode";

function mockLocalStorage() {
  const data = new Map<string, string>();
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
    clear: () => {
      data.clear();
    },
    key: (index: number) => [...data.keys()][index] ?? null,
    get length() {
      return data.size;
    },
  };
  Object.defineProperty(globalThis, "localStorage", {
    value: storage,
    configurable: true,
  });
}

describe("model controls setting", () => {
  beforeEach(mockLocalStorage);
  afterEach(() => {
    localStorage.removeItem(MODEL_CONTROLS_KEY);
    localStorage.removeItem(LEGACY_EFFORT_VISIBLE_KEY);
  });

  it("keeps options in the model menu by default", () => {
    expect(MODEL_CONTROLS_DEFAULT).toBe("menu");
    expect(loadModelControls()).toBe("menu");
  });

  it("persists the beside-picker preference", () => {
    saveModelControls("beside");
    expect(localStorage.getItem(MODEL_CONTROLS_KEY)).toBe("beside");
    expect(loadModelControls()).toBe("beside");
    saveModelControls("menu");
    expect(loadModelControls()).toBe("menu");
  });

  it("ignores unknown stored values", () => {
    localStorage.setItem(MODEL_CONTROLS_KEY, "everywhere");
    expect(loadModelControls()).toBe("menu");
  });

  it("migrates the previous effort-control toggle", () => {
    localStorage.setItem(LEGACY_EFFORT_VISIBLE_KEY, "1");
    expect(loadModelControls()).toBe("beside");
    localStorage.setItem(LEGACY_EFFORT_VISIBLE_KEY, "0");
    localStorage.removeItem(MODEL_CONTROLS_KEY);
    expect(loadModelControls()).toBe("menu");
  });
});

describe("notes enabled setting", () => {
  beforeEach(mockLocalStorage);
  afterEach(() => {
    localStorage.removeItem(NOTES_KEY);
  });

  it("defaults to on", () => {
    expect(NOTES_ENABLED_DEFAULT).toBe(true);
    expect(loadNotesEnabled()).toBe(true);
  });

  it("persists an off switch", () => {
    saveNotesEnabled(false);
    expect(localStorage.getItem(NOTES_KEY)).toBe("0");
    expect(loadNotesEnabled()).toBe(false);
    saveNotesEnabled(true);
    expect(loadNotesEnabled()).toBe(true);
  });
});

describe("keybinding overrides", () => {
  beforeEach(mockLocalStorage);

  const key = (
    code: string,
    modifiers: Partial<{
      metaKey: boolean;
      ctrlKey: boolean;
      altKey: boolean;
      shiftKey: boolean;
    }> = {},
  ) => ({
    code,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...modifiers,
  });

  it("persists a custom shortcut and matches only that combination", () => {
    saveKeybindingOverride("App: Search", { shortcut: "Command+Shift+KeyX" });
    expect(localStorage.getItem(KEYBINDING_OVERRIDES_KEY)).toBe(
      '{"App: Search":{"shortcut":"Command+Shift+KeyX"}}',
    );
    expect(
      keybindingPressed("App: Search", key("KeyX", { metaKey: true, shiftKey: true }), true),
    ).toBe(true);
    expect(keybindingPressed("App: Search", key("KeyK", { metaKey: true }), true)).toBe(false);
    expect(matchCustomKeybinding(key("KeyX", { metaKey: true, shiftKey: true }))).toBe(
      "App: Search",
    );

    saveKeybindingOverride("App: Search", {});
    expect(localStorage.getItem(KEYBINDING_OVERRIDES_KEY)).toBeNull();
  });

  it("matches real keyboard events whose modifiers are prototype accessors", () => {
    saveKeybindingOverride("App: Search", { shortcut: "Control+Shift+F24" });
    // Browsers define metaKey/ctrlKey/altKey/shiftKey on KeyboardEvent.prototype,
    // so they are not own properties and must be read, never spread.
    const prototyped = Object.create({
      code: "F24",
      metaKey: false,
      ctrlKey: true,
      altKey: false,
      shiftKey: true,
    }) as Parameters<typeof keybindingPressed>[1];

    expect(keybindingPressed("App: Search", prototyped, false)).toBe(true);
    expect(matchCustomKeybinding(prototyped)).toBe("App: Search");
  });

  it.each([{ isComposing: true }, { keyCode: 229 }])(
    "excludes composing events %j from shared default and custom dispatch",
    (composition) => {
      const defaultEvent = { ...key("KeyK", { ctrlKey: true }), ...composition };
      expect(keybindingPressed("App: Search", defaultEvent, true)).toBe(false);
      saveKeybindingOverride("App: Search", { shortcut: "Option+KeyQ" });
      const customEvent = { ...key("KeyQ", { altKey: true }), ...composition };
      expect(matchCustomKeybinding(customEvent)).toBeNull();
      expect(keybindingPressed("App: Search", customEvent, false)).toBe(false);
      expect(shortcutMatches("Option+KeyQ", customEvent)).toBe(false);
    },
  );

  it("serves a cached value without letting callers mutate it", () => {
    saveKeybindingOverride("App: Search", { shortcut: "Command+KeyY" });
    const first = loadKeybindingOverrides();
    (first as Record<string, KeybindingOverride>)["App: Go to File"] = {
      disabled: true,
    };
    expect(loadKeybindingOverrides()["App: Go to File"]).toBeUndefined();
  });

  it("shares one storage read within withKeybindingSnapshot and invalidates on save", () => {
    saveKeybindingOverride("App: Search", { shortcut: "Option+KeyQ" });
    const event = key("KeyQ", { altKey: true });
    const read = vi.spyOn(localStorage, "getItem");
    try {
      withKeybindingSnapshot(event, (snapshot) => {
        expect(snapshot.customCommand).toBe("App: Search");
        expect(matchCustomKeybinding(event)).toBe("App: Search");
        expect(keybindingPressed("App: Search", event, false)).toBe(true);
        expect(keybindingPressed("App: Go to File", event, false)).toBe(false);
        expect(read).toHaveBeenCalledTimes(1);
        // Saving inside an active dispatch invalidates the snapshot immediately.
        saveKeybindingOverride("App: Search", { disabled: true });
        expect(matchCustomKeybinding(event)).toBeNull();
        expect(keybindingPressed("App: Search", event, true)).toBe(false);
      });
    } finally {
      read.mockRestore();
    }
  });

  it("skips storage reads for unmodified non-default keys and shares one read across listeners on one event", () => {
    saveKeybindingOverride("App: Search", { shortcut: "Option+KeyQ" });
    const read = vi.spyOn(localStorage, "getItem");
    try {
      const plain = key("KeyA");
      expect(matchCustomKeybinding(plain)).toBeNull();
      expect(keybindingPressed("App: Switch Model", plain, false)).toBe(false);
      expect(keybindingPressed("Editor: Find", plain, false)).toBe(false);
      expect(read).not.toHaveBeenCalled();

      // Multiple listeners inspecting the same KeyboardEvent (including a React SyntheticEvent
      // wrapping nativeEvent) share a single storage read even after withKeybindingSnapshot ends.
      const nativeEvent = key("KeyQ", { altKey: true });
      withKeybindingSnapshot(nativeEvent, (snapshot) => {
        expect(snapshot.customCommand).toBe("App: Search");
      });
      const syntheticEvent = {
        ...nativeEvent,
        nativeEvent,
      };
      expect(matchCustomKeybinding(nativeEvent)).toBe("App: Search");
      expect(keybindingPressed("App: Search", nativeEvent, false)).toBe(true);
      expect(keybindingPressed("App: Search", syntheticEvent, false)).toBe(true);
      expect(read).toHaveBeenCalledTimes(1);

      // Saving an override immediately invalidates the per-event cache.
      saveKeybindingOverride("App: Search", { disabled: true });
      expect(keybindingPressed("App: Search", syntheticEvent, true)).toBe(false);
    } finally {
      read.mockRestore();
    }
  });

  it("disables a shortcut and restores the default", () => {
    saveKeybindingOverride("App: Search", { disabled: true });
    expect(loadKeybindingOverrides()).toEqual({
      "App: Search": { disabled: true },
    });
    expect(keybindingPressed("App: Search", key("KeyK", { metaKey: true }), true)).toBe(false);
  });

  it("rejects a shortcut already used by another command", () => {
    saveKeybindingOverride("App: Search", { shortcut: "Command+KeyY" });
    expect(() => saveKeybindingOverride("App: Go to File", { shortcut: "Command+KeyY" })).toThrow(
      "Already used by Search",
    );
  });

  it("rejects a shortcut that shadows another command's default", () => {
    // `App: Go to File` is bound to the platform modifier, so hardcoding
    // Control here clashes with nothing on macOS and the assertion passes
    // vacuously.
    const mod = IS_MAC ? "Command" : "Control";
    expect(() => saveKeybindingOverride("App: Search", { shortcut: `${mod}+KeyP` })).toThrow(
      "Already used by Go to File",
    );
    expect(() => saveKeybindingOverride("Tab: New", { shortcut: "Control+Tab" })).toThrow(
      "Already used by Cycle Next",
    );
  });

  it("protects every chord in the grouped tab activation range", () => {
    const mod = IS_MAC ? "Command" : "Control";
    for (const digit of [1, 4, 8]) {
      expect(() =>
        saveKeybindingOverride("App: Search", {
          shortcut: `${mod}+Digit${digit}`,
        }),
      ).toThrow("Already used by Activate 1–8");
    }
  });

  it("applies a rebound tab activation range to every digit", () => {
    saveKeybindingOverride("Tab: Activate 1–8", { shortcut: "Control+Option+Digit3" });
    const press = (digit: number) =>
      ({
        code: `Digit${digit}`,
        ctrlKey: true,
        altKey: true,
        metaKey: false,
        shiftKey: false,
      }) as const;
    for (const digit of [1, 3, 8]) {
      expect(matchCustomKeybinding(press(digit))).toBe("Tab: Activate 1–8");
      expect(keybindingPressed("Tab: Activate 1–8", press(digit), false)).toBe(true);
    }
    expect(() =>
      saveKeybindingOverride("App: Search", { shortcut: "Control+Option+Digit7" }),
    ).toThrow("Already used by");
  });

  it("rejects a chord the command cannot use and invalid chords", () => {
    expect(() => saveKeybindingOverride("Tab: Activate 1–8", { shortcut: "Control+KeyM" })).toThrow(
      "needs a number key",
    );
    expect(() => saveKeybindingOverride("App: Search", { shortcut: "KeyK" })).toThrow(
      "not a valid shortcut",
    );
  });

  it("normalises modifier order when reading stored shortcuts", () => {
    localStorage.setItem(
      KEYBINDING_OVERRIDES_KEY,
      JSON.stringify({ "App: Search": { shortcut: "Shift+Command+KeyM" } }),
    );
    expect(loadKeybindingOverrides()).toEqual({
      "App: Search": { shortcut: "Command+Shift+KeyM" },
    });
  });

  it.each(["read failure", "invalid JSON", "invalid root"])(
    "refuses shortcut mutations after %s while retaining read-only defaults",
    (failure) => {
      const retained =
        failure === "invalid JSON"
          ? "{recoverable"
          : failure === "invalid root"
            ? "[]"
            : JSON.stringify({ "App: Search": { disabled: true } });
      localStorage.setItem(KEYBINDING_OVERRIDES_KEY, retained);
      const read = vi.spyOn(localStorage, "getItem");
      const write = vi.spyOn(localStorage, "setItem");
      if (failure === "read failure")
        read.mockImplementation(() => {
          throw new Error("Read unavailable");
        });
      try {
        expect(loadKeybindingOverrides()).toEqual({});
        expect(() => prepareKeybindingOverride("App: Open Notes", { disabled: true })).toThrow();
        expect(() => saveKeybindingOverride("App: Open Notes", { disabled: true })).toThrow();
        expect(write).not.toHaveBeenCalled();
      } finally {
        read.mockRestore();
        write.mockRestore();
      }
      expect(localStorage.getItem(KEYBINDING_OVERRIDES_KEY)).toBe(retained);
    },
  );

  it("normalises stored Quick Composer shortcut modifier order", () => {
    localStorage.setItem(QUICK_COMPOSER_SHORTCUT_KEY, "Shift+Control+F23");
    expect(loadQuickComposerShortcut()).toBe("Control+Shift+F23");
  });

  it("retains the Quick Composer chord when conflict ownership cannot be read", () => {
    localStorage.setItem(QUICK_COMPOSER_SHORTCUT_KEY, "Control+Option+F22");
    const getItem = localStorage.getItem.bind(localStorage);
    const read = vi.spyOn(localStorage, "getItem").mockImplementation((key) => {
      if (key === KEYBINDING_OVERRIDES_KEY) throw new Error("Read unavailable");
      return getItem(key);
    });
    try {
      expect(() => saveQuickComposerShortcut("Control+Option+F23")).toThrow("Read unavailable");
    } finally {
      read.mockRestore();
    }
    expect(loadQuickComposerShortcut()).toBe("Control+Option+F22");
  });

  it("ignores malformed, unknown, and invalid stored overrides", () => {
    localStorage.setItem(
      KEYBINDING_OVERRIDES_KEY,
      JSON.stringify({
        "Unknown: Command": { disabled: true },
        "App: Search": { shortcut: "KeyK" },
        "Tab: New": { shortcut: "Command+KeyT" },
      }),
    );
    expect(loadKeybindingOverrides()).toEqual({
      "Tab: New": { shortcut: "Command+KeyT" },
    });
    localStorage.setItem(KEYBINDING_OVERRIDES_KEY, "not-json");
    expect(loadKeybindingOverrides()).toEqual({});
  });
});

describe("quick composer shortcut setting", () => {
  beforeEach(mockLocalStorage);

  it("defaults to the existing shortcut and persists a custom binding", () => {
    expect(loadQuickComposerShortcut()).toBe(
      IS_MAC ? "Command+Shift+Space" : "Control+Shift+Space",
    );
    saveQuickComposerShortcut("Command+Option+KeyK");
    expect(localStorage.getItem(QUICK_COMPOSER_SHORTCUT_KEY)).toBe("Command+Option+KeyK");
    expect(loadQuickComposerShortcut()).toBe("Command+Option+KeyK");
  });

  it("ignores malformed stored bindings", () => {
    localStorage.setItem(QUICK_COMPOSER_SHORTCUT_KEY, "Shift+Space");
    expect(loadQuickComposerShortcut()).toBe(
      IS_MAC ? "Command+Shift+Space" : "Control+Shift+Space",
    );
  });
});

describe("live agents enabled setting", () => {
  beforeEach(mockLocalStorage);
  afterEach(() => {
    localStorage.removeItem(LIVE_AGENTS_KEY);
  });

  it("defaults to on", () => {
    expect(LIVE_AGENTS_ENABLED_DEFAULT).toBe(true);
    expect(loadLiveAgentsEnabled()).toBe(true);
  });

  it("persists an off switch", () => {
    saveLiveAgentsEnabled(false);
    expect(localStorage.getItem(LIVE_AGENTS_KEY)).toBe("0");
    expect(loadLiveAgentsEnabled()).toBe(false);
    saveLiveAgentsEnabled(true);
    expect(loadLiveAgentsEnabled()).toBe(true);
  });
});

describe("crew scene enabled setting", () => {
  beforeEach(mockLocalStorage);
  afterEach(() => {
    localStorage.removeItem(CREW_SCENE_KEY);
  });

  it("defaults to off", () => {
    expect(CREW_SCENE_ENABLED_DEFAULT).toBe(false);
    expect(loadCrewSceneEnabled()).toBe(false);
  });

  it("does not inherit the removed games preference", () => {
    localStorage.setItem("bycoda.gridArcadeEnabled", "1");
    expect(loadCrewSceneEnabled()).toBe(false);
    localStorage.removeItem("bycoda.gridArcadeEnabled");
  });

  it("persists an off switch", () => {
    saveCrewSceneEnabled(false);
    expect(localStorage.getItem(CREW_SCENE_KEY)).toBe("0");
    expect(loadCrewSceneEnabled()).toBe(false);
    saveCrewSceneEnabled(true);
    expect(loadCrewSceneEnabled()).toBe(true);
  });

  it("keeps an off switch saved under the scene's old coffeehouse name", () => {
    localStorage.setItem("bycoda.coffeehouseSceneEnabled", "0");
    expect(loadCrewSceneEnabled()).toBe(false);
    saveCrewSceneEnabled(true);
    expect(loadCrewSceneEnabled()).toBe(true);
    localStorage.removeItem("bycoda.coffeehouseSceneEnabled");
  });
});

describe("crew growth setting", () => {
  beforeEach(mockLocalStorage);
  afterEach(() => {
    localStorage.removeItem("bycoda.crewGrowthEnabled");
  });

  it("defaults to on and persists an off switch", () => {
    expect(CREW_GROWTH_ENABLED_DEFAULT).toBe(true);
    expect(loadCrewGrowthEnabled()).toBe(true);
    saveCrewGrowthEnabled(false);
    expect(localStorage.getItem("bycoda.crewGrowthEnabled")).toBe("0");
    expect(loadCrewGrowthEnabled()).toBe(false);
  });
});

describe("crew theme setting", () => {
  beforeEach(mockLocalStorage);
  it("preserves the classic default, persists character themes, and recovers invalid stored values", () => {
    expect(loadCrewTheme()).toBe("classic");
    saveCrewTheme("star-wars");
    expect(localStorage.getItem("bycoda.crewTheme")).toBe("star-wars");
    expect(loadCrewTheme()).toBe("star-wars");
    saveCrewTheme("lotr");
    expect(loadCrewTheme()).toBe("lotr");
    saveCrewTheme("matrix");
    expect(loadCrewTheme()).toBe("matrix");
    saveCrewTheme("classic");
    expect(loadCrewTheme()).toBe("classic");
    localStorage.setItem("bycoda.crewTheme", "invalid-theme");
    expect(loadCrewTheme()).toBe("classic");
  });
});

describe("working mascot setting", () => {
  beforeEach(mockLocalStorage);
  it("defaults to follow-crew, persists all valid choices, and recovers invalid stored values", () => {
    expect(loadWorkingMascot()).toBe(WORKING_MASCOT_DEFAULT);
    expect(loadWorkingMascot()).toBe("follow-crew");
    for (const choice of [
      "off",
      "classic",
      "star-wars",
      "lotr",
      "matrix",
      "follow-crew",
    ] as const) {
      saveWorkingMascot(choice);
      expect(localStorage.getItem("bycoda.workingMascot")).toBe(choice);
      expect(loadWorkingMascot()).toBe(choice);
    }
    localStorage.setItem("bycoda.workingMascot", "invalid-mascot");
    expect(loadWorkingMascot()).toBe("follow-crew");
  });
});

describe("workspace navigation keybindings", () => {
  it("keeps separate shortcuts for the project rail and session sidebar", () => {
    expect(
      KEYBINDINGS.filter((row) =>
        ["App: Toggle Sidebar", "App: Toggle Session Sidebar"].includes(row.command),
      ),
    ).toEqual([
      { command: "App: Toggle Sidebar", keys: `${MOD}B`, when: "Always" },
      {
        command: "App: Toggle Session Sidebar",
        keys: `${MOD}${SHIFT}B`,
        when: "Always",
      },
    ]);
  });
  it("documents the command palette and reload shortcuts", () => {
    expect(
      KEYBINDINGS.filter((row) => ["App: Command Palette", "View: Reload"].includes(row.command)),
    ).toEqual([
      {
        command: "App: Command Palette",
        keys: `${MOD}${SHIFT}P`,
        when: "Always",
      },
      {
        command: "View: Reload",
        keys: `${MOD}${SHIFT}R`,
        when: "Always",
      },
    ]);
  });
  it("documents the draft workspace toggle", () => {
    expect(KEYBINDINGS.find((row) => row.command === "Composer: Toggle Workspace")).toEqual({
      command: "Composer: Toggle Workspace",
      keys: `${MOD}${SHIFT}G`,
      when: "Draft session composer",
    });
  });
  it("documents session and project cycling in the shortcut list", () => {
    const rows = KEYBINDINGS.filter((row) =>
      /^(Session|Project): (Previous|Next)$/.test(row.command),
    );
    expect(rows.map((row) => row.command)).toEqual([
      "Session: Previous",
      "Session: Next",
      "Project: Previous",
      "Project: Next",
    ]);
    expect(rows.every((row) => row.when === "!overlay && (!textFocus || emptyComposer)")).toBe(
      true,
    );
  });
  it("documents the notes panel toggle on a chord nothing else owns", () => {
    expect(KEYBINDINGS.find((row) => row.command === NOTES_PANEL_COMMAND)).toEqual({
      command: NOTES_PANEL_COMMAND,
      keys: `${MOD}${ALT}N`,
      when: "sessionFocus && !overlay",
    });
    expect(KEYBINDINGS.filter((row) => row.keys === `${MOD}N`)).toHaveLength(1);
    expect(KEYBINDINGS.find((row) => row.keys === `${MOD}N`)?.command).toBe("Session: New");
  });
  describe("notes panel rebinding", () => {
    beforeEach(mockLocalStorage);
    afterEach(() => localStorage.removeItem(KEYBINDING_OVERRIDES_KEY));

    const ctrlN = {
      code: "KeyN",
      metaKey: IS_MAC,
      ctrlKey: !IS_MAC,
      altKey: true,
      shiftKey: false,
    };

    it("fires on the default chord and honours a rebind or disable", () => {
      expect(keybindingPressed(NOTES_PANEL_COMMAND, ctrlN, true)).toBe(true);
      saveKeybindingOverride(NOTES_PANEL_COMMAND, { shortcut: "Option+KeyM" });
      expect(keybindingPressed(NOTES_PANEL_COMMAND, ctrlN, true)).toBe(false);
      saveKeybindingOverride(NOTES_PANEL_COMMAND, { disabled: true });
      expect(keybindingPressed(NOTES_PANEL_COMMAND, ctrlN, true)).toBe(false);
    });

    it("refuses to give the notes chord to another command", () => {
      expect(() =>
        saveKeybindingOverride("Tab: New", {
          shortcut: IS_MAC ? "Command+Option+KeyN" : "Control+Option+KeyN",
        }),
      ).toThrow("Already used by Toggle Notes Panel");
    });

    it("lets a command already moved onto the chord by the user keep it", () => {
      saveKeybindingOverride("Tab: New", { shortcut: "Option+KeyN" });
      expect(loadKeybindingOverrides()["Tab: New"]).toEqual({
        shortcut: "Option+KeyN",
      });
    });
  });
  it("documents same-tab session switching", () => {
    expect(KEYBINDINGS.filter((row) => row.command.includes("in Current Tab"))).toEqual([
      {
        command: "Session: Previous in Current Tab",
        keys: `${MOD}↑`,
        when: "!overlay && (!textFocus || emptyComposer)",
      },
      {
        command: "Session: Next in Current Tab",
        keys: `${MOD}↓`,
        when: "!overlay && (!textFocus || emptyComposer)",
      },
    ]);
  });
});

describe("format on save setting", () => {
  beforeEach(mockLocalStorage);
  afterEach(() => {
    localStorage.removeItem(FORMAT_ON_SAVE_KEY);
  });

  it("defaults to on", () => {
    expect(FORMAT_ON_SAVE_DEFAULT).toBe(true);
    expect(loadFormatOnSave()).toBe(true);
  });

  it("persists an off switch", () => {
    saveFormatOnSave(false);
    expect(localStorage.getItem(FORMAT_ON_SAVE_KEY)).toBe("0");
    expect(loadFormatOnSave()).toBe(false);
    saveFormatOnSave(true);
    expect(loadFormatOnSave()).toBe(true);
  });
});

describe("autosave setting", () => {
  beforeEach(mockLocalStorage);
  afterEach(() => {
    localStorage.removeItem(AUTOSAVE_KEY);
  });

  it("defaults to off and persists changes", () => {
    expect(AUTOSAVE_DEFAULT).toBe(false);
    expect(loadAutosave()).toBe(false);
    saveAutosave(true);
    expect(localStorage.getItem(AUTOSAVE_KEY)).toBe("1");
    expect(loadAutosave()).toBe(true);
  });
});

describe("diff viewer setting", () => {
  beforeEach(mockLocalStorage);
  afterEach(() => {
    localStorage.removeItem(DIFF_VIEWER_KEY);
  });

  it("defaults to the editor layout", () => {
    expect(DIFF_VIEWER_DEFAULT).toBe("editor");
    expect(loadDiffViewer()).toBe("editor");
  });

  it("persists the unified layout", () => {
    saveDiffViewer("unified");
    expect(localStorage.getItem(DIFF_VIEWER_KEY)).toBe("unified");
    expect(loadDiffViewer()).toBe("unified");
    saveDiffViewer("editor");
    expect(loadDiffViewer()).toBe("editor");
  });

  it("ignores unknown stored values", () => {
    localStorage.setItem(DIFF_VIEWER_KEY, "split");
    expect(loadDiffViewer()).toBe("editor");
  });
});

describe("diff layout setting", () => {
  beforeEach(mockLocalStorage);
  afterEach(() => {
    localStorage.removeItem(DIFF_LAYOUT_KEY);
  });

  it("defaults to the automatic layout", () => {
    expect(DIFF_LAYOUT_DEFAULT).toBe("auto");
    expect(loadDiffLayout()).toBe("auto");
  });

  it("persists the split layout", () => {
    saveDiffLayout("split");
    expect(localStorage.getItem(DIFF_LAYOUT_KEY)).toBe("split");
    expect(loadDiffLayout()).toBe("split");
    saveDiffLayout("inline");
    expect(loadDiffLayout()).toBe("inline");
    saveDiffLayout("auto");
    expect(loadDiffLayout()).toBe("auto");
  });

  it("ignores unknown stored values", () => {
    localStorage.setItem(DIFF_LAYOUT_KEY, "side-by-side");
    expect(loadDiffLayout()).toBe("auto");
  });
});

describe("file tab mode setting", () => {
  beforeEach(mockLocalStorage);
  afterEach(() => {
    localStorage.removeItem(FILE_TAB_MODE_KEY);
  });

  it("opens files beside chat by default", () => {
    expect(FILE_TAB_MODE_DEFAULT).toBe("pane");
    expect(loadFileTabMode()).toBe("pane");
  });

  it("persists top-level file tabs", () => {
    saveFileTabMode("workspace");
    expect(localStorage.getItem(FILE_TAB_MODE_KEY)).toBe("workspace");
    expect(loadFileTabMode()).toBe("workspace");
  });

  it("ignores unknown stored values", () => {
    localStorage.setItem(FILE_TAB_MODE_KEY, "window");
    expect(loadFileTabMode()).toBe("pane");
  });
});

describe("tab animations setting", () => {
  beforeEach(mockLocalStorage);
  afterEach(() => {
    localStorage.removeItem(TAB_ANIMATIONS_KEY);
  });

  it("defaults to off", () => {
    expect(TAB_ANIMATIONS_ENABLED_DEFAULT).toBe(false);
    expect(loadTabAnimationsEnabled()).toBe(false);
  });

  it("persists an off switch", () => {
    saveTabAnimationsEnabled(false);
    expect(localStorage.getItem(TAB_ANIMATIONS_KEY)).toBe("0");
    expect(loadTabAnimationsEnabled()).toBe(false);
    saveTabAnimationsEnabled(true);
    expect(loadTabAnimationsEnabled()).toBe(true);
  });
});

describe("collapsed project rail setting", () => {
  beforeEach(mockLocalStorage);
  afterEach(() => {
    localStorage.removeItem(COLLAPSED_PROJECT_RAIL_MODE_KEY);
  });

  it("defaults to the icon rail", () => {
    expect(COLLAPSED_PROJECT_RAIL_MODE_DEFAULT).toBe("compact");
    expect(loadCollapsedProjectRailMode()).toBe("compact");
  });

  it("persists the hidden mode and ignores unknown values", () => {
    saveCollapsedProjectRailMode("hidden");
    expect(localStorage.getItem(COLLAPSED_PROJECT_RAIL_MODE_KEY)).toBe("hidden");
    expect(loadCollapsedProjectRailMode()).toBe("hidden");

    localStorage.setItem(COLLAPSED_PROJECT_RAIL_MODE_KEY, "floating");
    expect(loadCollapsedProjectRailMode()).toBe("compact");
  });
});

describe("settings navigation", () => {
  it.each([
    ["Stay awake after agents finish", "general", "keep-awake-duration"],
    ["Show active extras in the message box", "chat", "model-controls"],
    ["Continue when the limit resets", "chat", "resume-at-reset"],
    ["Commit and pull request model", "worktrees", "git-generation-default"],
    ["Provider account limits", "usage", "account-limits"],
    ["Usage budgets", "usage", "usage-budgets"],
    ["Default shell by computer", "terminal", "host-shells"],
    ["Default shell", "terminal", "terminal-default-profile"],
    ["Hold background updates", "voice", "voice-hold-announcements"],
    ["Compact indicator", "voice", "voice-visual-style"],
    ["Call screen", "voice", "voice-call-visual"],
    ["Workflows", "workspace", "workspace-tasks"],
    ["Overview", "usage", "cost-overview"],
    ["Projects", "usage", "provider-usage"],
    ["Start MCP servers", "mcp", "mcp-loading"],
    ["Remote MCP access", "mcp", "remote-mcp-access"],
    ["Files and navigation", "workspace", null],
    ["Experimental features", "experimental", null],
  ] as const)("finds the visible label %s at its own destination", (label, section, settingId) => {
    expect(searchSettings(label)).toContainEqual(
      expect.objectContaining({ label, section, settingId }),
    );
  });

  it("keeps old page names and the Turkish Workflows label searchable", () => {
    for (const [query, section] of [
      ["Files and folders", "workspace"],
      ["Experimentals", "experimental"],
    ]) {
      expect(searchSettings(query)).toContainEqual(
        expect.objectContaining({ section, settingId: null }),
      );
    }
    expect(searchSettings("İş Akışları")[0]?.settingId).toBe("workspace-tasks");
    expect(settingsSectionForAnchor("general", "terminal-available-shells")).toBe("terminal");
    expect(searchSettings("Agent browser access")).toEqual([]);
    expect(searchSettings("Compact indicator", 50, false)).toEqual([]);
    expect(searchSettings("Hold background updates", 50, true, { silent: true })).toEqual([]);
    expect(searchSettings("Default shell")[0]?.section).toBe("terminal");
    expect(
      searchSettings("terminal").some(({ label }) => label === "Advanced terminal settings"),
    ).toBe(false);
  });

  it.each([
    ["phone", "connections-phone"],
    ["pairing", "connections-phone"],
    ["sharing", "connections-sharing"],
    ["ngrok", "connections-sharing"],
    ["tunnel", "connections-sharing"],
    ["automatically reconnect", "remote-auto-reconnect"],
  ])("finds the Connections target for %s", (query, settingId) => {
    expect(
      searchSettings(query).some(
        (result) => result.section === "connections" && result.settingId === settingId,
      ),
    ).toBe(true);
  });

  it.each(["devices", "sharing", "network", "computers", "bilgisayar"])(
    "finds Devices & sharing when searching for %s",
    (query) => {
      expect(searchSettings(query)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ section: "connections", sectionLabel: "Devices & sharing" }),
        ]),
      );
    },
  );

  it("lists each main destination under exactly one settings area", () => {
    const groups = settingsSectionsByGroup();
    expect(groups.map((group) => group.id)).toEqual([
      "account",
      "app",
      "conversation",
      "models",
      "workspace",
      "connections",
      "privacy",
      "tools",
      "help",
    ]);
    expect(groups[0]?.sections.map((section) => section.id)).toEqual(["account"]);
    const ids = groups.flatMap((group) => group.sections.map((section) => section.id));
    expect(ids).toHaveLength(26);
    expect(new Set(ids).size).toBe(26);
    expect([...ids].sort()).toEqual(SETTINGS_SECTIONS.map((section) => section.id).sort());
    for (const group of groups) {
      expect(group.sections.every((section) => section.group === group.id)).toBe(true);
    }
  });

  it("routes usage search and older provider anchors to the independent Usage page", () => {
    for (const anchor of [
      "provider-usage",
      "show-remaining-usage",
      "account-limits",
      "cost-overview",
    ]) {
      expect(settingsSectionForAnchor("providers", anchor)).toBe("usage");
    }
    expect(searchSettings("Show remaining usage")[0]?.section).toBe("usage");
    saveSettingsSection("usage");
    expect(loadSettingsSection()).toBe("usage");
    expect(settingsSectionForAnchor("providers", "provider-accounts")).toBe("providers");
  });

  it("finds a setting by the label of a control inside it", () => {
    for (const [query, settingId] of [
      ["Tinted", "canvas-background"],
      ["Default generation model", "git-generation-default"],
      ["Import sessions from other coding agents", "import-history"],
      ["Neural tree", "live-background"],
    ]) {
      expect(searchSettings(query, 100).map((result) => result.settingId)).toContain(settingId);
    }
  });

  it("keeps the old Models destination as a Providers alias without a separate rail entry", () => {
    expect(settingsSectionForAnchor("models")).toBe("providers");
    expect(settingsSectionForAnchor("models", "models-chat")).toBe("providers");
    expect(SETTINGS_SECTIONS.some((section) => section.id === "models")).toBe(false);
    expect(
      searchSettings("Default provider").some((result) => result.section === "providers"),
    ).toBe(true);
  });

  it("groups the sections by outcome", () => {
    const byGroup = Object.fromEntries(
      settingsSectionsByGroup().map((group) => [group.id, group.sections.map((s) => s.id)]),
    );
    expect(byGroup.app).toEqual([
      "general",
      "appearance",
      "keybindings",
      "archive",
      "experimental",
    ]);
    expect(byGroup.conversation).toEqual(["chat", "voice", "dictation", "notifications"]);
    expect(byGroup.models).toEqual(["providers", "decisionModels", "usage"]);
    expect(byGroup.tools).toEqual(["skills", "mcp", "tools", "computerUse"]);
    expect(searchSettings("Cua Driver").some((entry) => entry.section === "computerUse")).toBe(
      true,
    );
    expect(
      searchSettings("ByPilot").some(
        (entry) => entry.section === "computerUse" && entry.settingId === "computer-use-bypilot",
      ),
    ).toBe(true);
    expect(byGroup.workspace).toEqual(["workspace", "terminal", "worktrees"]);
    expect(byGroup.connections).toEqual(["connections", "integrations"]);
    expect(byGroup.privacy).toEqual(["groupLock", "permissions", "secrets"]);
    expect(byGroup.help).toEqual(["policies"]);
  });

  it("points every indexed setting at a real section", () => {
    const sections = new Set(SETTINGS_SECTIONS.map((section) => section.id));
    for (const entry of SETTINGS_INDEX) {
      expect(sections.has(entry.section), entry.id).toBe(true);
    }
  });

  it("routes experimental providers to Experimental features while disabled and to Services once enabled", () => {
    mockLocalStorage();
    expect(settingsSectionForAnchor("integrations", "gitlab")).toBe("experimental");
    expect(settingsSectionForAnchor("integrations", "slack")).toBe("experimental");
    expect(settingsSectionForAnchor("workspace", "workspace-social")).toBe("experimental");
    expect(
      searchSettings("GitLab").some(
        (result) => result.section === "integrations" && result.settingId === "gitlab",
      ),
    ).toBe(false);
    expect(
      searchSettings("GitLab").some(
        (result) =>
          result.section === "experimental" && result.settingId === "experimental-inbox-gitlab",
      ),
    ).toBe(true);

    saveExperimentalFeature("inbox-gitlab", true);
    expect(settingsSectionForAnchor("integrations", "gitlab")).toBe("integrations");
    expect(
      searchSettings("GitLab").some(
        (result) => result.section === "integrations" && result.settingId === "gitlab",
      ),
    ).toBe(true);
    saveExperimentalFeature("inbox-gitlab", false);
  });

  it.each([
    ["general", "remote-media", "chat"],
    ["general", "performance-trace", "policies"],
    ["general", "getting-started", "policies"],
    ["general", "import-history", "chat"],
    ["general", "session-folder", "workspace"],
    ["workspace", "exact-git-rewind", "worktrees"],
    ["account", "anonymous-statistics", "groupLock"],
    ["groupLock", "external-mcp-access", "mcp"],
    ["groupLock", "file-access", "permissions"],
    ["tools", "bykit-instructions", "providers"],
    ["notifications", "project-notifications", "notifications"],
    ["voice", "dictation-key", "dictation"],
  ] as const)("resolves %s/%s to %s", (oldSection, anchor, section) => {
    expect(settingsSectionForAnchor(oldSection, anchor)).toBe(section);
  });
});

describe("settings search", () => {
  it("routes dictation search results to the dictation page", () => {
    expect(searchSettings("dictation key")).toContainEqual(
      expect.objectContaining({ section: "dictation", settingId: "dictation-key" }),
    );
  });
  it.each([
    "transcript-preset",
    "transcript-surface",
    "transcript-surface-opacity",
    "transcript-surface-blur",
    "chat-message-color",
    "user-message-opacity",
    "transcript-body-ink",
    "transcript-chrome-ink",
    "transcript-cards",
    "transcript-actions",
  ])("opens Appearance for the transcript setting %s", (id) => {
    expect(settingsSectionForAnchor("chat", id)).toBe("appearance");
  });

  it("routes tool search results to one page with stable row anchors", () => {
    for (const query of ["viewport", "device", "logs", "development servers", "search engine"]) {
      const matches = searchSettings(query, 100).filter((result) => result.section === "tools");
      expect(matches.length, query).toBeGreaterThan(0);
      expect(matches.every((result) => result.sectionLabel === "Conversation tools")).toBe(true);
    }
    expect(
      SETTINGS_SECTIONS.filter((section) =>
        ["tools", "browser", "devices", "logs", "devServers"].includes(section.id),
      ).map((section) => section.id),
    ).toEqual(["tools"]);
  });
  it("returns nothing for an empty query", () => {
    expect(searchSettings("   ")).toEqual([]);
  });

  it.each(["wake up", "wake word", "uyandırma komutu"])(
    "finds voice activation when searching for %s",
    (query) => {
      expect(searchSettings(query)).toContainEqual(
        expect.objectContaining({ section: "voice", settingId: "voice-wake" }),
      );
    },
  );

  it("ranks label matches over keyword matches, and pages last", () => {
    expect(searchSettings("glass").map((result) => result.label)).toEqual([
      "Main pane glass",
      // Linux has no window glass setting.
      ...(IS_LINUX ? [] : ["Window glass"]),
      "Blur radius",
      "Main pane opacity",
      "Panel and menu blur",
      "Panel and menu opacity",
      "Reading look",
      "Sidebar opacity",
      "Your message opacity",
      "Appearance",
    ]);
  });

  it("finds a setting by a word that is not in its label", () => {
    expect(searchSettings("steer")[0]).toMatchObject({
      section: "chat",
      sectionLabel: "Chat",
      settingId: "composer-spelling",
      label: "Spelling and autocorrect",
    });

    expect(searchSettings("oxfmt")[0]).toMatchObject({
      section: "workspace",
      settingId: "format-on-save",
      label: "Format on save",
    });
  });

  it("returns a whole page with no setting id", () => {
    // Settings that mention skills (such as File access) follow the page itself.
    expect(searchSettings("skills")[0]).toEqual({
      section: "skills",
      sectionLabel: "Skills",
      settingId: null,
      label: "Skills",
    });
  });

  it("caps the result list", () => {
    expect(searchSettings("e", 4)).toHaveLength(4);
  });

  it("returns every match beyond the first eight up to the search limit", () => {
    const all = searchSettings("e");
    expect(all.length).toBeGreaterThan(8);
    expect(all.length).toBeLessThanOrEqual(SETTINGS_SEARCH_LIMIT);
    expect(searchSettings("e", SETTINGS_SEARCH_LIMIT + 1000).length).toBeGreaterThan(all.length);
  });

  it("finds the subagent view setting in workspace settings", () => {
    expect(searchSettings("subagent view")[0]).toMatchObject({
      section: "workspace",
      settingId: "subagent-view",
      label: "Subagent view",
    });
  });
});

describe("subagent view mode setting", () => {
  const SUBAGENT_VIEW_MODE_KEY = "bycoda.subagentViewMode";

  beforeEach(mockLocalStorage);
  afterEach(() => {
    localStorage.removeItem(SUBAGENT_VIEW_MODE_KEY);
  });

  it("opens subagents beside chat by default", () => {
    expect(SUBAGENT_VIEW_MODE_DEFAULT).toBe("pane");
    expect(loadSubagentViewMode()).toBe("pane");
  });

  it("persists pane, workspace, and legacy sheet modes and ignores invalid values", () => {
    saveSubagentViewMode("workspace");
    expect(localStorage.getItem(SUBAGENT_VIEW_MODE_KEY)).toBe("workspace");
    expect(loadSubagentViewMode()).toBe("workspace");

    saveSubagentViewMode("sheet");
    expect(loadSubagentViewMode()).toBe("sheet");

    saveSubagentViewMode("pane");
    expect(loadSubagentViewMode()).toBe("pane");

    localStorage.setItem(SUBAGENT_VIEW_MODE_KEY, "unknown");
    expect(loadSubagentViewMode()).toBe("pane");
  });
});
