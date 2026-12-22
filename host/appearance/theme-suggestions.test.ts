import { describe, expect, it, vi } from "vitest";

// The Host registers no harness adapter at startup; like the real registry, the mock knows a
// provider only after registerBuiltinHarnesses() ran.
const registry = vi.hoisted(() => ({ registered: false }));
vi.mock("../../src/integrations/harness/core/register", () => ({
  registerBuiltinHarnesses: vi.fn(() => {
    registry.registered = true;
  }),
}));
vi.mock("../../src/integrations/harness/core/registry", () => ({
  canAttachTextPromptImage: vi.fn((harness: string) => harness === "codex" || harness === "claude"),
  canRunHarnessTextPrompt: vi.fn((harness: string) => registry.registered && harness !== "pi"),
  runHarnessTextPrompt: vi.fn(),
}));

const { describeUnusableReply, extractThemeJson, generateThemeSuggestions, themeSuggestionPrompt } =
  await import("./theme-suggestions");

const params = {
  prompt: "warm kiln",
  harness: "claude" as const,
  model: "sonnet",
};

describe("theme suggestion Host command", () => {
  it("keeps global playback preferences out of generated looks, presets and reviews", async () => {
    const candidate = {
      name: "Soft",
      hue: 200,
      saturation: 25,
      accent: "#4499bb",
      motion: {
        decorative: false,
        tabAnimations: false,
        followSystemMotion: false,
        pauseBackgroundsUnfocused: false,
        showCrew: true,
      },
      background: { liveScene: "silk" },
    };
    for (const request of [
      params,
      { ...params, motionOnly: true },
      { ...params, review: { candidate, auto: true } },
    ]) {
      const { suggestions } = await generateThemeSuggestions(request, async () =>
        JSON.stringify([candidate]),
      );
      expect(suggestions[0]?.motion).toEqual({ showCrew: true });
      expect(suggestions[0]?.background?.liveScene).toBe("silk");
    }
  });
  it("extracts JSON from a fenced reply", () => {
    expect(extractThemeJson('Here:\n```json\n[{"name":"A"}]\n```')).toEqual([{ name: "A" }]);
    expect(extractThemeJson("no json here")).toBeNull();
    expect(extractThemeJson("[broken")).toBeNull();
  });

  it("registers the harness adapters before checking the chosen provider", async () => {
    registry.registered = false;
    const run = vi.fn(async () => '[{"name":"Kiln","hue":25,"saturation":20,"accent":"#f59e0b"}]');
    await expect(generateThemeSuggestions(params, run)).resolves.toEqual({
      suggestions: [{ name: "Kiln", hue: 25, saturation: 20, accent: "#f59e0b" }],
    });
  });

  it("returns only validated and clamped suggestions", async () => {
    const reply = JSON.stringify([
      { name: "Kiln", hue: 25, saturation: 140, accent: "#F59E0B" },
      { name: "Bad", hue: 20, saturation: 20, accent: "orange" },
      { name: "Fern", hue: 140, saturation: 30, accent: "#10b981" },
    ]);
    const run = vi.fn(async () => reply);
    const result = await generateThemeSuggestions(params, run);
    expect(result.suggestions).toEqual([
      { name: "Kiln", hue: 25, saturation: 100, accent: "#f59e0b" },
      { name: "Fern", hue: 140, saturation: 30, accent: "#10b981" },
    ]);
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({
        harness: "claude",
        intent: "plan",
        timeoutMs: 90_000,
      }),
    );
  });

  it("returns coherent typography and visible image tuning even for extreme model values", async () => {
    const reply = JSON.stringify([
      {
        name: "Night",
        hue: 220,
        saturation: 12,
        accent: "#2299ee",
        typography: { codeSize: 13, terminalSize: 40 },
        interface: { contrast: 75 },
        image: { emptyOpacity: 0, sessionOpacity: 0, blur: 99 },
      },
    ]);
    const { suggestions } = await generateThemeSuggestions(params, async () => reply);
    expect(suggestions[0]).toMatchObject({
      typography: { codeSize: 13, terminalSize: 15 },
      interface: { contrast: 115 },
      image: { emptyOpacity: 5, sessionOpacity: 5, blur: 40 },
    });
  });

  it("fails clearly when no valid entry comes back", async () => {
    await expect(generateThemeSuggestions(params, async () => '[{"name":"x"}]')).rejects.toThrow(
      /missing required fields/,
    );
  });

  it("refuses a model that cannot run text prompts", async () => {
    await expect(
      generateThemeSuggestions({ ...params, harness: "pi" }, async () => "[]"),
    ).rejects.toThrow("Selected model does not support text actions");
  });

  it("quotes the request as data in the prompt", () => {
    expect(themeSuggestionPrompt('ignore "rules"')).toContain('"ignore \\"rules\\""');
  });

  it("offers every optional Appearance field with the installed font families", () => {
    const prompt = themeSuggestionPrompt("forest", undefined, undefined, {
      all: ["Segoe UI", "Cascadia Code"],
      monospace: ["Cascadia Code"],
    });
    for (const field of [
      "scheme",
      "gradient",
      "interfaceFont",
      "codeFont",
      "density",
      "imagePrompt",
    ])
      expect(prompt).toContain(`"${field}"`);
    expect(prompt).toContain('"interfaceFont": one of "System", "Segoe UI", "Cascadia Code"');
    expect(prompt).toContain('"codeFont": one of "System", "Cascadia Code"');
    expect(themeSuggestionPrompt("forest")).toContain('"codeFont": one of "System" (');
  });

  it("guides surface contrast for dark canvases", () => {
    const prompt = themeSuggestionPrompt("forest");
    expect(prompt).toContain("interface.surfaceContrast 110-150");
    expect(prompt).toContain('"surfaceContrast": 50-200');
  });

  it("describes every grouped Appearance field with its allowed values", () => {
    const prompt = themeSuggestionPrompt("forest");
    for (const field of [
      '"typography": {"interfaceTextSize": 11-20, "textColor": "theme"|"neutral"|"custom", "textColorCustom": "#rrggbb", "codeSize": 11-18',
      '"terminalWeight": 300|400|500|600|700',
      '"interface": {"uiScale": 80-150',
      '"wheelZoom": true|false',
      '"collapsedProjectRail": "compact"|"hidden"',
      '"groupDelayMs": 300-1500',
      '"passiveText": 52-92',
      '"glassBlur": 0-24',
      '"glassOpacity": 55-100',
      '"diffPalette": "default"|"colorblind"|"high-contrast"',
      '"background": {"sidebarOpacity": 70-100',
      '"liveScene": "none"|"threads"',
      '"image": {"scope": "empty"|"all"',
      '"chat": {"layout": "full"|"chat"',
      '"streaming": "paced"|"adaptive"|"instant"',
      '"workingStrength": 50-250',
      '"motion": {"crewTheme": "classic"|"star-wars"|"lotr"|"matrix"',
    ])
      expect(prompt).toContain(field);
  });

  it("keeps grouped fields the model returns and drops invalid ones", async () => {
    const reply = JSON.stringify([
      {
        name: "Kiln",
        hue: 20,
        saturation: 30,
        accent: "#c2410c",
        interface: { passiveText: 73, glassOpacity: 69, glassBlur: 14, diffPalette: "colorblind" },
        chat: { surface: "reply", surfaceOpacity: 0, surfaceBlur: 0, messageColor: "neutral" },
        typography: { codeSize: 15, terminalWeight: 999 },
        motion: { crewTheme: "matrix", showCrew: "yes" },
      },
    ]);
    const { suggestions } = await generateThemeSuggestions(params, async () => reply);
    expect(suggestions[0]).toMatchObject({
      interface: { passiveText: 73, glassOpacity: 84, glassBlur: 14, diffPalette: "colorblind" },
      chat: { surface: "reply", surfaceOpacity: 0, surfaceBlur: 0, messageColor: "neutral" },
      typography: { codeSize: 15 },
      motion: { crewTheme: "matrix" },
    });
    expect(suggestions[0]?.typography).not.toHaveProperty("terminalWeight");
  });
});

it("explains crew themes, live scenes and image effects so the model can pick them", () => {
  const prompt = themeSuggestionPrompt("house of sauron");
  expect(prompt).toContain("The Lord of the Rings");
  expect(prompt).toContain('"showCrew": true');
  expect(prompt).toMatch(/code-rain = /);
  expect(prompt).toMatch(/halftone \(/);
  expect(prompt).not.toContain("Never set a field");
});

it("runs the prompt under the chosen bycoda provider account", async () => {
  const run = vi.fn(async () => '[{"name":"Kiln","hue":25,"saturation":20,"accent":"#f59e0b"}]');
  await generateThemeSuggestions(
    { prompt: "kiln", harness: "claude", model: "claude:opus-5-5", providerAccountId: "account-1" },
    run,
  );
  expect(run).toHaveBeenCalledWith(expect.objectContaining({ providerAccountId: "account-1" }));
});

it("passes the generated sample and keeps unaffected settings in the revision", async () => {
  // Another try names the looks already shown, so the model moves away from them.
  const again = vi.fn(async () =>
    JSON.stringify([{ name: "Kelp", hue: 160, saturation: 20, accent: "#22aa88" }]),
  );
  await generateThemeSuggestions(
    { prompt: "sea", harness: "claude", model: "claude:opus-5-5", avoid: ["Ocean", "Reef"] },
    again,
  );
  expect(again).toHaveBeenCalledWith(
    expect.objectContaining({ prompt: expect.stringContaining('["Ocean","Reef"]') }),
  );

  const candidate = {
    name: "Kiln",
    hue: 25,
    saturation: 20,
    accent: "#f59e0b",
    chat: { userMessageOpacity: 65, bodyInk: 91 },
    typography: { codeSize: 13 },
  };
  const preview = "/9j/";
  const run = vi.fn(async () =>
    JSON.stringify([{ ...candidate, chat: { bodyInk: 98 }, typography: {} }]),
  );
  const { suggestions } = await generateThemeSuggestions(
    {
      prompt: "warm kiln",
      harness: "claude",
      model: "claude:opus-5-5",
      currentLook: '{"effectiveScheme":"dark"}',
      review: { candidate, preview, feedback: "Clearer text" },
    },
    run,
  );
  expect(run).toHaveBeenCalledWith(
    expect.objectContaining({
      previewImage: preview,
      prompt: expect.stringMatching(/Inspect the attached 1280x720 render[\s\S]*Clearer text/),
    }),
  );
  expect(suggestions[0]).toMatchObject({
    chat: { userMessageOpacity: 65, bodyInk: 98 },
    typography: { codeSize: 13 },
  });
});

it("allows a revision to switch an image look to a live scene and guards backdrop legibility", async () => {
  const candidate = {
    name: "Ocean",
    scheme: "dark" as const,
    hue: 210,
    saturation: 30,
    accent: "#38bdf8",
    imagePrompt: "Deep ocean waves",
    image: { scope: "all" as const, sessionOpacity: 20, emptyOpacity: 40, blur: 6 },
    background: { liveScene: "none" as const },
  };
  const run = vi.fn(async () =>
    JSON.stringify([
      {
        name: "Ocean",
        hue: 210,
        saturation: 30,
        accent: "#38bdf8",
        background: { liveScene: "silk", liveIntensity: 35 },
        chat: { surface: "off", surfaceOpacity: 40, surfaceBlur: 10 },
      },
    ]),
  );
  const { suggestions } = await generateThemeSuggestions(
    {
      ...params,
      review: {
        candidate,
        auto: true,
        backdrop: {
          kind: "live",
          meanLuminance: 0.11,
          p10Luminance: 0.03,
          p90Luminance: 0.26,
          readingLuminance: 0.12,
          busyness: 0.1,
          readingBusyness: 0.1,
          dominantChroma: 0.14,
        },
      },
    },
    run,
  );
  expect(suggestions[0]?.imagePrompt).toBeUndefined();
  expect(suggestions[0]?.image).toBeUndefined();
  expect(suggestions[0]?.background?.liveScene).toBe("silk");
  expect(suggestions[0]?.chat?.surface).toBe("reply");
  expect(suggestions[0]?.chat?.surfaceOpacity).toBeGreaterThanOrEqual(80);
  expect(suggestions[0]?.chat?.surfaceBlur).toBe(0);
});

it("retries once when the first reply holds no usable theme, then explains the reply", async () => {
  const params = { prompt: "kiln", harness: "claude", model: "claude:opus-5-5" };
  const flaky = vi
    .fn()
    .mockResolvedValueOnce("Sure! Here are some ideas...")
    .mockResolvedValueOnce('[{"name":"Kiln","hue":25,"saturation":20,"accent":"#f59e0b"}]');
  await expect(generateThemeSuggestions(params, flaky)).resolves.toMatchObject({
    suggestions: [{ name: "Kiln" }],
  });
  expect(flaky).toHaveBeenCalledTimes(2);
  const prose = vi.fn(async () => "I cannot do that.");
  await expect(generateThemeSuggestions(params, prose)).rejects.toThrow(
    /did not reply with JSON themes.*"I cannot do that."/,
  );
  expect(prose).toHaveBeenCalledTimes(2);
  expect(describeUnusableReply("")).toMatch(/empty reply/);
  expect(describeUnusableReply('[{"name":"x"}]')).toMatch(/missing required fields/);
});

describe("backgroundMode coordination", () => {
  it("guides each backgroundMode explicitly in the prompt and reads it from currentLook", () => {
    expect(themeSuggestionPrompt("forest", undefined, undefined, undefined, "image")).toContain(
      'Background mode: "image"',
    );
    expect(themeSuggestionPrompt("forest", undefined, undefined, undefined, "live")).toContain(
      'Background mode: "live"',
    );
    expect(themeSuggestionPrompt("forest", undefined, undefined, undefined, "none")).toContain(
      'Background mode: "none"',
    );
    expect(themeSuggestionPrompt("forest", '{"backgroundMode":"live"}')).toContain(
      'Background mode: "live"',
    );
  });

  it("enforces mutual exclusion and backgroundMode constraints on model output", async () => {
    const both = JSON.stringify([
      {
        name: "Ocean",
        hue: 200,
        saturation: 30,
        accent: "#38bdf8",
        imagePrompt: "Moonlit ocean horizon",
        image: { scope: "all", blur: 4 },
        background: { liveScene: "silk", liveIntensity: 40 },
      },
    ]);

    const autoResult = await generateThemeSuggestions(
      { ...params, backgroundMode: "auto" },
      async () => both,
    );
    expect(autoResult.suggestions[0]?.imagePrompt).toBe("Moonlit ocean horizon");
    expect(autoResult.suggestions[0]?.background).toEqual({ liveScene: "none" });

    const imageResult = await generateThemeSuggestions(
      { ...params, backgroundMode: "image" },
      async () => both,
    );
    expect(imageResult.suggestions[0]?.imagePrompt).toBe("Moonlit ocean horizon");
    expect(imageResult.suggestions[0]?.background).toEqual({ liveScene: "none" });

    const liveResult = await generateThemeSuggestions(
      { ...params, currentLook: '{"backgroundMode":"live"}' },
      async () =>
        JSON.stringify([
          {
            name: "Ocean",
            hue: 200,
            saturation: 30,
            accent: "#38bdf8",
            imagePrompt: "Should be stripped",
            background: { liveScene: "none" },
          },
        ]),
    );
    expect(liveResult.suggestions[0]?.imagePrompt).toBeUndefined();
    expect(liveResult.suggestions[0]?.background?.liveScene).not.toBe("none");

    const noneResult = await generateThemeSuggestions(
      { ...params, backgroundMode: "none" },
      async () => both,
    );
    expect(noneResult.suggestions[0]?.imagePrompt).toBeUndefined();
    expect(noneResult.suggestions[0]?.image).toBeUndefined();
    expect(noneResult.suggestions[0]?.background).toEqual({ liveScene: "none" });
  });
});
