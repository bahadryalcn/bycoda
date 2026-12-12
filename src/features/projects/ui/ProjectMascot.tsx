import { memo, useId, type CSSProperties } from "react";
import codeGlyphs from "../../../assets/identity/project-code-glyphs.svg?no-inline";
import { MASCOT_GRID, normalizeProjectMascotName, projectMascot } from "../model/projectMascots";
import {
  MONOGRAM_GRID,
  MONOGRAM_TYPOGRAPHY,
  resolveMonogramFromSlots,
  useProjectMonogramSlots,
  useProjectMonogramVariant,
} from "../model/projectMonogram";
import { useDecorativeMotionEnabled } from "../../settings/public/decorativeMotion";
import { textAttributes, type TextTone } from "../../../shared/ui/Text";
import { identityClassName, type IdentitySize } from "../../../shared/ui/identity/identitySize";

type Props = {
  project: string;
  /** Optional explicit color; anchors the solid monogram hue or tints an explicit sigil. */
  color?: string;
  /** Explicit code-art sigil (crews, session folders, icon picker); omitted uses the unique monogram. */
  name?: string | null;
  /** Force the legacy hashed sigil renderer when no explicit `name` is set (used by Crews). */
  variant?: "auto" | "sigil";
  /** Shared icon scale (icon-xs/sm/md/lg); `className` then only adds. */
  size?: IdentitySize;
  className?: string;
  /** Shared ink role (a Text tone) for the whole symbol, instead of a `text-…` class. It replaces
   *  the symbol's own palette; an explicit `color` still wins. Unset keeps the palette. */
  tone?: TextTone;
  /** Gently breathes while work is in flight, subject to motion preferences. */
  active?: boolean;
};

/**
 * Automatic unique vivid single-color project/group monogram, or an explicit code-art sigil
 * when `name` or `variant="sigil"` is supplied (crews, session folders, icon picker).
 */
export const ProjectMascot = memo(function ProjectMascot({
  project,
  color,
  name,
  variant = "auto",
  size,
  tone,
  className: classNameProp,
  active = false,
}: Props) {
  const toned = tone && !color;
  const className = identityClassName(size, classNameProp, "size-3 shrink-0");
  const resolvedSigilName = normalizeProjectMascotName(name);
  const renderSigil = variant === "sigil" || resolvedSigilName !== null;
  const id = useId().replace(/:/g, "");
  const clipId = `project-code-${id}`;
  const gradientId = `project-color-${id}`;
  const motionEnabled = useDecorativeMotionEnabled();
  const monogramSlots = useProjectMonogramSlots();
  const monogramVariant = useProjectMonogramVariant(project);
  const animate = active && motionEnabled;
  const baseClass = `project-sigil ${className} ${animate ? "bycoda-sigil-active" : ""}`;

  if (!renderSigil) {
    const monogram = resolveMonogramFromSlots(project, monogramSlots, color, monogramVariant);
    return (
      <svg
        aria-hidden
        viewBox={`0 0 ${MONOGRAM_GRID} ${MONOGRAM_GRID}`}
        {...(toned ? textAttributes({ tone }, baseClass) : { className: baseClass })}
        data-project-icon={`monogram:${monogram.code}`}
        data-project-monogram={monogram.code}
        data-project-monogram-hue={monogram.hue}
        data-project-color={color || undefined}
      >
        <path
          d={monogram.shapePath}
          fill={toned ? "currentColor" : monogram.fill}
          fillOpacity={toned ? 0.16 : 1}
        />
        <text
          x="11"
          y="11.5"
          textAnchor="middle"
          dominantBaseline="central"
          textRendering="geometricPrecision"
          fill={toned ? "currentColor" : monogram.ink}
          fontFamily="var(--font-sans, system-ui, -apple-system, sans-serif)"
          fontWeight={MONOGRAM_TYPOGRAPHY.fontWeight}
          fontSize={monogram.fontSize}
          letterSpacing={monogram.letterSpacing}
        >
          {monogram.code}
        </text>
      </svg>
    );
  }

  const mascot = projectMascot(project, resolvedSigilName);
  return (
    <svg
      aria-hidden
      viewBox={`0 0 ${MASCOT_GRID} ${MASCOT_GRID}`}
      {...(toned ? textAttributes({ tone }, baseClass) : { className: baseClass })}
      data-project-icon={mascot.name}
      data-project-icon-label={mascot.label}
      style={
        {
          // A tone supplies the colour from CSS and the highlight follows it.
          color: toned ? undefined : (color ?? mascot.color),
          "--sigil-hi": toned
            ? "currentColor"
            : color
              ? `color-mix(in oklch, ${color} 70%, white)`
              : mascot.highlight,
        } as CSSProperties
      }
    >
      <defs>
        <clipPath id={clipId}>
          <path d={mascot.restPath} clipRule="evenodd" />
        </clipPath>
        <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" className="project-sigil-ink-a" />
          <stop offset=".5" className="project-sigil-ink-hi" />
          <stop offset="1" className="project-sigil-ink-a" />
        </linearGradient>
      </defs>
      <path d={mascot.restPath} className="project-sigil-base" fillRule="evenodd" />
      <use
        href={`${codeGlyphs}#glyphs`}
        clipPath={`url(#${clipId})`}
        fill={`url(#${gradientId})`}
      />
    </svg>
  );
});
