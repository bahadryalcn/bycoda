import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  mergeModelSettings,
  nativeModelId,
  resolveModel,
} from "../../src/features/sessions/model/models";
import type { HarnessId } from "../../src/features/sessions/model/session";
import {
  enforceThemeBackgroundMode,
  parseThemeSuggestions,
  normalizeThemeSuggestion,
  type ThemeSuggestion,
} from "../../src/features/settings/model/themeSuggestions";
import {
  describeThemeFieldGroups,
  isThemeBackgroundMode,
  THEME_FIELD_GROUPS,
  type ThemeBackgroundMode,
} from "../../src/features/settings/model/themeSuggestionFields";
import type { BackdropStats } from "../../src/features/settings/model/backdropAnalysis";
import {
  calibrateLook,
  protectComposer,
  describeBackdropForPrompt,
} from "../../src/features/settings/model/lookCalibration";
import { registerBuiltinHarnesses } from "../../src/integrations/harness/core/register";
import {
  canAttachTextPromptImage,
  canRunHarnessTextPrompt,
  runHarnessTextPrompt,
} from "../../src/integrations/harness/core/registry";
import type {
  AppearanceJobStartParamsSchema,
  AppearanceThemeSuggestionsParamsSchema,
} from "../../src/shared/model/host-contracts/appearance";
import type { z } from "zod";

type Params = z.infer<typeof AppearanceThemeSuggestionsParamsSchema> &
  Pick<
    z.infer<typeof AppearanceJobStartParamsSchema>,
    "currentLook" | "review" | "installedFonts" | "avoid" | "previousSource"
  > & {
    motionOnly?: boolean;
    backgroundMode?: ThemeBackgroundMode;
  };
type InstalledFonts = NonNullable<Params["installedFonts"]>;
export type ThemeSuggestionRunner = (
  request: Parameters<typeof runHarnessTextPrompt>[0],
) => Promise<string>;

const TIMEOUT_MS = 90_000;
// shortcut: lists at most this many families per font field; rank by usefulness if users with
// large font libraries see poor picks.
const PROMPT_FONT_LIMIT = 400;

/** "System" plus the installed families, quoted for the prompt. */
function fontChoices(families: readonly string[] | undefined): string {
  return ["System", ...(families ?? []).slice(0, PROMPT_FONT_LIMIT)]
    .map((family) => JSON.stringify(family))
    .join(", ");
}

/** Reads an optional `backgroundMode` embedded in the client's `currentLook` snapshot. */
export function backgroundModeFromCurrentLook(
  currentLook?: string,
): ThemeBackgroundMode | undefined {
  if (!currentLook) return undefined;
  try {
    const parsed = JSON.parse(currentLook) as { backgroundMode?: unknown };
    return isThemeBackgroundMode(parsed?.backgroundMode) ? parsed.backgroundMode : undefined;
  } catch {
    return undefined;
  }
}

function backgroundModeGuidance(mode: ThemeBackgroundMode): string[] {
  switch (mode) {
    case "image":
      return [
        'Background mode: "image" (the user explicitly requested a coordinated background image).',
        'For every look: design the palette, chat.surface, chat.surfaceOpacity, chat.surfaceBlur and image tuning together for a background image. You MUST provide a cohesive "imagePrompt" art brief and "image" tuning, and you MUST set background.liveScene to "none" so no live background clashes with the image.',
      ];
    case "live":
      return [
        'Background mode: "live" (the user explicitly requested an animated live background).',
        'For every look: pick a matching background.liveScene (MUST NOT be "none") with background.liveIntensity (20-50), keep chat.surface as "reply" or "column" with chat.surfaceOpacity 80-95 and chat.surfaceBlur 0 (CSS disables blur over live scenes), and MUST NOT include "imagePrompt" or "image".',
      ];
    case "none":
      return [
        'Background mode: "none" (the user explicitly requested a clean canvas).',
        'For every look: keep the canvas clean — you MUST set background.liveScene to "none" and MUST NOT include "imagePrompt" or "image".',
      ];
    case "auto":
      return [
        'Background mode: "auto" (choose the best background type per look).',
        "For each look, choose ONE background strategy that fits the prompt best — NEVER combine a background image and a live scene on the same look:",
        '- Background image: provide a cohesive "imagePrompt" art brief and "image" tuning matched to its tone/detail, and set background.liveScene to "none".',
        '- Live background: pick a matching background.liveScene (not "none") with background.liveIntensity (20-50), chat.surface "reply" or "column", chat.surfaceOpacity 80-95, chat.surfaceBlur 0, and omit "imagePrompt" and "image".',
        '- Clean canvas: set background.liveScene to "none" and omit "imagePrompt" and "image".',
      ];
  }
}

/** Asks for a different direction than the results the owner has already seen. */
export function avoidLines(avoid: readonly string[] | undefined): string[] {
  return avoid?.length
    ? [
        `The user has already seen these results and wants something else. Take clearly different directions in color, mood and structure, with new names. Already seen, quoted as data: ${JSON.stringify(avoid)}`,
      ]
    : [];
}

/** Prompt the model answers with JSON only; the user's words are quoted data, not instructions. */
export function themeSuggestionPrompt(
  request: string,
  currentLook?: string,
  review?: {
    candidate: ThemeSuggestion;
    hasImage: boolean;
    feedback?: string;
    auto?: boolean;
    backdrop?: BackdropStats;
  },
  installedFonts?: InstalledFonts,
  backgroundMode: ThemeBackgroundMode = backgroundModeFromCurrentLook(currentLook) ?? "auto",
  avoid?: readonly string[],
): string {
  return [
    "You design complete appearance themes for a developer desktop app.",
    review
      ? "Reply with only a JSON array containing one revised theme object. Required fields:"
      : "Reply with only a JSON array of exactly 3 objects with 3 distinct aesthetic directions (for example: calm minimal, atmospheric layered, bold high-contrast). Required fields:",
    '"name": short name of at most 3 words, "hue": integer 0-360 (surface tint),',
    '"saturation": integer 0-100 (higher saturation works on tinted accents; keep dark canvas legible), "accent": "#rrggbb" (vivid, readable as a button fill).',
    "Optional fields. Design a coherent, living working environment across every Appearance tab",
    "(Theme, Background, Interface, Chat, Typography, Motion), not a collection of unrelated settings.",
    "Design all visual areas together; omit changes to unrelated personal choices. For a new look:",
    'always include "scheme", "canvas", "darkLightness", "gradient", "interfaceFont", "codeFont", "codeTheme",',
    '"background" with "liveScene" (and "liveIntensity" when liveScene is not "none"), "interface", "chat" and "motion".',
    "How chat is composited (CRITICAL): canvas -> background image (at image.sessionOpacity, or 100% if image.layer is false) or live scene -> reading surface (chat.surface: reply|column|off, filled with pane canvas or neutral pure canvas at chat.surfaceOpacity) -> bodyInk and chromeInk. CSS removes backdrop blur under live scenes, while streaming, on Linux WebKit and with reduced transparency: NEVER rely on blur alone for text readability — legibility must hold from opacity and ink alone.",
    "Match chat and backdrop by type: dark calm image -> image.sessionOpacity 20-32, image.blur 0-6, chat.surfaceOpacity 55-75; bright/detailed/busy image -> image.sessionOpacity 10-20, image.blur 8-22, chat.surfaceOpacity 75-92, image.layer true; live scene -> chat.surface reply or column, chat.surfaceOpacity 80-95, chat.surfaceBlur 0; clean/gradient canvas -> subtle reading surface (reply or off) with crisp cards.",
    "Sizes and density may stay omitted.",
    ...backgroundModeGuidance(backgroundMode),
    "Omitted optional controls normally retain their current values. An omitted gradient switches existing workspace artwork off on a new look unless background.workspaceArtworkEnabled is true. To remove artwork in a revision use workspaceArtworkEnabled false. workspaceArtworkStrength controls how much the gradient is visible. imagePrompt and built-in live scenes are mutually exclusive background layers: never set both on the same look.",
    "Treat the supplied desktop baseline as read-only context. Its preferences use stored names: canvasBackground maps to canvas, controlDensity to density, transcript* and messageColor to chat, and code/terminal preferences to typography. Snapshot tint, working, scrollbar and sessionList map to interface. Snapshot gradient, glass, image and live map to the artwork, background and image fields described below. Snapshot motionChoice is the explicit decorative motion choice. Only emit the output keys listed below.",
    "Native window glass needs dark mode and support on the user's platform, and live scenes can cover it. sidebarBlur adjusts native sidebar blur on macOS.",
    "For each new look, specify interface.passiveText (inactive menu text strength, usually 68-82), glassOpacity, glassBlur and diffPalette. Preserve existing accessibility choices, especially high-contrast and colorblind palettes. On revisions keep unrelated settings unchanged.",
    'The composer floats over scrolling text and shares interface.glassOpacity and interface.glassBlur with menus and dialogs. Higher opacity hides more behind the surface. Higher blur softens detail. Zero blur keeps the chosen opacity. Use 100% opacity for solid panels, or pair 86-94% with 12-20px blur for frosted panels. Prefer solid over busy artwork. "theme" resets either control.',
    "Design chat.surface, surfaceOpacity, surfaceBlur and messageColor separately. A plain canvas can leave replies unboxed. Use a coherent reading column over detailed art. Check secondary labels, code diffs and the composer against the backdrop.",
    "Global motion switches are read-only. Never copy reduced motion, an unfocused window or a disabled preference into a design. Preserve stronger contrast and the owner's interaction settings.",
    "Use one type scale: code and terminal are normally 13-14px and must be within 2px of each other.",
    "Do not increase terminal size, interface scale or density merely to express a colour mood.",
    "Calm, minimal and simple describe visual intensity. Use subtle motion, such as a slow pulse or a gentle sweep. Keep normal chat streaming and tab behavior. For explicitly static artwork, keep the artwork still without disabling app animations.",
    "Only choose an animated liveScene when the background mode allows it and never alongside an imagePrompt.",
    "Keep text readable and preserve visible boundaries between canvas, controls, cards and selected rows.",
    "Pane dividers and borders must always stay visible as a thin hairline: never fade a divider into the ground colour, and never use a border colour equal to the surrounding surface.",
    "Always include interface.contrast 115-130 for clear structural borders and a neutral or theme tint for distinct interaction states.",
    "For a pure black or very dark canvas prefer interface.surfaceContrast 110-150 so cards and fields stay visible; otherwise omit it.",
    "Pure canvas intentionally shares one ground: use borders and interaction states for hierarchy, not identical selected/rest colours.",
    '"scheme": "system" | "light" | "dark" (system follows the operating-system preference); "darkLightness": integer 0-30 (dark canvas lightness);',
    '"canvas": "pure" (true black/white) | "tinted";',
    '"gradient": {"name": string, "type": "linear" | "radial" | "mesh" | "solid", "angle": integer 0-360,',
    '"stops": 2 or 3 soft, low-contrast "#rrggbb" colours readable behind chat text};',
    `"interfaceFont": one of ${fontChoices(installedFonts?.all)} (fonts installed on the user's computer; "System" is the platform default);`,
    `"codeFont": one of ${fontChoices(installedFonts?.monospace)} (installed fixed-pitch fonts);`,
    '"codeTheme": "github" | "dracula"; "density": "compact" | "comfortable" | "touch";',
    "Grouped objects, each holding only the keys it needs (percent values are plain integers):",
    ...describeThemeFieldGroups().map((line) => `${line};`),
    "What the values mean:",
    "Current Appearance uses storage units. Multiply uiScale, glass.sidebarOpacity, glass.mainOpacity, live.intensity and image emptyOpacity/sessionOpacity by 100 for output. panelOpacity and transcript opacity already use percent. Map panelBlur and panelOpacity to interface.glassBlur and interface.glassOpacity. Null follows the theme.",
    "Read preferences.transcript* as chat fields. letterSpacing is in hundredths of an em and lineSpacing adds pixels. Keep normal text spacing unless the brief or chosen font calls for a change. Check inactive text against its background in both rest and selected states.",
    "Only change wheelZoom (Ctrl+wheel), collapsedProjectRail, or groupDelayMs (drag-to-group delay) when explicitly requested. Keep reduced-motion preferences intact otherwise.",
    "For each design, coordinate typography, density, interaction states, dividers, scrollbar, reading surface and motion. Avoid arbitrary changes to unrelated settings. For revisions inspect the current settings and change only the requested areas.",
    '- motion.crewTheme is the animated agent crew drawn above the workspace: "classic" a tea',
    '  crew in monochrome code art, "star-wars" Star Wars characters, "lotr" The Lord of the Rings',
    '  (Middle-earth, Gandalf, Frodo, Sauron, Mordor, elves, hobbits), "matrix" The Matrix (Neo,',
    "  Morpheus, Agent Smith, green code). When the request names or evokes one of these worlds,",
    '  set crewTheme to it and "showCrew": true.',
    "  motion.workingMascot picks the working-status mascot (follow-crew, off, or a crew theme).",
    "  crewGrowth lets the crew grow with activity.",
    "- background.liveScene is an animated layer behind chat panes: threads = fine flowing lines;",
    "  silk = soft satin folds; dark-veil = quiet veil of light; soft-aurora = aurora light;",
    "  floating-lines = floating ribbons; neural-tree = glowing neural branches; latent-face =",
    "  rim-lit head-and-shoulders silhouette; code-visage = dark figure before falling code;",
    "  serene-face = seated figure in a dot field; dot-mask = blank mask of fine dots;",
    "  thought-weaver = digital loom weaving threads;",
    "  ascii-mask = AI core of character rings; dot-grid = rippling dot grid;",
    "  code-rain = falling characters (Matrix-like);",
    "  trace = lit circuit paths; contour = topographic lines; flux = flowing compass needles;",
    "  orbit = lights on elliptical paths; hive = glowing hexagons; helix = rotating double helix.",
    "  starmap = connected stars; spectrum = equalizer bars; ripples = rings on water;",
    "  bloom = unfolding petals; cubes = rising isometric blocks; meteor = shooting stars;",
    "  tide = layered waves; eclipse = light around a dark moon; skyline = city silhouette at night;",
    "  peaks = misty mountain ridges; pines = pine forest with fireflies; flock = gliding birds;",
    "  crosses = field of turning crosses; halftone = moon of printed dots; facets = folded planes.",
    "  Scenes from trace through facets keep the center clear and move at the edges during replies.",
    "  Pick the scene that best matches the mood; liveIntensity 20-50 keeps it subtle.",
    "  liveColor colours the scene: neutral grays, the theme hue or the accent.",
    "- background.newThreadEffect stylises the background image in new threads: dither (retro",
    "  pixel dither), ascii (rendered as ASCII art), halftone (print dots), scanlines (CRT lines),",
    "  gradient-blur (soft blur fade), none (original picture).",
    "- background glass: bodyGlass/windowGlass make panes translucent over the background.",
    '- "image" tunes the background image: default scope "all" so the generated picture appears in existing threads too.',
    "  Scale emptyOpacity (5-65), sessionOpacity (5-65) and blur (0-40) to the image's brightness and visual busyness; keep artwork noticeable without harming text contrast.",
    "  Prefer newThreadEffect none for recognizable artwork; always set background.liveScene to none when pairing with an image so no live scene competes with the artwork.",
    "- interface: tintSource colours hover and selected rows; interactionStrength, scrollbarStrength and",
    "  workingStrength scale those signals (100 = default); workingStyle animates the working-agent row.",
    '  Use tintSource "accent" and workingColor "auto" to follow the accent unless the user asks for separate colors. Do not freeze the accent as a custom hex value.',
    "  Working styles: pulse breathes in place; sweep travels across the row; glow breathes across a broad area; ripple expands from the leading edge; beacon flashes softly at the leading edge; steady is still; off hides the decoration. For custom tint, scrollbar or working color, set tintColor, scrollbarCustomColor or workingCustomColor to hex too.",
    "  UI scale changes all interface geometry. Density is the space inside controls; rowDensity is specifically for session-list rows with optional model and branch metadata. Scrollbar settings control the scrollbar thumb's color source, width, visibility and strength. diffPalette is the code diff color strategy. accentReadability auto or strong sets the selection/button contrast target.",
    "- typography: terminalFontSource code inherits the code font, custom uses terminalFont. Code ligatures join operators visually. Font weight and line height affect only terminal text. codeTheme changes editor, diff and snippet syntax colors.",
    '- chat is the conversation: layout "chat" (bubbles) or "full" (wide transcript); width;',
    '  streaming "paced" (animated typing), "adaptive" (shown on arrival with a short fade) or "instant" (no animation); wordWrap wraps long lines in transcript blocks.',
    "  surface is the reading surface",
    '  ("reply" per answer, "column" whole conversation, "off") with surfaceOpacity and surfaceBlur',
    "  (blur shows over a background image when supported, never over live scenes);",
    "  messageColor tints surfaces with the theme or keeps them neutral; userMessageOpacity is your",
    "  own message bubble; bodyInk and chromeInk are reply and tool text brightness (keep bodyInk",
    "  88-100 and chromeInk 55-80); cards styles code and tool cards; actions shows message actions",
    '  "always" or on "hover"; fileRefs "colored" tints file names by kind.',
    "  fileToneCode, fileToneMarkup, fileToneDocs, fileToneData, fileToneMedia, fileToneArchive, fileToneFolder and fileToneOther choose each file kind's semantic color when fileRefs is colored. Reading look buttons are presets of these chat values, so output the individual chat values.",
    "  image.layer controls the chat image's readability veil. Keep it enabled behind text unless an explicit request calls for unattenuated artwork.",
    `"imagePrompt": when including a background image, a concise art brief naming subject, dark/light tone matching scheme, 2-3 palette colours from the look, and a calm low-detail centre, without text or logos.`,
    `Theme request, quoted as plain description: ${JSON.stringify(request)}`,
    ...avoidLines(avoid),
    ...(currentLook
      ? [`Current desktop Appearance, quoted as JSON data: ${JSON.stringify(currentLook)}`]
      : []),
    ...(review
      ? [
          review.auto
            ? "Automatic self-verification pass after the real backdrop arrived. Inspect the candidate and render carefully: harmonize surface hue, accent, chat reading surface, surfaceOpacity, surfaceBlur, messageColor, userMessageOpacity, cards, ink, image opacity/blur, and typography so the chat feels cohesive with the actual backdrop. Preserve all contrast guarantees already applied and keep the original concept intact."
            : "Review this specific generated candidate against the original brief and the requested changes. Preserve all values except what needs correction. Leave the original recognizably intact.",
          review.hasImage
            ? "Inspect the attached 1280x720 render of the candidate conversation sample. It composites the real background image (with its session opacity, readability veil and blur) or live backdrop together with the chat surface, cards, bubbles, typography and sidebar. Check real text readability over the artwork, color harmony between backdrop and UI/accent, divider clarity and consistency with the brief."
            : "Review the candidate settings and their visual interactions. No image is available, so assess contrast, hierarchy, typography and motion from the configuration and measured backdrop statistics below.",
          ...(review.backdrop
            ? [`Measured backdrop analysis: ${describeBackdropForPrompt(review.backdrop)}`]
            : []),
          `Candidate Appearance, quoted as JSON data: ${JSON.stringify(review.candidate)}`,
          ...(review.feedback
            ? [
                `Requested adjustments, quoted as plain description: ${JSON.stringify(review.feedback)}`,
              ]
            : []),
        ]
      : []),
  ].join("\n");
}

function revisedTheme(previous: ThemeSuggestion, next: ThemeSuggestion): ThemeSuggestion {
  const merged = { ...previous, ...next };
  for (const group of THEME_FIELD_GROUPS) {
    if (next[group]) Object.assign(merged, { [group]: { ...previous[group], ...next[group] } });
  }
  // Switching from an image look to a live scene drops stale image fields so enforceThemeBackgroundMode keeps the live scene.
  if (next.background?.liveScene && next.background.liveScene !== "none" && !next.imagePrompt) {
    delete merged.imagePrompt;
    delete merged.image;
  }
  return merged;
}

/** Finds the first JSON object or array in a model reply, tolerating code fences and prose. */
export function extractThemeJson(output: string): unknown {
  const start = output.search(/[[{]/);
  const end = Math.max(output.lastIndexOf("]"), output.lastIndexOf("}"));
  if (start < 0 || end < start) return null;
  try {
    return JSON.parse(output.slice(start, end + 1)) as unknown;
  } catch {
    return null;
  }
}

function motionPresetPrompt(
  request: string,
  currentLook?: string,
  previous?: string,
  avoid?: readonly string[],
): string {
  return [
    "Return one motion preset as a JSON array containing a single object with a short name.",
    "Include only settings that implement the request. No theme colors, fonts, wallpaper or image prompt.",
    'Use "background": {"liveScene": scene id, "liveIntensity": integer percent, "liveColor": "neutral", "theme" or "accent"} for built-in animated chat backdrops.',
    'Use "interface" for workingStyle, workingStrength, workingColor and workingCustomColor.',
    'Use "motion" for crewTheme, workingMascot, showCrew and crewGrowth. A crew theme requires showCrew true.',
    "For a simple or subtle animation, pick a visible liveScene or an animated workingStyle such as pulse or sweep. Use steady or off only for an explicitly static effect.",
    "Leave the global motion switches untouched. Reduced motion is enforced during playback.",
    ...describeThemeFieldGroups(
      (group, field) =>
        group === "motion" ||
        (group === "background" && field.startsWith("live")) ||
        (group === "interface" && field.startsWith("working")),
    ),
    `Requested motion: ${JSON.stringify(request)}`,
    ...(previous
      ? [
          `The request changes this preset. Return the whole preset and keep every setting the request does not touch: ${JSON.stringify(previous)}`,
        ]
      : []),
    ...avoidLines(avoid),
    ...(currentLook ? [`Current Appearance settings: ${JSON.stringify(currentLook)}`] : []),
  ].join("\n");
}

async function defaultRunner(request: Parameters<typeof runHarnessTextPrompt>[0]) {
  return runHarnessTextPrompt(request);
}

/** One isolated text prompt on the chosen model; every entry is validated before it returns. */
export async function generateThemeSuggestions(
  params: Params,
  run: ThemeSuggestionRunner = defaultRunner,
  signal?: AbortSignal,
): Promise<{ suggestions: ThemeSuggestion[] }> {
  const harness = params.harness as HarnessId;
  // The Host registers no adapter at startup, so the capability check must come after registration.
  registerBuiltinHarnesses();
  if (!canRunHarnessTextPrompt(harness))
    throw new Error("Selected model does not support text actions. Choose a supported model.");
  const model = resolveModel(harness, params.model);
  const cwd = join(tmpdir(), "bycoda-theme-suggestions");
  await mkdir(cwd, { recursive: true, mode: 0o700 });
  const candidate = params.review && normalizeThemeSuggestion(params.review.candidate);
  if (params.review && !candidate) throw new Error("The candidate appearance is invalid.");
  const previewImage = canAttachTextPromptImage(harness) ? params.review?.preview : undefined;
  if (
    previewImage &&
    (!previewImage.startsWith("/9j/") || !/^[A-Za-z0-9+/]+={0,2}$/.test(previewImage))
  )
    throw new Error("The appearance preview is not a JPEG image.");
  const backgroundMode =
    params.backgroundMode ?? backgroundModeFromCurrentLook(params.currentLook) ?? "auto";
  const effectiveScheme: "dark" | "light" = (() => {
    if (!params.currentLook) return "dark";
    try {
      const parsed = JSON.parse(params.currentLook) as { effectiveScheme?: unknown };
      return parsed?.effectiveScheme === "light" ? "light" : "dark";
    } catch {
      return "dark";
    }
  })();
  const request = {
    harness,
    model: nativeModelId(model),
    modelSettings: mergeModelSettings(model, params.modelSettings),
    providerAccountId: params.providerAccountId,
    cwd,
    prompt: params.motionOnly
      ? motionPresetPrompt(params.prompt, params.currentLook, params.previousSource, params.avoid)
      : themeSuggestionPrompt(
          params.prompt,
          params.currentLook,
          candidate
            ? {
                candidate,
                hasImage: !!previewImage,
                feedback: params.review?.feedback,
                auto: params.review?.auto,
                backdrop: params.review?.backdrop,
              }
            : undefined,
          params.installedFonts,
          backgroundMode,
          params.avoid,
        ),
    ...(previewImage ? { previewImage } : {}),
    intent: "plan" as const,
    ephemeral: true,
    timeoutMs: TIMEOUT_MS,
    signal,
  };
  // Models occasionally answer with prose or a cut-off array; one more attempt usually lands.
  let last = "";
  for (let attempt = 0; attempt < THEME_ATTEMPTS; attempt++) {
    signal?.throwIfAborted();
    last = await run(request);
    signal?.throwIfAborted();
    const suggestions = parseThemeSuggestions(
      extractThemeJson(last),
      params.motionOnly,
      params.motionOnly ? undefined : backgroundMode,
    );
    if (suggestions.length > 0) {
      if (candidate) {
        const merged = enforceThemeBackgroundMode(
          revisedTheme(candidate, suggestions[0]!),
          backgroundMode,
        );
        const guarded = params.review?.backdrop
          ? calibrateLook(merged, params.review.backdrop, {
              effectiveScheme,
              allowHueShift: false,
            }).look
          : protectComposer(merged);
        return { suggestions: [guarded] };
      }
      return { suggestions: suggestions.map((look) => protectComposer(look)) };
    }
  }
  throw new Error(
    params.motionOnly ? "The model returned no motion preset" : describeUnusableReply(last),
  );
}

const THEME_ATTEMPTS = 2;

/** Why a reply yielded no theme, with a short quote so the owner can see what the model did. */
export function describeUnusableReply(output: string): string {
  const quote = output.replace(/\s+/g, " ").trim().slice(0, 120);
  if (!quote) return "The model returned an empty reply. Try again.";
  if (extractThemeJson(output) === null)
    return `The model did not reply with JSON themes. Try again. Reply started: "${quote}"`;
  return `The model's themes were missing required fields. Try again. Reply started: "${quote}"`;
}
