/**
 * Essential bundled fonts (SIL OFL 1.1, latin + latin-ext subsets). Registered on demand under
 * their display family names so they work even when not installed on the OS, alongside any
 * system-installed fonts listed by installedFonts.ts.
 */
import interLatinExt from "@fontsource-variable/inter/files/inter-latin-ext-wght-normal.woff2?url";
import interLatin from "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?url";
import geistLatinExt from "@fontsource-variable/geist/files/geist-latin-ext-wght-normal.woff2?url";
import geistLatin from "@fontsource-variable/geist/files/geist-latin-wght-normal.woff2?url";
import dmSansLatinExt from "@fontsource-variable/dm-sans/files/dm-sans-latin-ext-wght-normal.woff2?url";
import dmSansLatin from "@fontsource-variable/dm-sans/files/dm-sans-latin-wght-normal.woff2?url";
import jakartaLatinExt from "@fontsource-variable/plus-jakarta-sans/files/plus-jakarta-sans-latin-ext-wght-normal.woff2?url";
import jakartaLatin from "@fontsource-variable/plus-jakarta-sans/files/plus-jakarta-sans-latin-wght-normal.woff2?url";
import jetbrainsLatinExt from "@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-ext-wght-normal.woff2?url";
import jetbrainsLatin from "@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2?url";
import geistMonoLatinExt from "@fontsource-variable/geist-mono/files/geist-mono-latin-ext-wght-normal.woff2?url";
import geistMonoLatin from "@fontsource-variable/geist-mono/files/geist-mono-latin-wght-normal.woff2?url";
import firaCodeLatinExt from "@fontsource-variable/fira-code/files/fira-code-latin-ext-wght-normal.woff2?url";
import firaCodeLatin from "@fontsource-variable/fira-code/files/fira-code-latin-wght-normal.woff2?url";
import sourceCodeLatinExt from "@fontsource-variable/source-code-pro/files/source-code-pro-latin-ext-wght-normal.woff2?url";
import sourceCodeLatin from "@fontsource-variable/source-code-pro/files/source-code-pro-latin-wght-normal.woff2?url";

export type BundledFontFace = {
  style: "normal" | "italic";
  weight: string;
  unicodeRange: string;
  src: string;
};

const LATIN_EXT_RANGE =
  "U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF";
const LATIN_RANGE =
  "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD";

function variableLatinFaces(
  weight: string,
  latinExtended: string,
  latin: string,
): BundledFontFace[] {
  return [
    { style: "normal", weight, unicodeRange: LATIN_EXT_RANGE, src: latinExtended },
    { style: "normal", weight, unicodeRange: LATIN_RANGE, src: latin },
  ];
}

export const BUNDLED_INTERFACE_FONTS = ["Inter", "Geist", "DM Sans", "Plus Jakarta Sans"] as const;

export const BUNDLED_CODE_FONTS = [
  "JetBrains Mono",
  "Geist Mono",
  "Fira Code",
  "Source Code Pro",
] as const;

export const BUNDLED_FONT_FACES: Readonly<Record<string, readonly BundledFontFace[]>> = {
  Inter: variableLatinFaces("100 900", interLatinExt, interLatin),
  Geist: variableLatinFaces("100 900", geistLatinExt, geistLatin),
  "DM Sans": variableLatinFaces("100 1000", dmSansLatinExt, dmSansLatin),
  "Plus Jakarta Sans": variableLatinFaces("200 800", jakartaLatinExt, jakartaLatin),
  "JetBrains Mono": variableLatinFaces("100 800", jetbrainsLatinExt, jetbrainsLatin),
  "Geist Mono": variableLatinFaces("100 900", geistMonoLatinExt, geistMonoLatin),
  "Fira Code": variableLatinFaces("300 700", firaCodeLatinExt, firaCodeLatin),
  "Source Code Pro": variableLatinFaces("200 900", sourceCodeLatinExt, sourceCodeLatin),
};

const registered = new Map<BundledFontFace, FontFace>();

/** Register bundled faces for CSS to fetch as visible text needs them. */
export function registerBundledFont(
  family: string | undefined,
  timing: "on-demand" | "preload" = "on-demand",
): void {
  const faces = family ? BUNDLED_FONT_FACES[family] : undefined;
  if (!family || !faces || typeof FontFace !== "function" || typeof document === "undefined")
    return;
  try {
    for (const face of faces) {
      let source = registered.get(face);
      if (source?.status === "error") {
        document.fonts.delete(source);
        registered.delete(face);
        source = undefined;
      }
      if (!source) {
        source = new FontFace(family, `url(${face.src})`, {
          style: face.style,
          weight: face.weight,
          unicodeRange: face.unicodeRange,
          display: "swap",
        });
        document.fonts.add(source);
        registered.set(face, source);
      }
      if (timing === "preload" && source.status === "unloaded") {
        void source.load().catch(() => undefined);
      }
    }
  } catch {
    // An unavailable font API leaves the platform fallback active.
  }
}

/** Applied fonts preload all subsets, including faces previously registered for previews. */
export function preloadBundledFont(family: string | undefined): void {
  registerBundledFont(family, "preload");
}
