import { z } from "zod";
import { EntityId, IsoDateTime } from "./common.ts";

export const APPEARANCE_SCHEMA_VERSION = 1;
export const MAX_SHARED_APPEARANCE_BYTES = 16 * 1024;

/** UTF-8 size of the JSON payload on the wire. */
export function sharedAppearancePayloadBytes(payload: unknown): number {
  try {
    const json = JSON.stringify(payload);
    return json === undefined ? Infinity : new TextEncoder().encode(json).byteLength;
  } catch {
    return Infinity;
  }
}

export const AppearanceVisibilitySchema = z.enum(["off", "link", "public"]);
export const AppearanceSortSchema = z.enum(["popular", "recent"]);
export const AppearanceSchemeSchema = z.enum(["system", "light", "dark"]);
export const StaffHideReasonSchema = z.enum(["spam", "inappropriate", "copyright", "other"]);

export type AppearanceVisibility = z.infer<typeof AppearanceVisibilitySchema>;
export type AppearanceSort = z.infer<typeof AppearanceSortSchema>;
export type AppearanceScheme = z.infer<typeof AppearanceSchemeSchema>;
export type StaffHideReason = z.infer<typeof StaffHideReasonSchema>;

// Version 1 uses the desktop's theme ranges and normalized choices. Keep this wire contract
// portable so portal and desktop consumers need only the account contracts package.
const Hue = z.number().min(0).max(360);
const Percent = z.number().min(0).max(100);
const HexColor = z.string().regex(/^#[0-9a-f]{6}$/i);
const CustomColor = HexColor.nullable().optional();
const FontFamily = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-zA-Z0-9 _,'"-]+$/);
const FileTone = z.enum([
  "info",
  "success",
  "teal",
  "warning",
  "danger",
  "feature",
  "orchestration",
  "accent",
  "neutral",
]);

function appearanceObject<Shape extends z.ZodRawShape>(shape: Shape, strict: boolean) {
  return strict ? z.strictObject(shape) : z.object(shape);
}

function appearancePayload(strict: boolean) {
  const stop = appearanceObject({ color: HexColor, position: Percent }, strict);
  const shape = {
    schema: z.literal(APPEARANCE_SCHEMA_VERSION),
    scheme: AppearanceSchemeSchema,
    hue: Hue,
    saturation: Percent,
    darkLightness: z.number().min(0).max(30),
    accent: HexColor.nullable(),
    canvasBackground: z.enum(["pure", "tinted"]).optional(),
    surfaceContrast: z.number().min(50).max(200).optional(),
    contrast: z.number().min(75).max(150).optional(),
    accentReadability: z.enum(["auto", "strong"]).optional(),
    interactionTint: appearanceObject(
      {
        source: z.enum(["neutral", "theme", "accent", "custom"]),
        customColor: CustomColor,
        strength: z.number().min(50).max(200).optional(),
      },
      strict,
    ).optional(),
    textColor: appearanceObject(
      {
        source: z.enum(["theme", "neutral", "custom"]),
        customColor: CustomColor,
      },
      strict,
    ).optional(),
    interfaceFont: FontFamily.optional(),
    interfaceTextSize: z.number().int().min(13).max(16).optional(),
    codeFont: FontFamily.optional(),
    codeSize: z.number().int().min(11).max(18).optional(),
    codeTheme: z.enum(["github", "dracula"]).optional(),
    codeLigatures: z.boolean().optional(),
    terminalFont: FontFamily.optional(),
    terminalSize: z.number().int().min(8).max(40).optional(),
    diffPalette: z.enum(["default", "colorblind", "high-contrast"]).optional(),
    scrollbar: appearanceObject(
      {
        color: z.enum(["auto", "neutral", "theme", "custom"]),
        customColor: HexColor.nullable(),
        size: z.enum(["extra-thin", "thin", "medium", "large", "xlarge"]),
        visibility: z.enum(["hover", "always"]),
        strength: z.number().min(50).max(200),
      },
      strict,
    ).optional(),
    working: appearanceObject(
      {
        color: z.enum(["auto", "theme", "custom"]),
        customColor: HexColor.nullable(),
        style: z.enum(["pulse", "sweep", "glow", "ripple", "beacon", "steady", "off"]),
        strength: z.number().min(50).max(250),
      },
      strict,
    ).optional(),
    gradient: appearanceObject(
      {
        enabled: z.boolean().optional(),
        style: z.enum(["linear", "radial", "mesh", "solid"]),
        angle: Hue,
        stops: z.array(stop).min(1).max(8),
        strength: Percent,
      },
      strict,
    ).optional(),
    live: appearanceObject(
      {
        scene: z.enum([
          "none",
          "threads",
          "silk",
          "dark-veil",
          "soft-aurora",
          "floating-lines",
          "neural-tree",
          "latent-face",
          "code-visage",
          "serene-face",
          "thought-weaver",
          "ascii-mask",
          "dot-grid",
          "code-rain",
        ]),
        intensity: z.number().min(0.05).max(0.8),
      },
      strict,
    ).optional(),
    panelBlur: z.number().min(0).max(24).nullable().optional(),
    glass: appearanceObject(
      {
        sidebarOpacity: z.number().min(0.15).max(1).optional(),
        mainOpacity: z.number().min(0.15).max(1).optional(),
      },
      strict,
    ).optional(),
    transcript: appearanceObject(
      {
        transcriptSurface: z.enum(["reply", "column", "off"]).optional(),
        transcriptSurfaceOpacity: Percent.optional(),
        transcriptSurfaceBlur: z.number().min(0).max(24).optional(),
        transcriptBodyInk: z.number().min(80).max(100).optional(),
        transcriptChromeInk: z.number().min(50).max(100).optional(),
        transcriptCards: z.enum(["inset", "outline", "solid"]).optional(),
        transcriptActions: z.enum(["always", "hover"]).optional(),
        transcriptFileRefs: z.enum(["colored", "plain"]).optional(),
        userMessageOpacity: Percent.optional(),
        messageColor: z.enum(["theme", "neutral"]).optional(),
        fileToneCode: FileTone.optional(),
        fileToneMarkup: FileTone.optional(),
        fileToneDocs: FileTone.optional(),
        fileToneData: FileTone.optional(),
        fileToneMedia: FileTone.optional(),
        fileToneArchive: FileTone.optional(),
        fileToneFolder: FileTone.optional(),
        fileToneOther: FileTone.optional(),
      },
      strict,
    ).optional(),
  };
  return appearanceObject(shape, strict).refine(
    (payload) => sharedAppearancePayloadBytes(payload) <= MAX_SHARED_APPEARANCE_BYTES,
    `Appearance payload must be at most ${MAX_SHARED_APPEARANCE_BYTES} UTF-8 bytes`,
  );
}

/** Request allowlist. Local files, settings and extra nested fields are rejected. */
export const SharedAppearancePayloadSchema = appearancePayload(true);
/** Response allowlist. Unknown fields are dropped at every level. */
export const SharedAppearanceReadPayloadSchema = appearancePayload(false);
export type SharedAppearancePayload = z.infer<typeof SharedAppearancePayloadSchema>;

export const SharedAppearanceAuthorSchema = z.object({ displayName: z.string().max(120) });
export type SharedAppearanceAuthor = z.infer<typeof SharedAppearanceAuthorSchema>;

const AppearanceName = z.string().trim().min(1).max(40);
const AppearanceDescription = z.string().max(200);
const AppearanceTags = z.array(z.string().trim().min(1).max(24)).max(5);
const AppearanceCode = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/);

export const SharedAppearanceSummarySchema = z
  .object({
    id: EntityId,
    code: AppearanceCode,
    name: AppearanceName,
    description: AppearanceDescription,
    visibility: AppearanceVisibilitySchema,
    tags: AppearanceTags,
    saveCount: z.number().int().nonnegative(),
    author: SharedAppearanceAuthorSchema.nullish(),
    showAuthor: z.boolean(),
    createdAt: IsoDateTime,
    updatedAt: IsoDateTime,
    payload: SharedAppearanceReadPayloadSchema,
    hiddenByStaff: z.boolean().optional(),
    hiddenReason: StaffHideReasonSchema.nullable().optional(),
  })
  .transform((summary) => (summary.showAuthor ? summary : { ...summary, author: null }));
export type SharedAppearanceSummary = z.infer<typeof SharedAppearanceSummarySchema>;

export const ListPublicAppearancesQuerySchema = z.strictObject({
  q: z.string().trim().max(100).optional(),
  scheme: z.enum(["light", "dark", "all"]).optional(),
  sort: AppearanceSortSchema.optional(),
  cursor: z.string().min(1).max(256).optional(),
  limit: z
    .union([z.number(), z.string().regex(/^\d+$/).transform(Number)])
    .pipe(z.number().int().min(1).max(100))
    .optional(),
});
export type ListPublicAppearancesQuery = z.input<typeof ListPublicAppearancesQuerySchema>;

export const PublishAppearanceRequestSchema = z.strictObject({
  name: AppearanceName,
  description: AppearanceDescription,
  tags: AppearanceTags,
  visibility: AppearanceVisibilitySchema.exclude(["off"]),
  showAuthor: z.boolean(),
  payload: SharedAppearancePayloadSchema,
});
export type PublishAppearanceRequest = z.infer<typeof PublishAppearanceRequestSchema>;

export const UpdateMyAppearanceRequestSchema = PublishAppearanceRequestSchema.extend({
  visibility: AppearanceVisibilitySchema,
  rotateCode: z.boolean(),
}).partial();
export type UpdateMyAppearanceRequest = z.infer<typeof UpdateMyAppearanceRequestSchema>;

export const ReportAppearanceRequestSchema = z.strictObject({
  reason: z.enum(["spam", "inappropriate", "copyright", "other"]),
  details: z.string().max(500).optional(),
});
export type ReportAppearanceRequest = z.infer<typeof ReportAppearanceRequestSchema>;

export const ListPublicAppearancesResponseSchema = z.object({
  items: z.array(SharedAppearanceSummarySchema),
  nextCursor: z.string().nullable(),
});
export type ListPublicAppearancesResponse = z.infer<typeof ListPublicAppearancesResponseSchema>;

export const SharedAppearanceResponseSchema = z.object({
  appearance: SharedAppearanceSummarySchema,
});
export type SharedAppearanceResponse = z.infer<typeof SharedAppearanceResponseSchema>;

export const ListMyAppearancesResponseSchema = z.object({
  published: z.array(SharedAppearanceSummarySchema),
  saved: z.array(SharedAppearanceSummarySchema),
});
export type ListMyAppearancesResponse = z.infer<typeof ListMyAppearancesResponseSchema>;

export const ReportAppearanceResponseSchema = z.object({ reported: z.literal(true) });
export type ReportAppearanceResponse = z.infer<typeof ReportAppearanceResponseSchema>;
