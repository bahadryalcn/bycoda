import { describe, expect, it, vi } from "vitest";
import {
  APPEARANCE_SCHEMA_VERSION,
  APPEARANCE_CATEGORIES,
  AccountRequestTimeoutError,
  MAX_SHARED_APPEARANCE_BYTES,
  PREVIEW_SAMPLE,
  PublishAppearanceRequestSchema,
  SharedAppearancePayloadSchema,
  SharedAppearanceReadPayloadSchema,
  SharedAppearanceSummarySchema,
  appearanceCategoriesOf,
  appearanceImagePath,
  appearanceMiniature,
  appearanceWorkbenchPreview,
  createAccountClient,
  pickAppearanceCategories,
  sharedAppearancePayloadBytes,
  type PublishAppearanceRequest,
  type SharedAppearancePayload,
} from "./index.ts";
import { createMockAccountServer } from "./mock/index.ts";

const payload = {
  schema: APPEARANCE_SCHEMA_VERSION,
  scheme: "dark",
  hue: 225,
  saturation: 36,
  darkLightness: 12,
  accent: "#a7bbff",
  canvasBackground: "tinted",
  gradient: {
    style: "linear",
    angle: 135,
    strength: 45,
    stops: [
      { color: "#2d3865", position: 0 },
      { color: "#37305a", position: 100 },
    ],
  },
} satisfies SharedAppearancePayload;

const publish = {
  name: "Blue Hour",
  description: "Indigo with a soft violet edge.",
  tags: ["indigo"],
  visibility: "public",
  showAuthor: true,
  payload,
} satisfies PublishAppearanceRequest;

const now = new Date("2026-11-08T12:00:00.000Z");

function setup() {
  const server = createMockAccountServer({ now: () => now });
  const client = (token: string | null) =>
    createAccountClient({
      baseUrl: "https://api.example.test",
      getAccessToken: () => token,
      fetch: server.fetch,
    });
  return { server, signedIn: client("mock-token"), guest: client(null) };
}

describe("shared appearance payload", () => {
  it("accepts the versioned visual fields and preserves explicit values", () => {
    const full = {
      ...payload,
      accentReadability: "auto",
      codeTheme: "dracula",
      codeFont: '"JetBrains Mono", monospace',
      interfaceTextSize: 16,
      panelBlur: null,
      glass: { sidebarOpacity: 0.15, mainOpacity: 1 },
      live: { scene: "soft-aurora", intensity: 0.25 },
      transcript: { transcriptSurface: "column", fileToneDocs: "teal", userMessageOpacity: 0 },
    };
    expect(SharedAppearancePayloadSchema.parse(full)).toEqual(full);
  });

  it("rejects local settings and unknown keys at every request level", () => {
    for (const key of [
      "imageId",
      "backgroundPaths",
      "creation",
      "uiScale",
      "controlDensity",
      "sessionList",
      "wordWrap",
      "chatWidth",
      "motion",
    ]) {
      expect(SharedAppearancePayloadSchema.safeParse({ ...payload, [key]: "local" }).success).toBe(
        false,
      );
    }
    for (const extra of [
      { glass: { local: true } },
      { background: { media: "image", path: "/tmp/image.png" } },
      { layout: { sessionList: { density: "compact", local: true } } },
      { layout: { stripes: { sessions: true, local: true } } },
      { motion: { crewTheme: "classic", local: true } },
      { live: { scene: "threads", intensity: 0.25, html: "<div>" } },
      { live: { scene: "file:///var/theme.html", intensity: 0.25 } },
      {
        gradient: {
          ...payload.gradient,
          stops: [{ color: "url(file:///var/image.png)", position: 0 }],
        },
      },
      { textColor: { source: "custom", path: "/tmp/color" } },
      { transcript: { local: true } },
    ]) {
      expect(SharedAppearancePayloadSchema.safeParse({ ...payload, ...extra }).success).toBe(false);
    }
    expect(PublishAppearanceRequestSchema.safeParse({ ...publish, ownerId: "local" }).success).toBe(
      false,
    );
  });

  it("rejects invalid colors, numbers, font names and oversized payloads", () => {
    for (const extra of [
      { accent: "#123" },
      { hue: Infinity },
      { saturation: NaN },
      { darkLightness: 31 },
      { interfaceTextSize: 13.5 },
      { codeSize: 19 },
      {
        scrollbar: {
          color: "custom",
          customColor: "#aabbcc",
          size: "wide",
          visibility: "always",
          strength: 100,
        },
      },
      { interfaceFont: "C:\\Fonts\\custom.ttf" },
      { codeFont: "monospace; color:red" },
      { terminalFont: "a".repeat(65) },
    ]) {
      expect(SharedAppearancePayloadSchema.safeParse({ ...payload, ...extra }).success).toBe(false);
    }
    const oversized = { ...payload, interfaceFont: "a".repeat(MAX_SHARED_APPEARANCE_BYTES) };
    expect(sharedAppearancePayloadBytes(oversized)).toBeGreaterThan(MAX_SHARED_APPEARANCE_BYTES);
    const sizeCheck = SharedAppearancePayloadSchema.safeParse(oversized);
    expect(sizeCheck.error?.issues).toContainEqual(
      expect.objectContaining({
        message: `Appearance payload must be at most ${MAX_SHARED_APPEARANCE_BYTES} UTF-8 bytes`,
      }),
    );
    expect(sharedAppearancePayloadBytes({ name: "🌅" })).toBe(15);
  });

  it("strips response extensions recursively and enforces author opt-in", () => {
    const raw = {
      ...publish,
      id: "appearance-1",
      code: "sample-1",
      saveCount: 0,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      author: { displayName: "Blue Studio", email: "private@example.test", userId: "private" },
      payload: { ...payload, imageId: "private", glass: { mainOpacity: 1, local: true } },
    };
    const summary = SharedAppearanceSummarySchema.parse(raw);
    expect(summary.author).toEqual({ displayName: "Blue Studio" });
    expect(summary.payload).toEqual({ ...payload, glass: { mainOpacity: 1 } });
    expect(SharedAppearanceSummarySchema.parse({ ...raw, showAuthor: false }).author).toBeNull();
  });

  it("accepts summaries with or without staff moderation metadata", () => {
    const summary = {
      ...publish,
      id: "appearance-1",
      code: "sample-1",
      saveCount: 0,
      author: null,
      showAuthor: false,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };
    expect(SharedAppearanceSummarySchema.parse(summary)).toStrictEqual(summary);

    const hidden = { ...summary, hiddenByStaff: true, hiddenReason: "copyright" };
    expect(SharedAppearanceSummarySchema.parse(hidden)).toStrictEqual(hidden);
    const withoutReason = { ...hidden, hiddenReason: null };
    expect(SharedAppearanceSummarySchema.parse(withoutReason)).toStrictEqual(withoutReason);
    expect(
      SharedAppearanceSummarySchema.safeParse({ ...hidden, hiddenReason: "invalid" }).success,
    ).toBe(false);
  });
});

const extended = {
  ...payload,
  background: {
    media: "image",
    scope: "all",
    emptyOpacity: 0.05,
    sessionOpacity: 0.65,
    blur: 40,
    effect: "gradient-blur",
    veil: false,
  },
  layout: {
    uiScale: 2,
    controlDensity: "touch",
    sessionList: { density: "detailed", showModel: true, showBranch: false },
    stripes: {
      projects: false,
      groups: true,
      sessions: true,
      sessionFolders: false,
      tone: "accent",
    },
  },
  motion: {
    crewTheme: "matrix",
    workingMascot: "follow-crew",
    showCrew: true,
    crewGrowth: false,
    tabAnimations: true,
  },
  glass: {
    sidebarOpacity: 0.15,
    mainOpacity: 0.85,
    sidebarBlur: 64,
    bodyGlass: false,
    windowGlass: true,
  },
  transcript: { chatWidth: "wide", wordWrap: false },
  terminalWeight: 700,
  terminalLineHeight: 1.35,
  terminalFontSource: "custom",
} as const;

describe("extended appearance contract", () => {
  it("preserves schema 1 visual settings on writes and reads", () => {
    expect(SharedAppearancePayloadSchema.parse(extended)).toEqual(extended);
    expect(
      SharedAppearanceReadPayloadSchema.parse({
        ...extended,
        background: { ...extended.background, path: "/tmp/image.png" },
        layout: { ...extended.layout, stripes: { ...extended.layout.stripes, unknown: true } },
      }),
    ).toEqual(extended);
    expect(PublishAppearanceRequestSchema.parse({ ...publish, visibility: "off" }).visibility).toBe(
      "off",
    );
  });

  it.each([
    { background: { emptyOpacity: 0.049 } },
    { background: { sessionOpacity: 0.651 } },
    { background: { blur: 41 } },
    { layout: { uiScale: 0.49 } },
    { layout: { uiScale: 2.01 } },
    { glass: { sidebarBlur: 0 } },
    { glass: { sidebarBlur: 65 } },
    { terminalWeight: 350 },
    { terminalLineHeight: 1.2 },
  ])("rejects visual settings outside desktop bounds (%j)", (extra) => {
    expect(SharedAppearancePayloadSchema.safeParse({ ...payload, ...extra }).success).toBe(false);
    expect(SharedAppearanceReadPayloadSchema.safeParse({ ...payload, ...extra }).success).toBe(
      false,
    );
  });

  it("detects and picks categories without leaking fields across categories", () => {
    const { gradient, ...colors } = payload;
    expect(appearanceCategoriesOf(colors)).toEqual(["colors"]);
    expect(appearanceCategoriesOf(colors, true)).toEqual(["colors", "background"]);
    expect(appearanceCategoriesOf({ ...colors, codeLigatures: false })).toEqual([
      "colors",
      "typography",
    ]);
    const codeColors = { ...colors, diffPalette: "colorblind", codeTheme: "dracula" } as const;
    expect(appearanceCategoriesOf(codeColors)).toEqual(["colors"]);
    expect(pickAppearanceCategories(codeColors, [])).toEqual(codeColors);
    expect(appearanceCategoriesOf(extended)).toEqual(APPEARANCE_CATEGORIES);
    expect(pickAppearanceCategories(extended, [])).toEqual(colors);
    expect(pickAppearanceCategories(extended, ["chat", "background", "chat"])).toEqual({
      ...colors,
      gradient,
      background: extended.background,
      transcript: extended.transcript,
    });
    expect(pickAppearanceCategories(extended, APPEARANCE_CATEGORIES)).toEqual(extended);
  });

  it("validates image path segments before constructing a public path", () => {
    const version = "abc12345".repeat(8);
    expect(appearanceImagePath("blue-hour_1", version, "thumb")).toBe(
      `/v1/appearances/blue-hour_1/image/${version}/thumb`,
    );
    expect(appearanceImagePath("../private", version, "full")).toBeNull();
    expect(appearanceImagePath("sample", version.toUpperCase(), "full")).toBeNull();
    expect(appearanceImagePath("sample", version + "0", "full")).toBeNull();
    expect(appearanceImagePath("sample", version, "preview" as "thumb")).toBeNull();
  });

  it("preserves server image metadata when redacting author and rejects it on writes", () => {
    const backgroundImage = {
      version: "a".repeat(64),
      width: 1280,
      height: 720,
      bytes: 100,
      contentType: "image/webp",
    };
    const raw = {
      ...publish,
      id: "appearance-1",
      code: "sample-1",
      saveCount: 0,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      showAuthor: false,
      author: { displayName: "Private" },
      backgroundImage: { ...backgroundImage, objectKey: "private" },
    };
    expect(SharedAppearanceSummarySchema.parse(raw)).toMatchObject({
      author: null,
      backgroundImage,
    });
    expect(SharedAppearanceSummarySchema.parse(raw).backgroundImage).toEqual(backgroundImage);
    expect(
      SharedAppearanceSummarySchema.parse({ ...raw, backgroundImage: null }).backgroundImage,
    ).toBeNull();
    expect(
      SharedAppearanceSummarySchema.safeParse({
        ...raw,
        backgroundImage: { ...backgroundImage, width: 4097 },
      }).success,
    ).toBe(false);
    expect(PublishAppearanceRequestSchema.safeParse({ ...publish, backgroundImage }).success).toBe(
      false,
    );
  });
});

describe("appearance workbench preview", () => {
  it("resolves lightweight defaults and uses the same miniature palette", () => {
    const preview = appearanceWorkbenchPreview({ ...payload, scheme: "system" });
    const miniature = appearanceMiniature(payload, "light");
    expect(preview).toMatchObject({
      canvas: miniature.canvas,
      border: miniature.cardBorder,
      muted: miniature.textMuted,
      resolvedScheme: "light",
      selectionFill: miniature.selection,
      replySurfaceMode: "reply",
      stripeFill: null,
      imageOpacity: 0.28,
      imageBlurPx: 0,
      imageVeil: true,
      liveScene: "none",
      liveIntensity: 0,
      liveTintCss: null,
      density: "comfortable",
      interfaceFontFamily: null,
      codeFontFamily: null,
    });
    expect(JSON.stringify(PREVIEW_SAMPLE)).toContain("Ask anything…");
  });

  it("resolves portable layout, ink, transcript, motion and background styling", () => {
    const preview = appearanceWorkbenchPreview(
      {
        ...extended,
        diffPalette: "colorblind",
        interfaceFont: "System",
        codeFont: '"JetBrains Mono", monospace',
        panelBlur: 24,
        live: { scene: "silk", intensity: 0.8 },
        interactionTint: { source: "custom", customColor: "#ff0000", strength: 200 },
        textColor: { source: "custom", customColor: "#aabbcc" },
        working: { color: "custom", customColor: "#ff8888", style: "steady", strength: 100 },
        transcript: {
          transcriptSurface: "column",
          transcriptSurfaceOpacity: 50,
          transcriptSurfaceBlur: 24,
          transcriptBodyInk: 100,
          transcriptFileRefs: "plain",
          messageColor: "neutral",
          userMessageOpacity: 0,
        },
      },
      "dark",
    );
    expect(preview).toMatchObject({
      resolvedScheme: "dark",
      sidebarAlpha: 0.7,
      mainAlpha: 0.85,
      panelBlurPx: 24,
      imageOpacity: 0.65,
      imageBlurPx: 40,
      imageVeil: false,
      scaleFactor: 1.15,
      density: "touch",
      stripeFill: preview.accent,
      fileToneColor: preview.muted,
      bodyInk: "#aabbcc",
      replySurfaceMode: "column",
      liveScene: "silk",
      liveIntensity: 0.8,
      interfaceFontFamily: null,
      codeFontFamily: '"JetBrains Mono", ui-monospace, monospace',
      workingColor: "#ff8888",
    });
    expect(preview.liveTintCss).toMatch(/gradient\(/);
    expect(preview.hoverFill).not.toBe(preview.selectionFill);
    expect(preview.selectionFill).not.toBe(appearanceWorkbenchPreview(payload).selectionFill);
    expect(preview.replySurfaceBlurPx).toBeGreaterThan(0);
    expect(preview.diffAdded).not.toBe(appearanceWorkbenchPreview(payload).diffAdded);
    expect(preview.diffRemoved).toMatch(/^#[\da-f]{6}$/i);
  });

  it("paints a distinct static tint for each live scene and uses semantic file tones", () => {
    const scenes = [
      "threads",
      "silk",
      "dark-veil",
      "soft-aurora",
      "floating-lines",
      "neural-tree",
      "latent-face",
      "code-visage",
      "serene-face",
      "dot-mask",
      "thought-weaver",
      "ascii-mask",
      "dot-grid",
      "code-rain",
      "trace",
      "contour",
      "flux",
      "orbit",
      "hive",
      "helix",
      "starmap",
      "spectrum",
      "ripples",
      "bloom",
      "cubes",
      "meteor",
      "tide",
      "eclipse",
      "skyline",
      "peaks",
      "pines",
      "flock",
      "crosses",
      "halftone",
      "facets",
    ] as const;
    const tints = scenes.map(
      (scene) =>
        appearanceWorkbenchPreview({ ...payload, live: { scene, intensity: 0.4 } }).liveTintCss,
    );
    expect(tints.every((tint) => tint?.includes("gradient("))).toBe(true);
    expect(new Set(tints).size).toBe(scenes.length);
    const colors = (["neutral", "theme", "accent"] as const).map(
      (color) =>
        appearanceWorkbenchPreview({ ...payload, live: { scene: "tide", intensity: 0.4, color } })
          .liveTintCss,
    );
    expect(new Set(colors).size).toBe(3);
    const themed = {
      ...payload,
      transcript: { transcriptFileRefs: "colored", fileToneCode: "success" },
    } as const;
    expect(appearanceWorkbenchPreview(themed, "light").fileToneColor).toBe("#1a7f37");
    expect(appearanceWorkbenchPreview(themed, "dark").fileToneColor).toBe("#56d364");
    expect(
      appearanceWorkbenchPreview({
        ...payload,
        transcript: { transcriptSurface: "off", transcriptSurfaceBlur: 24 },
      }),
    ).toMatchObject({ replySurfaceMode: "off", replySurfaceBlurPx: 0 });
  });
});

describe("appearance miniature", () => {
  it("renders deterministic, distinct light and dark palettes", () => {
    const dark = appearanceMiniature(payload);
    const light = appearanceMiniature(payload, "light");
    expect(dark).toEqual(appearanceMiniature(payload, "dark"));
    expect(light.canvas).not.toBe(dark.canvas);
    expect(light.text).not.toBe(dark.text);
    expect(dark.accent).toBe(payload.accent);
    expect(dark.accentText).toBe("#000000");
    expect(dark.gradientCss).toMatch(
      /^linear-gradient\(135deg, #[\da-f]{6} 0%, #[\da-f]{6} 100%\)$/,
    );
    for (const { gradientCss: _gradientCss, swatches, ...colors } of [light, dark]) {
      for (const color of [...Object.values(colors), ...swatches]) {
        expect(color).toMatch(/^#[\da-f]{6}$/i);
      }
      expect(new Set(swatches).size).toBeGreaterThan(3);
    }
  });

  it("applies pure canvas, text color and gradient enablement", () => {
    const pure = {
      ...payload,
      canvasBackground: "pure",
      gradient: { ...payload.gradient, enabled: false },
    } as const;
    expect(appearanceMiniature(pure, "light")).toMatchObject({
      canvas: "#ffffff",
      gradientCss: null,
    });
    expect(appearanceMiniature(pure, "dark").canvas).toBe("#000000");
    expect(
      appearanceMiniature(
        { ...pure, textColor: { source: "custom", customColor: "#0f3b25" } },
        "light",
      ).text,
    ).toBe("#0f3b25");
  });
});

describe("mock shared appearance routes", () => {
  it("serves an actual gallery PNG in both rendition sizes", async () => {
    const { guest } = setup();
    const { items } = await guest.listPublicAppearances({ query: {} });
    const sample = items.find((item) => item.backgroundImage)!;
    const metadata = sample.backgroundImage!;
    expect(sample.payload).toMatchObject({
      background: { media: "image" },
      layout: expect.any(Object),
      motion: expect.any(Object),
      transcript: expect.any(Object),
    });
    const full = await guest.downloadAppearanceImage({
      code: sample.code,
      version: metadata.version,
      size: "full",
    });
    const thumb = await guest.downloadAppearanceImage({
      code: sample.code,
      version: metadata.version,
      size: "thumb",
    });
    expect(full.type).toBe("image/png");
    expect(thumb.type).toBe("image/png");
    expect(full.size).toBe(metadata.bytes);
    const data = new DataView(await full.arrayBuffer());
    expect(data.getUint32(0)).toBe(0x89504e47);
    expect(data.getUint32(16)).toBe(metadata.width);
    expect(data.getUint32(20)).toBe(metadata.height);
    expect(thumb.size).toBeLessThan(full.size);
  });

  it("uploads both renditions privately, downloads publicly and deletes the pair", async () => {
    const { guest, signedIn, server } = setup();
    const { appearance: seed } = await guest.getSharedAppearance({
      params: { code: "midnight-tide" },
    });
    const { version } = seed.backgroundImage!;
    const full = new Uint8Array(
      await (
        await guest.downloadAppearanceImage({
          code: seed.code,
          version,
          size: "full",
        })
      ).arrayBuffer(),
    );
    const thumb = new Uint8Array(
      await (
        await guest.downloadAppearanceImage({
          code: seed.code,
          version,
          size: "thumb",
        })
      ).arrayBuffer(),
    );
    const { appearance: draft } = await signedIn.publishAppearance({
      body: { ...publish, visibility: "off" },
    });
    const upload = {
      id: draft.id,
      size: "full",
      bytes: full,
      contentType: "image/png",
      rightsConfirmed: true,
    } as const;
    await expect(guest.uploadAppearanceImage(upload)).rejects.toMatchObject({ status: 401 });
    await expect(signedIn.uploadAppearanceImage({ ...upload, id: seed.id })).rejects.toMatchObject({
      status: 404,
    });
    await expect(
      signedIn.uploadAppearanceImage({ ...upload, contentType: "image/webp" }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      signedIn.uploadAppearanceImage({ ...upload, bytes: new Uint8Array([1, 2, 3]) }),
    ).rejects.toMatchObject({ status: 400 });
    expect((await signedIn.uploadAppearanceImage(upload)).backgroundImage).toBeFalsy();
    const saved = await signedIn.uploadAppearanceImage({
      ...upload,
      size: "thumb",
      bytes: thumb,
      rightsConfirmed: false,
    });
    const image = saved.backgroundImage!;
    expect(image).toMatchObject({
      version: seed.backgroundImage!.version,
      width: seed.backgroundImage!.width,
      height: seed.backgroundImage!.height,
      bytes: full.length,
      contentType: "image/png",
    });
    const download = { code: draft.code, version: image.version, size: "full" } as const;
    await expect(guest.downloadAppearanceImage(download)).rejects.toMatchObject({ status: 404 });
    await signedIn.updateMyAppearance({ params: { id: draft.id }, body: { visibility: "link" } });
    const blob = await guest.downloadAppearanceImage(download);
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(full);
    await expect(
      guest.downloadAppearanceImage({ ...download, version: "0".repeat(64) }),
    ).rejects.toMatchObject({ status: 404 });

    const current = server.state.appearances.get(draft.id)!;
    server.state.appearances.set(draft.id, { ...current, hiddenByStaff: true });
    await expect(guest.downloadAppearanceImage(download)).rejects.toMatchObject({ status: 404 });
    server.state.appearances.set(draft.id, current);
    const replacement = await signedIn.uploadAppearanceImage({
      ...upload,
      size: "thumb",
      bytes: full,
    });
    expect(replacement.backgroundImage?.version).not.toBe(image.version);
    await expect(guest.downloadAppearanceImage(download)).rejects.toMatchObject({ status: 404 });
    expect((await signedIn.deleteAppearanceImage({ id: draft.id })).backgroundImage).toBeNull();
    expect((await signedIn.deleteAppearanceImage({ id: draft.id })).backgroundImage).toBeNull();
    await expect(
      guest.downloadAppearanceImage({
        ...download,
        version: replacement.backgroundImage!.version,
      }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("sends binary bodies and consent headers, and rejects malformed mutation responses", async () => {
    const requests: Request[] = [];
    const client = createAccountClient({
      baseUrl: "https://api.example.test",
      getAccessToken: () => "mock-token",
      fetch: async (input, init) => {
        requests.push(new Request(input, init));
        return Response.json({ appearance: {} });
      },
    });
    const bytes = new Uint8Array([0, 128, 255]);
    for (const rightsConfirmed of [true, false]) {
      await expect(
        client.uploadAppearanceImage({
          id: "with/slash",
          size: "full",
          bytes,
          contentType: "image/jpeg",
          rightsConfirmed,
        }),
      ).rejects.toMatchObject({ code: "internal" });
      const request = requests.at(-1)!;
      expect(request.url).toBe(
        "https://api.example.test/v1/me/appearances/with%2Fslash/image/full",
      );
      expect(request.method).toBe("PUT");
      expect(request.headers.get("Content-Type")).toBe("image/jpeg");
      expect(request.headers.get("Authorization")).toBe("Bearer mock-token");
      expect(request.headers.get("X-Bycoda-Image-Rights-Confirmed")).toBe(
        rightsConfirmed ? "true" : null,
      );
      expect(new Uint8Array(await request.arrayBuffer())).toEqual(bytes);
    }
    await expect(client.deleteAppearanceImage({ id: "with/slash" })).rejects.toMatchObject({
      code: "internal",
    });
    expect(requests.at(-1)?.method).toBe("DELETE");
  });

  it.each([
    [
      "image/jpeg",
      "/9j//gAPTGF2YzYzLjEuMTAyAP/bAEMACAQEBAQEBQUFBQUFBgYGBgYGBgYGBgYGBgcHBwgICAcHBwYGBwcICAgICQkJCAgICAkJCgoKDAwLCw4ODhERFP/EAFYAAQEAAAAAAAAAAAAAAAAAAAEHAQEBAQAAAAAAAAAAAAAAAAAABAUQAQADAAMBAAAAAAAAAAAAAAEAAjEiEXFREQEBAQAAAAAAAAAAAAAAAAAAARH/wAARCAACAAIDARIAAhIAAxIA/9oADAMBAAIRAxEAPwCPFK9HEz4RMPJqCHaP/9k=",
    ],
    [
      "image/webp",
      "UklGRjIAAABXRUJQVlA4ICYAAABwAQCdASoCAAIAAgA0JYgCdAFAAAD++Wcf4oc2dwMZpOIKOgAAAA==",
    ],
    [
      "image/webp",
      "UklGRjoAAABXRUJQVlA4TC0AAAAvAUAAAB+gIG0DFnfPwRSkbcCi/SlI24DF3XO1+Y//R5ulGpANUKYKs4j+xw4A",
    ],
  ] as const)(
    "derives image dimensions for %s and serves the uploaded bytes",
    async (contentType, encoded) => {
      const { signedIn, guest } = setup();
      const { appearance: draft } = await signedIn.publishAppearance({ body: publish });
      const bytes = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
      const rendition = { id: draft.id, bytes, contentType };
      await Promise.all([
        signedIn.uploadAppearanceImage({ ...rendition, size: "full" }),
        signedIn.uploadAppearanceImage({ ...rendition, size: "thumb" }),
      ]);
      const { appearance } = await guest.getSharedAppearance({ params: { code: draft.code } });
      expect(appearance.backgroundImage).toMatchObject({ width: 2, height: 2, contentType });
      const file = await guest.downloadAppearanceImage({
        code: draft.code,
        version: appearance.backgroundImage!.version,
        size: "thumb",
      });
      expect(file.type).toBe(contentType);
      expect(new Uint8Array(await file.arrayBuffer())).toEqual(bytes);
    },
  );

  it("applies a 45 second deadline to image uploads and download body reads", async () => {
    vi.useFakeTimers();
    try {
      const hanging = new Response();
      hanging.blob = () => new Promise(() => undefined);
      const client = createAccountClient({
        baseUrl: "https://api.example.test",
        getAccessToken: () => "mock-token",
        fetch: (_input, init) =>
          init?.method === "GET" ? Promise.resolve(hanging) : new Promise(() => undefined),
      });
      const calls = [
        client.uploadAppearanceImage({
          id: "sample",
          size: "full",
          bytes: new Uint8Array(),
          contentType: "image/png",
        }),
        client.downloadAppearanceImage({ code: "sample", version: "a".repeat(64), size: "thumb" }),
      ].map((call) => call.catch((error: unknown) => error));
      await vi.advanceTimersByTimeAsync(45_000);
      for (const call of calls) {
        const error = await call;
        expect(error).toBeInstanceOf(AccountRequestTimeoutError);
        expect(error).toMatchObject({ timeoutMs: 45_000 });
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("serves seeded public appearances, query filters, sort and pagination to guests", async () => {
    const { guest } = setup();
    const { items } = await guest.listPublicAppearances({ query: {} });
    expect(items.length).toBeGreaterThanOrEqual(4);
    expect(items.every((item) => item.visibility === "public")).toBe(true);
    const popular = await guest.listPublicAppearances({ query: { sort: "popular", limit: 2 } });
    expect(popular.items.map((item) => item.saveCount)).toEqual(
      items.slice(0, 2).map((item) => item.saveCount),
    );
    expect(popular.nextCursor).toEqual(expect.any(String));
    const next = await guest.listPublicAppearances({
      query: { cursor: popular.nextCursor!, limit: "2" },
    });
    expect(next.items.map((item) => item.id)).toEqual(items.slice(2, 4).map((item) => item.id));
    const recent = (await guest.listPublicAppearances({ query: { sort: "recent" } })).items;
    expect(recent.map((item) => item.createdAt)).toEqual(
      items
        .map((item) => item.createdAt)
        .sort()
        .reverse(),
    );
    const sample = items.find((item) => item.payload.scheme === "light")!;
    expect(
      await guest.listPublicAppearances({
        query: { q: sample.name.toUpperCase(), scheme: "light" },
      }),
    ).toEqual({ items: [sample], nextCursor: null });
    expect(
      await guest.listPublicAppearances({
        query: { q: sample.name, scheme: "dark" },
      }),
    ).toEqual({ items: [], nextCursor: null });
    await expect(guest.listPublicAppearances({ query: { limit: "0" } })).rejects.toMatchObject({
      code: "validation_failed",
    });
    expect(await guest.getSharedAppearance({ params: { code: sample.code } })).toEqual({
      appearance: sample,
    });
  });

  it.each(["dark", "light"] as const)(
    "includes system appearances in the %s filter",
    async (scheme) => {
      const { guest } = setup();
      const { items: all } = await guest.listPublicAppearances({ query: { scheme: "all" } });
      expect(all.map((item) => item.payload.scheme)).toEqual(
        expect.arrayContaining(["dark", "light", "system"]),
      );
      const { items } = await guest.listPublicAppearances({ query: { scheme } });
      expect(items).toEqual(
        all.filter((item) => item.payload.scheme === scheme || item.payload.scheme === "system"),
      );
    },
  );

  it.each(["spam", undefined] as const)(
    "keeps staff-hidden appearances in published only (reason: %s)",
    async (hiddenReason) => {
      const { server, signedIn, guest } = setup();
      const { appearance } = await signedIn.publishAppearance({ body: publish });
      const params = { code: appearance.code };
      const { appearance: saved } = await signedIn.saveAppearance({ params });
      expect((await signedIn.listMyAppearances()).saved).toEqual([saved]);

      const hidden = { ...saved, hiddenByStaff: true, hiddenReason };
      server.state.appearances.set(hidden.id, hidden);

      expect(await signedIn.listMyAppearances()).toEqual({
        published: [{ ...hidden, hiddenReason: hiddenReason ?? null }],
        saved: [],
      });
      await expect(guest.getSharedAppearance({ params })).rejects.toMatchObject({
        status: 404,
        code: "not_found",
      });
      expect(await guest.listPublicAppearances({ query: { q: hidden.name } })).toEqual({
        items: [],
        nextCursor: null,
      });
    },
  );

  it("publishes, edits, rotates codes, lists owned items and deletes", async () => {
    const { signedIn, guest } = setup();
    const { appearance } = await signedIn.publishAppearance({ body: publish });
    expect(appearance.author).toEqual({ displayName: "Mock User" });
    expect(appearance.saveCount).toBe(0);
    const params = { id: appearance.id };
    const { appearance: link } = await signedIn.updateMyAppearance({
      params,
      body: { name: "Private Blue Hour", visibility: "link", showAuthor: false },
    });
    expect(link).toMatchObject({ name: "Private Blue Hour", author: null, visibility: "link" });
    expect(link.code).not.toBe(appearance.code);
    await expect(
      guest.getSharedAppearance({ params: { code: appearance.code } }),
    ).rejects.toMatchObject({ code: "not_found" });
    expect(await guest.getSharedAppearance({ params: { code: link.code } })).toEqual({
      appearance: link,
    });
    expect(await guest.listPublicAppearances({ query: { q: link.name } })).toEqual({
      items: [],
      nextCursor: null,
    });
    const { appearance: rotated } = await signedIn.updateMyAppearance({
      params,
      body: { rotateCode: true },
    });
    expect(rotated.code).not.toBe(link.code);
    const { appearance: off } = await signedIn.updateMyAppearance({
      params,
      body: { visibility: "off" },
    });
    await expect(guest.getSharedAppearance({ params: { code: off.code } })).rejects.toMatchObject({
      code: "not_found",
    });
    expect(await signedIn.listMyAppearances()).toEqual({ published: [off], saved: [] });
    await expect(signedIn.deleteMyAppearance({ params })).resolves.toBeUndefined();
    expect(await signedIn.listMyAppearances()).toEqual({ published: [], saved: [] });
  });

  it("saves and unsaves idempotently and accepts signed-in reports", async () => {
    const { server, signedIn, guest } = setup();
    const {
      items: [sample],
    } = await guest.listPublicAppearances({ query: {} });
    const params = { code: sample!.code };
    const saved = await signedIn.saveAppearance({ params });
    expect(saved.appearance.saveCount).toBe(sample!.saveCount + 1);
    expect(await signedIn.saveAppearance({ params })).toEqual(saved);
    expect((await signedIn.listMyAppearances()).saved).toEqual([saved.appearance]);
    await expect(signedIn.unsaveAppearance({ params })).resolves.toBeUndefined();
    await expect(signedIn.unsaveAppearance({ params })).resolves.toBeUndefined();
    expect(await guest.getSharedAppearance({ params })).toEqual({ appearance: sample });
    expect((await signedIn.listMyAppearances()).saved).toEqual([]);
    await expect(
      guest.reportAppearance({ params, body: { reason: "spam" } }),
    ).rejects.toMatchObject({ code: "unauthorized" });
    expect(
      await signedIn.reportAppearance({
        params,
        body: { reason: "other", details: "Test report" },
      }),
    ).toEqual({ reported: true });
    expect(server.state.appearanceReports).toEqual([
      { appearanceId: sample!.id, reason: "other", details: "Test report" },
    ]);
    await expect(signedIn.deleteMyAppearance({ params: { id: sample!.id } })).rejects.toMatchObject(
      { code: "not_found" },
    );
  });
});
