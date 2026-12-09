import type { HostProjectAppearance, HostProjectIconGlyph, HostProjectMonogram } from "./protocol";

export const MAX_PROJECT_LOGO_LENGTH = 32_000;
export const MAX_DIRECTORY_LOGO_LENGTH = 4 * 1024 * 1024;
const SVG_PATH_RE = /^[MmLlHhVvCcSsQqTtAaZz\d\s.,+-]+$/;
const LETTER_SPACING_RE = /^-?\d+(?:\.\d+)?$/;

/** Saved desktop palette values include both hex and HSL colors. */
export function projectIdentityColor(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  if (/^#[0-9a-f]{6}$/i.test(value)) return value;
  const hsl =
    /^hsl\(\s*(\d{1,3}(?:\.\d+)?)(?:\s*,\s*|\s+)(\d{1,3}(?:\.\d+)?)%(?:\s*,\s*|\s+)(\d{1,3}(?:\.\d+)?)%\s*\)$/i.exec(
      value,
    );
  if (!hsl) return;
  const hue = Number(hsl[1]);
  const saturation = Number(hsl[2]) / 100;
  const lightness = Number(hsl[3]) / 100;
  if (hue > 360 || saturation > 1 || lightness > 1) return;
  const amplitude = saturation * Math.min(lightness, 1 - lightness);
  const channel = (offset: number) => {
    const k = (offset + hue / 30) % 12;
    return Math.round(255 * (lightness - amplitude * Math.max(-1, Math.min(k - 3, 9 - k, 1))))
      .toString(16)
      .padStart(2, "0");
  };
  // Hex works identically in native image/SVG and browser renderers.
  return `#${channel(0)}${channel(8)}${channel(4)}`;
}

export function parseProjectIconGlyph(input: unknown): HostProjectIconGlyph | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return;
  const raw = input as Record<string, unknown>;
  const highlight = projectIdentityColor(raw.highlight);
  if (
    typeof raw.path === "string" &&
    raw.path.length > 0 &&
    raw.path.length <= 4096 &&
    SVG_PATH_RE.test(raw.path) &&
    highlight
  ) {
    return { path: raw.path, highlight };
  }
  return undefined;
}

function parseProjectMonogram(input: unknown): HostProjectMonogram | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return;
  const raw = input as Record<string, unknown>;
  const fill = projectIdentityColor(raw.fill);
  const ink = projectIdentityColor(raw.ink);
  if (
    typeof raw.code !== "string" ||
    !raw.code.trim() ||
    raw.code.length > 4 ||
    /[\0\r\n]/.test(raw.code) ||
    typeof raw.shapePath !== "string" ||
    !raw.shapePath ||
    raw.shapePath.length > 4096 ||
    !SVG_PATH_RE.test(raw.shapePath) ||
    !fill ||
    !ink ||
    typeof raw.fontSize !== "number" ||
    !Number.isFinite(raw.fontSize) ||
    raw.fontSize < 4 ||
    raw.fontSize > 20
  ) {
    return undefined;
  }
  const letterSpacing =
    typeof raw.letterSpacing === "string" && LETTER_SPACING_RE.test(raw.letterSpacing)
      ? raw.letterSpacing
      : undefined;
  return {
    code: raw.code,
    shapePath: raw.shapePath,
    fill,
    ink,
    fontSize: raw.fontSize,
    ...(letterSpacing !== undefined ? { letterSpacing } : {}),
  };
}

export function parseProjectAppearance(input: unknown): HostProjectAppearance | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return;
  const value = input as Record<string, unknown>;
  const color = projectIdentityColor(value.color);
  const icon = parseProjectIconGlyph(value.icon);
  const monogram = parseProjectMonogram(value.monogram);
  const logo =
    typeof value.logo === "string" &&
    value.logo.length <= MAX_PROJECT_LOGO_LENGTH &&
    /^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(value.logo)
      ? value.logo
      : undefined;
  return color || icon || monogram || logo
    ? {
        ...(color ? { color } : {}),
        ...(icon ? { icon } : {}),
        ...(monogram ? { monogram } : {}),
        ...(logo ? { logo } : {}),
      }
    : undefined;
}
