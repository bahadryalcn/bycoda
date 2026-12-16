// @vitest-environment happy-dom
import { createHash } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
import {
  createDesktopPreferencesControl,
  type DesktopPreferencesSnapshot,
  type DesktopPreferencesStatus,
} from "./desktopPreferencesControl";
import { loadPromptTemplates } from "./promptTemplates";
import { loadProjectProviderSettings, setProjectProviderHidden } from "./projectProviders";
import { loadDefaultModels, loadLastModelChoice } from "./models";
import { loadGlobalSessionDefaults } from "./providerSessionDefaults";
import { loadVoiceSettings } from "../../voice/model/voiceSettings";
import { loadThemePreference } from "../../settings/model/appearance";
import { loadAppearancePreferences } from "../../settings/model/appearancePreferences";
vi.mock("../../settings/model/agentDefaults", () => ({
  saveAgentDefaultConfirmed: async (key: string, value: unknown) => {
    const { acceptAgentDefaults, legacyAgentDefaults } =
      await import("../../settings/model/agentDefaultsStore");
    acceptAgentDefaults({ agentDefaults: { ...legacyAgentDefaults(), [key]: value } });
    return true;
  },
}));
const privacy = vi.hoisted(() => ({
  lockedGroupIds: new Set<string>(),
  lockedProjectKeys: new Set<string>(),
}));
vi.mock("../../group-lock/model/groupLock", () => ({
  getGroupLockView: () => ({ lock: privacy }),
}));
beforeEach(() => {
  localStorage.clear();
  privacy.lockedGroupIds.clear();
  privacy.lockedProjectKeys.clear();
});
function fixture() {
  let valid = true;
  let number = 0;
  const control = createDesktopPreferencesControl({
    salt: () => "window",
    hash: async (text) => createHash("sha256").update(text).digest("hex"),
  });
  const context = {
    environmentId: "host",
    sourceSessionId: "session",
    projectCwd: "/project",
    workingCwd: "/checkout",
    valid: () => valid,
  };
  const read = async () =>
    (await control(context, "preferences.read", {})) as DesktopPreferencesSnapshot;
  const patch = async (change: Record<string, unknown>, revision?: string) =>
    (await control(context, "preferences.patch", {
      operationId: `op-${++number}`,
      expectedRevision: revision ?? (await read()).revision,
      change,
    })) as DesktopPreferencesStatus;
  return {
    control,
    context,
    read,
    patch,
    close: () => {
      valid = false;
    },
  };
}
it("binds global Room preference changes to the real thread and rechecks authority", async () => {
  const f = fixture();
  const context = {
    environmentId: "host",
    sourceThreadId: "room",
    valid: () => true,
    authorize: vi.fn(async () => false),
  };
  const snapshot = (await f.control(context, "preferences.read", {})) as DesktopPreferencesSnapshot;
  expect(snapshot.sourceThreadId).toBe("room");
  expect(snapshot.sourceSessionId).toBeUndefined();
  const previous = loadThemePreference();
  const result = (await f.control(context, "preferences.patch", {
    operationId: "room-op",
    expectedRevision: snapshot.revision,
    change: { kind: "theme", value: previous === "dark" ? "light" : "dark" },
  })) as DesktopPreferencesStatus;
  expect(context.authorize).toHaveBeenCalledOnce();
  expect(result.state).toBe("failed");
  expect(loadThemePreference()).toBe(previous);
  const other = { ...context, sourceThreadId: "other" };
  expect(await f.control(other, "preferences.status", { operationId: "room-op" })).toEqual({
    state: "unknown",
  });
  context.authorize.mockResolvedValue(true);
  const applied = (await f.control(context, "preferences.patch", {
    operationId: "room-op-2",
    expectedRevision: snapshot.revision,
    change: { kind: "theme", value: previous === "dark" ? "light" : "dark" },
  })) as DesktopPreferencesStatus;
  expect(applied.state).toBe("applied");
  expect(loadThemePreference()).not.toBe(previous);
});
it("changes application preferences through existing owners while preserving microphone opt-in", async () => {
  const f = fixture();
  expect((await f.patch({ kind: "theme", value: "light" })).state).toBe("applied");
  expect(loadThemePreference()).toBe("light");
  expect((await f.patch({ kind: "density", value: "touch" })).state).toBe("applied");
  expect(loadAppearancePreferences().controlDensity).toBe("touch");
  const enabled = loadVoiceSettings().enabled;
  expect(
    (
      await f.patch({
        kind: "voice",
        value: { compact: true, manualTurnEnd: true, idleSleepMinutes: 15 },
      })
    ).state,
  ).toBe("applied");
  expect(loadVoiceSettings()).toMatchObject({
    enabled,
    compact: true,
    manualTurnEnd: true,
    idleSleepMinutes: 15,
    manualTurnEndRevision: 1,
  });
  expect((await f.patch({ kind: "voice", value: { enabled: true } })).state).toBe("failed");
  expect(loadVoiceSettings().enabled).toBe(enabled);
  expect((await f.patch({ kind: "voice", value: { python: "unsafe" } })).state).toBe("failed");
});
it("includes application settings in the review revision", async () => {
  const f = fixture(),
    stale = await f.read();
  await f.patch({
    kind: "density",
    value: stale.application.density === "touch" ? "compact" : "touch",
  });
  expect((await f.patch({ kind: "theme", value: "dark" }, stale.revision)).state).toBe("failed");
});
it("reviews, validates and reads back partial appearance changes across sections", async () => {
  const f = fixture();
  const before = await f.read();
  const value = {
    hue: 170,
    saturation: 27,
    darkLightness: 8,
    accent: "#12abef",
    scheme: "dark",
    preferences: {
      wheelZoom: false,
      interfaceTextSize: 16,
      terminalSize: 17,
      stripedGroups: true,
      transcriptSurfaceOpacity: 0,
    },
    gradient: {
      enabled: true,
      style: "mesh",
      angle: 127,
      strength: 60,
      colors: ["#112233", "#abcdef", "#223344"],
    },
    sessionList: { showModel: false, density: "detailed" },
    tint: { source: "accent", strength: 110 },
    working: { style: "steady" },
    scrollbar: { size: "large" },
    motion: {
      tabAnimations: false,
      motionChoice: false,
      followSystemMotion: true,
      pauseBackgroundsUnfocused: false,
    },
    live: { scene: "threads", intensity: 0.3 },
    glass: { sidebarOpacity: 0.9, mainOpacity: 0.85 },
    image: { sessionOpacity: 0.25, blur: 4 },
    panelBlur: 0,
    panelOpacity: 95,
    diffPalette: "colorblind",
    streaming: "instant",
    transcriptLayout: "chat",
    collapsedProjectRail: "hidden",
    groupDelayMs: 900,
  };
  for (const invalid of [
    { preferences: { wheelZoom: 1 } },
    { gradient: { colors: ["oops"] } },
    { image: { path: "local" } },
    { unknown: true },
    { groupDelayMs: 200 },
    { live: {} },
    { motion: { motionChoice: "no" } },
  ]) {
    expect((await f.patch({ kind: "appearance", value: { hue: 17, ...invalid } })).state).toBe(
      "failed",
    );
    expect((await f.read()).application.appearance).toEqual(before.application.appearance);
  }
  const result = await f.patch({ kind: "appearance", value });
  expect(result.state).toBe("applied");
  expect((await f.read()).application.appearance).toMatchObject(value);
  expect((await f.patch({ kind: "appearance", value: { hue: 3 } }, before.revision)).state).toBe(
    "failed",
  );
  expect(
    (
      await f.patch({
        kind: "appearance",
        value: { preferences: { wheelZoom: true }, panelBlur: null },
      })
    ).state,
  ).toBe("applied");
  expect((await f.read()).application.appearance).toMatchObject({
    ...value,
    preferences: { ...value.preferences, wheelZoom: true },
    panelBlur: null,
  });
});
it("changes every advertised appearance field and reads the complete result back", async () => {
  const f = fixture();
  const {
    application: { appearance, appearanceOptions },
  } = await f.read();
  const sample = (options: unknown, current: unknown): unknown => {
    if (Array.isArray(options)) return options.find((v) => v !== current);
    if (options === "boolean") return !current;
    if (typeof options === "string") {
      if (options.startsWith("three")) return ["#112233", "#445566", "#778899"];
      if (options.includes("#rrggbb")) return "#4477aa";
      return "Consolas";
    }
    if (!options || typeof options !== "object") throw new Error("Missing appearance options");
    if ("min" in options && "max" in options)
      return current === options.min ? options.max : options.min;
    expect(Object.keys(options).sort()).toEqual(Object.keys(current as object).sort());
    return Object.fromEntries(
      Object.entries(options).map(([key, child]) => [
        key,
        sample(child, (current as Record<string, unknown>)[key]),
      ]),
    );
  };
  const value = sample(appearanceOptions, appearance);
  const countFields = (node: unknown): number =>
    node && typeof node === "object" && !Array.isArray(node)
      ? Object.values(node).reduce<number>((total, child) => total + countFields(child), 0)
      : 1;
  expect(countFields(value)).toBeGreaterThanOrEqual(101);
  const result = await f.patch({ kind: "appearance", value });
  expect((await f.read()).application.appearance).toEqual(value);
  expect(result.state).toBe("applied");
});
it("validates readability before writing and verifies independent glass values", async () => {
  const f = fixture();
  const original = await f.read();
  const value = {
    contrast: 122,
    passiveText: 76,
    glassOpacity: 90,
    glassBlur: 0,
    diffPalette: "colorblind",
  };
  for (const invalid of [{ passiveText: 93 }, { glassOpacity: 54 }, { unknown: true }]) {
    expect((await f.patch({ kind: "readability", value: { ...value, ...invalid } })).state).toBe(
      "failed",
    );
    expect((await f.read()).application.readability).toEqual(original.application.readability);
  }
  expect((await f.patch({ kind: "readability", value })).state).toBe("applied");
  expect((await f.read()).application.readability).toEqual(value);
  expect(
    (await f.patch({ kind: "readability", value: { glassOpacity: 100 } }, original.revision)).state,
  ).toBe("failed");
});
it("round-trips a reading surface including zero values and spacing", async () => {
  const f = fixture();
  const value = {
    surface: "reply",
    surfaceOpacity: 0,
    surfaceBlur: 0,
    letterSpacing: -2,
    lineSpacing: 3,
  };
  expect((await f.patch({ kind: "transcript", value })).state).toBe("applied");
  expect((await f.read()).application.transcript).toMatchObject(value);
  expect((await f.patch({ kind: "transcript", value: { lineSpacing: 13 } })).state).toBe("failed");
});
it("reads and patches chat appearance only through a current, approved review", async () => {
  const f = fixture();
  const authorize = vi.fn(async () => false);
  const context = { ...f.context, authorize };
  const original = await f.read();
  const patch = async (operationId: string, value: Record<string, unknown>) =>
    (await f.control(context, "preferences.patch", {
      operationId,
      expectedRevision: original.revision,
      change: { kind: "chatMessages", value },
    })) as DesktopPreferencesStatus;
  expect(original.application.chatMessages).toEqual({
    userMessageOpacity: 42,
    assistantMessageOpacity: 90,
    messageColor: "theme",
  });
  expect((await patch("denied", { assistantMessageOpacity: 70 })).state).toBe("failed");
  expect(authorize).toHaveBeenCalledOnce();
  authorize.mockResolvedValue(true);
  expect((await patch("invalid", { userMessageOpacity: 101, messageColor: "neutral" })).state).toBe(
    "failed",
  );
  expect((await f.read()).application.chatMessages).toEqual(original.application.chatMessages);
  const result = await patch("allowed", { assistantMessageOpacity: 70, messageColor: "neutral" });
  expect(result.state).toBe("applied");
  expect(result.snapshot?.application.chatMessages).toEqual({
    userMessageOpacity: 42,
    assistantMessageOpacity: 70,
    messageColor: "neutral",
  });
  expect(result.snapshot?.application.transcript.surfaceOpacity).toBe(70);
  expect((await patch("stale", { userMessageOpacity: 40 })).state).toBe("failed");
});
it("reads cached metadata only, explicitly reads a reviewed body, and uses canonical template mutations", async () => {
  const f = fixture();
  expect((await f.read()).atomic).toBe(false);
  expect(
    (
      await f.patch({
        kind: "templateCreate",
        templateId: "one",
        name: "Saved",
        body: "Hello {{cursor}}",
        trigger: ";hi",
      })
    ).state,
  ).toBe("applied");
  const snapshot = await f.read();
  expect(snapshot.templates[0]).not.toHaveProperty("body");
  expect(
    await f.control(f.context, "preferences.templateRead", {
      templateId: "one",
      expectedRevision: snapshot.revision,
    }),
  ).toMatchObject({ template: { body: "Hello {{cursor}}", trigger: "hi" } });
  expect(
    (await f.patch({ kind: "templateUpdate", templateId: "one", name: "Changed", body: "Changed" }))
      .state,
  ).toBe("applied");
  expect(loadPromptTemplates()[0].body).toBe("Changed");
  expect((await f.patch({ kind: "templateDelete", templateId: "one" })).state).toBe("applied");
  expect(loadPromptTemplates()).toEqual([]);
});
it("refuses stale review, duplicate trigger, injected fields and unknown model without changing canonical data", async () => {
  const f = fixture();
  const stale = (await f.read()).revision;
  await f.patch({
    kind: "templateCreate",
    templateId: "one",
    name: "One",
    body: "Text",
    trigger: "same",
  });
  expect((await f.patch({ kind: "templateDelete", templateId: "one" }, stale)).state).toBe(
    "failed",
  );
  expect(
    (
      await f.patch({
        kind: "templateCreate",
        templateId: "two",
        name: "Two",
        body: "Text",
        trigger: "same",
      })
    ).state,
  ).toBe("failed");
  expect(
    (await f.patch({ kind: "globalDefaultModel", harness: "claude", model: "invented" })).state,
  ).toBe("failed");
  expect((await f.patch({ kind: "templateDelete", templateId: "one", cwd: "/other" })).state).toBe(
    "failed",
  );
  expect(loadPromptTemplates()).toHaveLength(1);
});
it("preserves hidden provider metadata when restoring project inheritance", async () => {
  const f = fixture();
  setProjectProviderHidden("/project", "codex", true);
  const snapshot = await f.read();
  const provider = snapshot.providers.find((row) => row.models.length && !row.hidden)!;
  expect(provider).toBeTruthy();
  expect(
    (
      await f.patch({
        kind: "projectDefaultProvider",
        harness: provider.id,
        model: provider.models[0].id,
      })
    ).state,
  ).toBe("applied");
  expect((await f.patch({ kind: "projectReset" })).state).toBe("applied");
  expect(loadProjectProviderSettings("/project")).toEqual({ hidden: ["codex"] });
});
it("updates only canonical future-session defaults, validating cached model settings and runtime choices", async () => {
  const f = fixture();
  const provider = (await f.read()).providers.find((row) =>
    row.models.some((model) => model.settings.some((setting) => setting.options.length)),
  )!;
  const model = provider.models.find((model) =>
    model.settings.some((setting) => setting.options.length),
  )!;
  const setting = model.settings.find((setting) => setting.options.length)!;
  for (const kind of ["globalDefaultProvider", "globalDefaultModel", "projectDefaultModel"])
    expect((await f.patch({ kind, harness: provider.id, model: model.id })).state).toBe("applied");
  expect(loadLastModelChoice()).toEqual({ harness: provider.id, model: model.id });
  expect(loadDefaultModels()[provider.id]).toBe(model.id);
  const wanted = {
    ...(provider.runtimeModes[0] ? { runtimeMode: provider.runtimeModes[0] } : {}),
    ...(setting.effort
      ? { effort: setting.options[0].value }
      : { extras: { [setting.id]: setting.options[0].value } }),
  };
  for (const kind of ["globalProviderDefaults", "projectProviderDefaults"])
    expect(
      (await f.patch({ kind, harness: provider.id, model: model.id, defaults: wanted })).state,
    ).toBe("applied");
  expect(loadGlobalSessionDefaults()[provider.id]).toEqual(wanted);
  expect(loadProjectProviderSettings("/project").defaults?.[provider.id]).toEqual(wanted);
  const raw = localStorage.getItem("bycoda.providerSessionDefaults.v1");
  for (const invalid of [
    { runtimeMode: false },
    { extras: null },
    { extras: { secret: "not-a-model-option" } },
    { effort: 123 },
  ])
    expect(
      (
        await f.patch({
          kind: "globalProviderDefaults",
          harness: provider.id,
          model: model.id,
          defaults: invalid,
        })
      ).state,
    ).toBe("failed");
  expect(localStorage.getItem("bycoda.providerSessionDefaults.v1")).toBe(raw);
});
it("refuses a source that closes during patch review and reserves concurrent operation IDs before awaiting", async () => {
  let open = true;
  let invalidate = false;
  const control = createDesktopPreferencesControl({
    salt: () => "test",
    hash: async (value) => {
      if (invalidate) open = false;
      return createHash("sha256").update(value).digest("hex");
    },
  });
  const context = {
    environmentId: "host",
    sourceSessionId: "source",
    projectCwd: "/project",
    workingCwd: "/checkout",
    valid: () => open,
  };
  const snapshot = (await control(context, "preferences.read", {})) as DesktopPreferencesSnapshot;
  invalidate = true;
  expect(
    await control(context, "preferences.patch", {
      expectedRevision: snapshot.revision,
      operationId: "closed",
      change: { kind: "templateCreate", templateId: "one", name: "One", body: "Text" },
    }),
  ).toMatchObject({ state: "failed" });
  expect(loadPromptTemplates()).toEqual([]);
  const f = fixture();
  const revision = (await f.read()).revision;
  const results = await Promise.allSettled([
    f.control(f.context, "preferences.patch", {
      expectedRevision: revision,
      operationId: "same",
      change: { kind: "templateCreate", templateId: "one", name: "One", body: "Text" },
    }),
    f.control(f.context, "preferences.patch", {
      expectedRevision: revision,
      operationId: "same",
      change: { kind: "projectReset" },
    }),
  ]);
  expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
  expect(loadPromptTemplates()).toHaveLength(1);
});
it("binds receipts to exact input, never replays, rechecks privacy after await, and refuses closed sources", async () => {
  const f = fixture();
  const input = {
    operationId: "saved",
    expectedRevision: (await f.read()).revision,
    change: { kind: "templateCreate", templateId: "one", name: "One", body: "Text" },
  };
  expect(await f.control(f.context, "preferences.patch", input)).toMatchObject({
    state: "applied",
  });
  expect(await f.control(f.context, "preferences.patch", input)).toMatchObject({
    state: "applied",
  });
  expect(loadPromptTemplates()).toHaveLength(1);
  await expect(
    f.control(f.context, "preferences.patch", { ...input, change: { kind: "projectReset" } }),
  ).rejects.toThrow("identity");
  expect(await f.control(f.context, "preferences.status", { operationId: "missing" })).toEqual({
    state: "unknown",
  });
  f.close();
  await expect(f.read()).rejects.toThrow("unavailable");
  let open = true;
  const control = createDesktopPreferencesControl({
    hash: async () => {
      open = false;
      return "hash";
    },
  });
  await expect(
    control({ ...f.context, valid: () => open }, "preferences.read", {}),
  ).rejects.toThrow("unavailable");
});
