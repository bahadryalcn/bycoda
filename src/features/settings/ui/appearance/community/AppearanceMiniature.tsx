import type { CSSProperties } from "react";
import { appearanceMiniature, type SharedAppearancePayload } from "@bycoda/account-contracts";
import { cn } from "../../../../../shared/lib/utils";
import { surfaceAttributes } from "../../../../../shared/ui/Surface";
import { isLightScheme } from "../../../model/appearance";
import styles from "./AppearanceMiniature.module.css";

export type AppearanceMiniatureProps = {
  payload: SharedAppearancePayload;
  /** Override scheme for rendering; defaults to the payload's scheme (system resolves from active app scheme). */
  scheme?: "light" | "dark";
  /** Show the miniature swatch dots along the bottom edge. Default true. */
  showSwatches?: boolean;
  className?: string;
};

function colorVar(value: string): CSSProperties {
  return { "--surface-user-color": value } as CSSProperties;
}

/**
 * Deterministic miniature workbench preview built from `@bycoda/account-contracts`'s
 * `appearanceMiniature` palette. Every painted region rides `Surface` `variant="user-color"`
 * custom properties so feature CSS holds layout only.
 */
export function AppearanceMiniature({
  payload,
  scheme,
  showSwatches = true,
  className,
}: AppearanceMiniatureProps) {
  const resolvedScheme: "light" | "dark" =
    scheme ?? (payload.scheme === "system" ? (isLightScheme() ? "light" : "dark") : payload.scheme);
  const palette = appearanceMiniature(payload, resolvedScheme);

  return (
    <div
      {...surfaceAttributes({ variant: "user-color" }, cn(styles.miniature, className))}
      style={colorVar(palette.canvas)}
      aria-hidden="true"
    >
      {palette.gradientCss ? (
        <span
          {...surfaceAttributes({ variant: "user-color" }, styles.gradient)}
          style={colorVar(palette.gradientCss)}
        />
      ) : null}
      <div className={styles.chrome}>
        <div
          {...surfaceAttributes({ variant: "user-color" }, styles.sidebar)}
          style={colorVar(palette.sidebar)}
        >
          <span
            {...surfaceAttributes({ variant: "user-color", radius: "xs" }, styles.navActive)}
            style={colorVar(palette.selection)}
          >
            <span
              {...surfaceAttributes({ variant: "user-color", radius: "circle" }, styles.navDot)}
              style={colorVar(palette.accent)}
            />
            <span
              {...surfaceAttributes({ variant: "user-color", radius: "pill" }, styles.navLine)}
              style={colorVar(palette.text)}
            />
          </span>
          <span
            {...surfaceAttributes({ variant: "user-color", radius: "pill" }, styles.navLineMuted)}
            style={colorVar(palette.textMuted)}
          />
          <span
            {...surfaceAttributes({ variant: "user-color", radius: "pill" }, styles.navLineShort)}
            style={colorVar(palette.textMuted)}
          />
        </div>
        <div className={styles.main}>
          <div className={styles.messages}>
            <div
              {...surfaceAttributes({ variant: "user-color", radius: "sm" }, styles.userBubble)}
              style={colorVar(palette.messageBg)}
            >
              <span
                {...surfaceAttributes({ variant: "user-color", radius: "pill" }, styles.textLine)}
                style={colorVar(palette.text)}
              />
            </div>
            <div
              {...surfaceAttributes({ variant: "user-color", radius: "sm" }, styles.replyCard)}
              style={colorVar(palette.card)}
            >
              <span
                {...surfaceAttributes({ variant: "user-color", radius: "pill" }, styles.textLine)}
                style={colorVar(palette.text)}
              />
              <span
                {...surfaceAttributes(
                  { variant: "user-color", radius: "pill" },
                  styles.textLineMuted,
                )}
                style={colorVar(palette.textMuted)}
              />
              <div className={styles.cardFooter}>
                <span
                  {...surfaceAttributes(
                    { variant: "user-color", radius: "pill" },
                    styles.accentPill,
                  )}
                  style={colorVar(palette.accent)}
                >
                  <span
                    {...surfaceAttributes(
                      { variant: "user-color", radius: "pill" },
                      styles.accentInk,
                    )}
                    style={colorVar(palette.accentText)}
                  />
                </span>
              </div>
            </div>
          </div>
          {showSwatches ? (
            <div className={styles.swatches}>
              {palette.swatches.map((color) => (
                <span
                  key={color}
                  {...surfaceAttributes({ variant: "user-color", radius: "circle" }, styles.swatch)}
                  style={colorVar(color)}
                />
              ))}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
