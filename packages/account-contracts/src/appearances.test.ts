import { describe, expect, it } from "vitest";
import {
  APPEARANCE_SCHEMA_VERSION,
  MAX_SHARED_APPEARANCE_BYTES,
  PublishAppearanceRequestSchema,
  SharedAppearancePayloadSchema,
  SharedAppearanceSummarySchema,
  appearanceMiniature,
  createAccountClient,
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
      { glass: { windowGlass: true } },
      { live: { scene: "threads", intensity: 0.25, html: "<div>" } },
      { live: { scene: "file:///var/theme.html", intensity: 0.25 } },
      {
        gradient: {
          ...payload.gradient,
          stops: [{ color: "url(file:///var/image.png)", position: 0 }],
        },
      },
      { textColor: { source: "custom", path: "/tmp/color" } },
      { transcript: { chatWidth: "wide" } },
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
      payload: { ...payload, imageId: "private", glass: { mainOpacity: 1, windowGlass: true } },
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
