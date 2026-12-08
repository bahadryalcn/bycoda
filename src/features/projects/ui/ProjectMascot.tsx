import { memo, useId, type CSSProperties } from "react";
import codeGlyphs from "../../../assets/identity/project-code-glyphs.svg?no-inline";
import { MASCOT_GRID, normalizeProjectMascotName, projectMascot } from "../model/projectMascots";
import {
  MONOGRAM_GRID,
  useProjectMonogram,
  type MonogramPatternKind,
} from "../model/projectMonogram";
import { useDecorativeMotionEnabled } from "../../settings/public/decorativeMotion";
import { textAttributes, type TextTone } from "../../../shared/ui/Text";
import { identityClassName, type IdentitySize } from "../../../shared/ui/identity/identitySize";

type Props = {
  project: string;
  /** Optional explicit color; anchors the monogram hue or tints an explicit sigil. */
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

function MonogramPattern({
  pattern,
  color,
  opacity,
}: {
  pattern: MonogramPatternKind;
  color: string;
  opacity: number;
}) {
  switch (pattern) {
    case 0:
      return <path d="M12 0 L22 0 L22 11 Z" fill={color} opacity={opacity} />;
    case 1:
      return <circle cx="19" cy="19" r="8" fill={color} opacity={opacity} />;
    case 2:
      return (
        <line x1="-2" y1="19" x2="19" y2="-2" stroke={color} strokeWidth="3.2" opacity={opacity} />
      );
    default:
      return <rect x="0" y="17.5" width="22" height="4.5" fill={color} opacity={opacity} />;
  }
}

/**
 * Automatic unique WCAG-readable project/group monogram, or an explicit code-art sigil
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
  const monogram = useProjectMonogram(project, color, !renderSigil);
  const animate = active && motionEnabled;
  const baseClass = `project-sigil ${className} ${animate ? "bycoda-sigil-active" : ""}`;

  if (monogram) {
    const hasSecond = monogram.secondChar.length > 0;
    const isWide = (char: string) => char === "M" || char === "W";
    const wideCount =
      (isWide(monogram.firstChar) ? 1 : 0) + (hasSecond && isWide(monogram.secondChar) ? 1 : 0);
    const fontSize = !hasSecond ? 15.2 : wideCount === 2 ? 10.8 : wideCount === 1 ? 11.8 : 12.8;
    const letterSpacing = !hasSecond ? "0" : wideCount >= 1 ? "-0.8" : "-0.65";
    return (
      <svg
        aria-hidden
        viewBox={`0 0 ${MONOGRAM_GRID} ${MONOGRAM_GRID}`}
        {...(toned ? textAttributes({ tone }, baseClass) : { className: baseClass })}
        data-project-icon={`monogram:${monogram.code}`}
        data-project-monogram={monogram.code}
        data-project-monogram-mode={monogram.mode}
        data-project-monogram-shape={monogram.shapeIndex}
        data-project-color={color || undefined}
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor={monogram.bgStart} />
            <stop offset="100%" stopColor={monogram.bgEnd} />
          </linearGradient>
          <clipPath id={clipId}>
            <path d={monogram.shapePath} />
          </clipPath>
        </defs>
        <path
          d={monogram.shapePath}
          fill={toned ? "currentColor" : `url(#${gradientId})`}
          fillOpacity={toned ? 0.14 : 1}
        />
        {!toned ? (
          <g clipPath={`url(#${clipId})`}>
            <MonogramPattern
              pattern={monogram.pattern}
              color={monogram.accentColor}
              opacity={monogram.accentOpacity}
            />
          </g>
        ) : null}
        <path
          d={monogram.shapePath}
          fill="none"
          stroke={toned ? "currentColor" : monogram.borderColor}
          strokeOpacity={toned ? 0.6 : monogram.borderOpacity}
          strokeWidth={monogram.borderWidth}
        />
        <text
          x="11"
          y="11.35"
          textAnchor="middle"
          dominantBaseline="central"
          fontFamily="var(--font-sans, system-ui, -apple-system, sans-serif)"
          letterSpacing={letterSpacing}
        >
          <tspan
            fill={toned ? "currentColor" : monogram.inkPrimary}
            fontWeight="800"
            fontSize={fontSize}
          >
            {monogram.firstChar}
          </tspan>
          {hasSecond ? (
            <tspan
              fill={toned ? "currentColor" : monogram.inkSecondary}
              fontWeight="800"
              fontSize={fontSize}
            >
              {monogram.secondChar}
            </tspan>
          ) : null}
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
