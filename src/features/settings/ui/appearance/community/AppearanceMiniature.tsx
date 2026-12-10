import type { CSSProperties } from "react";
import { appearanceMiniature, type SharedAppearancePayload } from "@bycoda/account-contracts";
import { cn } from "../../../../../shared/lib/utils";
import { surfaceAttributes } from "../../../../../shared/ui/Surface";
import { isLightScheme } from "../../../model/appearance";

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
 * custom properties.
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
      {...surfaceAttributes(
        { variant: "user-color" },
        cn(
          "relative grid inline-full block-full min-inline-0 min-block-0 overflow-hidden",
          className,
        ),
      )}
      style={colorVar(palette.canvas)}
      aria-hidden="true"
    >
      {palette.gradientCss ? (
        <span
          {...surfaceAttributes({ variant: "user-color" }, "pointer-events-none absolute inset-0")}
          style={colorVar(palette.gradientCss)}
        />
      ) : null}
      <div className="relative grid inline-full block-full min-inline-0 min-block-0 grid-cols-[28%_minmax(0,1fr)]">
        <div
          {...surfaceAttributes(
            { variant: "user-color" },
            "flex min-inline-0 flex-col gap-1 p-1.5",
          )}
          style={colorVar(palette.sidebar)}
        >
          <span
            {...surfaceAttributes(
              { variant: "user-color", radius: "xs" },
              "flex items-center gap-1 p-1",
            )}
            style={colorVar(palette.selection)}
          >
            <span
              {...surfaceAttributes(
                { variant: "user-color", radius: "circle" },
                "inline-[5px] block-[5px] flex-none",
              )}
              style={colorVar(palette.accent)}
            />
            <span
              {...surfaceAttributes(
                { variant: "user-color", radius: "pill" },
                "block-[4px] max-inline-[72%] flex-1",
              )}
              style={colorVar(palette.text)}
            />
          </span>
          <span
            {...surfaceAttributes(
              { variant: "user-color", radius: "pill" },
              "ms-1 inline-[62%] block-[3px]",
            )}
            style={colorVar(palette.textMuted)}
          />
          <span
            {...surfaceAttributes(
              { variant: "user-color", radius: "pill" },
              "ms-1 inline-[46%] block-[3px]",
            )}
            style={colorVar(palette.textMuted)}
          />
        </div>
        <div className="flex min-inline-0 flex-col justify-between gap-1.5 p-2">
          <div className="flex min-inline-0 flex-col gap-1.5">
            <div
              {...surfaceAttributes(
                { variant: "user-color", radius: "sm" },
                "flex inline-[58%] items-center self-end px-1.5 py-1",
              )}
              style={colorVar(palette.messageBg)}
            >
              <span
                {...surfaceAttributes(
                  { variant: "user-color", radius: "pill" },
                  "inline-[78%] block-[4px]",
                )}
                style={colorVar(palette.text)}
              />
            </div>
            <div
              {...surfaceAttributes(
                { variant: "user-color", radius: "sm" },
                "flex flex-col gap-1 p-1.5",
              )}
              style={colorVar(palette.card)}
            >
              <span
                {...surfaceAttributes(
                  { variant: "user-color", radius: "pill" },
                  "inline-[78%] block-[4px]",
                )}
                style={colorVar(palette.text)}
              />
              <span
                {...surfaceAttributes(
                  { variant: "user-color", radius: "pill" },
                  "inline-[58%] block-[3px]",
                )}
                style={colorVar(palette.textMuted)}
              />
              <div className="mbs-0.5 flex items-center justify-between gap-1">
                <span
                  {...surfaceAttributes(
                    { variant: "user-color", radius: "pill" },
                    "flex inline-[28px] block-[10px] items-center justify-center px-1 py-0.5",
                  )}
                  style={colorVar(palette.accent)}
                >
                  <span
                    {...surfaceAttributes(
                      { variant: "user-color", radius: "pill" },
                      "inline-[14px] block-[2px]",
                    )}
                    style={colorVar(palette.accentText)}
                  />
                </span>
              </div>
            </div>
          </div>
          {showSwatches ? (
            <div className="flex items-center gap-1">
              {palette.swatches.map((color) => (
                <span
                  key={color}
                  {...surfaceAttributes(
                    { variant: "user-color", radius: "circle" },
                    "inline-[8px] block-[8px] flex-none",
                  )}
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
