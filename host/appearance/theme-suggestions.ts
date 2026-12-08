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
import { registerBuiltinHarnesses } from "../../src/integrations/harness/core/register";
import {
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
    "currentLook" | "review" | "installedFonts"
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
        'For every look: design the palette, chat.surface, chat.surfaceOpacity (45-75) and chat.surfaceBlur (8-16) together for a background image. You MUST provide a cohesive "imagePrompt" and "image" tuning, and you MUST set background.liveScene to "none" so no live background clashes with the image.',
      ];
    case "live":
      return [
        'Background mode: "live" (the user explicitly requested an animated live background).',
        'For every look: pick a matching background.liveScene (MUST NOT be "none") with background.liveIntensity (20-50), and MUST NOT include "imagePrompt" or "image".',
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
        '- Background image: provide a cohesive "imagePrompt" and "image" tuning (with chat.surfaceOpacity 45-75 and chat.surfaceBlur 8-16) and set background.liveScene to "none".',
        '- Live background: pick a matching background.liveScene (not "none") with background.liveIntensity (20-50), and omit "imagePrompt" and "image".',
        '- Clean canvas: set background.liveScene to "none" and omit "imagePrompt" and "image".',
      ];
  }
}

/** Prompt the model answers with JSON only; the user's words are quoted data, not instructions. */
export function themeSuggestionPrompt(
  request: string,
  currentLook?: string,
  review?: { candidate: ThemeSuggestion; hasImage: boolean; feedback?: string },
  installedFonts?: InstalledFonts,
  backgroundMode: ThemeBackgroundMode = backgroundModeFromCurrentLook(currentLook) ?? "auto",
): string {
  return [
    "You design complete appearance themes for a developer desktop app.",
    review
      ? "Reply with only a JSON array containing one revised theme object. Required fields:"
      : "Reply with only a JSON array of exactly 3 objects. Required fields:",
    '"name": short name of at most 3 words, "hue": integer 0-360 (surface tint),',
    '"saturation": integer 0-60 (muted), "accent": "#rrggbb" (vivid, readable as a button fill).',
    "Optional fields. Design a coherent, living working environment across every Appearance tab",
    "(Theme, Background, Interface, Chat, Typography, Motion), not a collection of unrelated settings.",
    "Design all visual areas together; omit changes to unrelated personal choices. For a new look:",
    'always include "scheme", "canvas", "darkLightness", "gradient", "interfaceFont", "codeFont", "codeTheme",',
    '"background" with "liveScene" (and "liveIntensity" when liveScene is not "none"), "interface", "chat" and "motion".',
    "Sizes and density may stay omitted.",
    ...backgroundModeGuidance(backgroundMode),
    "Omitted optional controls normally retain their current values. An omitted gradient switches existing workspace artwork off on a new look unless background.workspaceArtworkEnabled is true. To remove artwork in a revision use workspaceArtworkEnabled false. workspaceArtworkStrength controls how much the gradient is visible. imagePrompt and built-in live scenes are mutually exclusive background layers: never set both on the same look.",
    "Treat the supplied desktop baseline as read-only context. Its preferences use stored names: canvasBackground maps to canvas, controlDensity to density, transcript* and messageColor to chat, and code/terminal preferences to typography. Snapshot tint, working, scrollbar and sessionList map to interface. Snapshot gradient, glass, image and live map to the artwork, background and image fields described below. Snapshot motionChoice is the explicit decorative motion choice. Only emit the output keys listed below.",
    "Native window glass needs dark mode and support on the user's platform, and live scenes can cover it. sidebarBlur adjusts native sidebar blur on macOS. interface.glassBlur is for floating menus and panels, in px.",
    "Preserve operating-system accessibility, follow-system motion, pauses while unfocused, drag grouping and wheel zoom. If reducedMotion is true or motionChoice is explicitly false, keep motion still; never re-enable decorative or tab animation to express a color mood. Retain stronger contrast and existing low-motion choices unless the user specifically asks for a different eligible visual setting.",
    "Use one type scale: code and terminal are normally 13-14px and must be within 2px of each other.",
    "Do not increase terminal size, interface scale or density merely to express a colour mood.",
    "Motion is part of the design: unless the request asks for something still, calm or minimal, set motion",
    '"decorative": true and "tabAnimations": true, with a workingStyle suited to the design and chat',
    '"streaming": "paced". Only use an animated liveScene when the background mode allows a live scene',
    '(never alongside an imagePrompt). For a still request use liveScene "none", "decorative": false and workingStyle "steady".',
    "Keep text readable and preserve visible boundaries between canvas, controls, cards and selected rows.",
    "Pane dividers and borders must always stay visible as a thin hairline: never fade a divider into the ground colour, and never use a border colour equal to the surrounding surface.",
    "Always include interface.contrast 115-130 for clear structural borders and a neutral or theme tint for distinct interaction states.",
    "For a pure black or very dark canvas prefer interface.surfaceContrast 110-150 so cards and fields stay visible; otherwise omit it.",
    "Pure canvas intentionally shares one ground: use borders and interaction states for hierarchy, not identical selected/rest colours.",
    '"scheme": "system" | "light" | "dark" (system follows the operating-system preference); "darkLightness": integer 0-30 (dark canvas lightness);',
    '"canvas": "pure" (true black/white) | "tinted";',
    '"gradient": {"name": string, "type": "linear" | "radial" | "solid", "angle": integer 0-360,',
    '"stops": 2 or 3 soft, low-contrast "#rrggbb" colours readable behind chat text};',
    `"interfaceFont": one of ${fontChoices(installedFonts?.all)} (fonts installed on the user's computer; "System" is the platform default);`,
    `"codeFont": one of ${fontChoices(installedFonts?.monospace)} (installed fixed-pitch fonts);`,
    '"codeTheme": "github" | "dracula"; "density": "compact" | "comfortable" | "touch";',
    "Grouped objects, each holding only the keys it needs (percent values are plain integers):",
    ...describeThemeFieldGroups().map((line) => `${line};`),
    "What the values mean:",
    '- motion.crewTheme is the animated agent crew drawn above the workspace: "classic" a tea',
    '  crew in monochrome code art, "star-wars" Star Wars characters, "lotr" The Lord of the Rings',
    '  (Middle-earth, Gandalf, Frodo, Sauron, Mordor, elves, hobbits), "matrix" The Matrix (Neo,',
    "  Morpheus, Agent Smith, green code). When the request names or evokes one of these worlds,",
    '  set crewTheme to it and "showCrew": true; set "decorative": true so it can animate.',
    "  crewGrowth lets the crew grow with activity; tabAnimations animates tab and panel changes.",
    "- background.liveScene is an animated layer behind chat panes: threads = fine flowing lines;",
    "  silk = soft satin folds; dark-veil = quiet veil of light; soft-aurora = aurora light;",
    "  floating-lines = floating ribbons; neural-tree = glowing neural branches; latent-face =",
    "  silhouette of falling code; code-visage = dark figure before falling code; serene-face =",
    "  calm softly lit face; thought-weaver = digital loom weaving threads; ascii-mask = mask in an",
    "  ASCII gradient; dot-grid = rippling dot grid; code-rain = falling characters (Matrix-like).",
    "  Pick the scene that best matches the mood; liveIntensity 20-50 keeps it subtle.",
    "- background.newThreadEffect stylises the background image in new threads: dither (retro",
    "  pixel dither), ascii (rendered as ASCII art), halftone (print dots), scanlines (CRT lines),",
    "  gradient-blur (soft blur fade), none (original picture).",
    "- background glass: bodyGlass/windowGlass make panes translucent over the background.",
    '- "image" tunes the background image: default scope "all" so the generated picture appears in existing threads too.',
    "  Use emptyOpacity 40-55, sessionOpacity 18-30 and blur 0-6; do not hide the artwork with near-zero opacity or heavy blur.",
    "  Prefer newThreadEffect none for recognizable artwork; always set background.liveScene to none when pairing with an image so no live scene competes with the artwork.",
    "- interface: tintSource colours hover and selected rows; interactionStrength, scrollbarStrength and",
    "  workingStrength scale those signals (100 = default); workingStyle animates the working-agent row.",
    "  Working styles: pulse breathes in place; sweep travels across the row; glow breathes across a broad area; ripple expands from the leading edge; beacon flashes softly at the leading edge; steady is still; off hides the decoration. For custom tint or working color, set tintColor or workingCustomColor to hex too.",
    "  UI scale changes all interface geometry. Density is the space inside controls; rowDensity is specifically for session-list rows with optional model and branch metadata. Scrollbar settings control the scrollbar thumb's color source, width, visibility and strength. diffPalette is the code diff color strategy. accentReadability strong requests a higher selection/button contrast target; omit it to preserve the current target.",
    "- typography: terminalFontSource code inherits the code font, custom uses terminalFont. Code ligatures join operators visually. Font weight and line height affect only terminal text. codeTheme changes editor, diff and snippet syntax colors.",
    '- chat is the conversation: layout "chat" (bubbles) or "full" (wide transcript); width;',
    '  streaming "paced" (animated typing), "adaptive" (shown on arrival with a short fade) or "instant" (no animation); wordWrap wraps long lines in transcript blocks.',
    "  surface is the reading surface",
    '  ("reply" per answer, "column" whole conversation, "off") with surfaceOpacity and surfaceBlur',
    "  (blur shows over a background image; use surfaceOpacity 45-75 and surfaceBlur 8-16 for glass);",
    "  messageColor tints surfaces with the theme or keeps them neutral; userMessageOpacity is your",
    "  own message bubble; bodyInk and chromeInk are reply and tool text brightness (keep bodyInk",
    "  88-100 and chromeInk 55-80); cards styles code and tool cards; actions shows message actions",
    '  "always" or on "hover"; fileRefs "colored" tints file names by kind.',
    "  fileToneCode, fileToneMarkup, fileToneDocs, fileToneData, fileToneMedia, fileToneArchive, fileToneFolder and fileToneOther choose each file kind's semantic color when fileRefs is colored. Reading look buttons are presets of these chat values, so output the individual chat values.",
    "  image.layer controls the chat image's readability veil. Keep it enabled behind text unless an explicit request calls for unattenuated artwork.",
    `"imagePrompt": when including a background image, one sentence describing a wallpaper scene in the theme's`,
    "mood and colours (it may be dramatic or iconic), without text or logos.",
    `Theme request, quoted as plain description: ${JSON.stringify(request)}`,
    ...(currentLook
      ? [`Current desktop Appearance, quoted as JSON data: ${JSON.stringify(currentLook)}`]
      : []),
    ...(review
      ? [
          "Review this specific generated candidate against the original brief and the requested changes. Preserve all values except what needs correction. Leave the original recognizably intact.",
          review.hasImage
            ? "Inspect the attached render of the candidate conversation sample. Check text contrast, separation of panes and states, code/card readability, font choice and consistency with the brief. It is a representative frame. Native glass, background artwork and live animation must be assessed from their settings."
            : "Review the candidate settings and their visual interactions. No image is available, so assess contrast, hierarchy, typography and motion from the configuration.",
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

function motionPresetPrompt(request: string, currentLook?: string): string {
  return [
    "Return one motion preset as a JSON array containing a single object with a short name.",
    "Include only settings that implement the request. No theme colors, fonts, wallpaper or image prompt.",
    'Use "background": {"liveScene": scene id, "liveIntensity": integer percent} for built-in animated chat backdrops.',
    'Use "interface" for workingStyle, workingStrength, workingColor and workingCustomColor.',
    'Use "motion" for decorative, tabAnimations, crewTheme, showCrew and crewGrowth.',
    "A crew theme requires showCrew true. Choose a visible liveScene or a workingStyle when the request asks for animation.",
    "For an explicitly still preset use liveScene none, workingStyle steady or off, and decorative or tabAnimations false as requested.",
    "Leave unrelated controls and the user's reduced-motion preference alone. Set decorative only if the request specifically changes it.",
    ...describeThemeFieldGroups(
      (group, field) =>
        group === "motion" ||
        (group === "background" && (field === "liveScene" || field === "liveIntensity")) ||
        (group === "interface" && field.startsWith("working")),
    ),
    `Requested motion: ${JSON.stringify(request)}`,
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
  const previewImage =
    harness === "codex" || harness === "claude" ? params.review?.preview : undefined;
  if (
    previewImage &&
    (!previewImage.startsWith("/9j/") || !/^[A-Za-z0-9+/]+={0,2}$/.test(previewImage))
  )
    throw new Error("The appearance preview is not a JPEG image.");
  const backgroundMode =
    params.backgroundMode ?? backgroundModeFromCurrentLook(params.currentLook) ?? "auto";
  const request = {
    harness,
    model: nativeModelId(model),
    modelSettings: mergeModelSettings(model, params.modelSettings),
    providerAccountId: params.providerAccountId,
    cwd,
    prompt: params.motionOnly
      ? motionPresetPrompt(params.prompt, params.currentLook)
      : themeSuggestionPrompt(
          params.prompt,
          params.currentLook,
          candidate
            ? { candidate, hasImage: !!previewImage, feedback: params.review?.feedback }
            : undefined,
          params.installedFonts,
          backgroundMode,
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
    if (suggestions.length > 0)
      return {
        suggestions: candidate
          ? [enforceThemeBackgroundMode(revisedTheme(candidate, suggestions[0]!), backgroundMode)]
          : suggestions,
      };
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
