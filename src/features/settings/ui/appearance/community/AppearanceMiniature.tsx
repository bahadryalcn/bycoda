import type { CSSProperties, ReactNode } from "react";
import {
  PREVIEW_SAMPLE,
  appearanceWorkbenchPreview,
  type AppearanceWorkbenchPreview,
  type SharedAppearancePayload,
} from "@bycoda/account-contracts";
import { t } from "../../../../../shared/i18n";
import { cn } from "../../../../../shared/lib/utils";
import { ArrowUp } from "../../../../../shared/ui/icons";
import { surfaceAttributes } from "../../../../../shared/ui/Surface";
import { Text } from "../../../../../shared/ui/Text";
import { isLightScheme } from "../../../model/appearance";
import styles from "./CommunitySection.module.css";

export type AppearanceMiniatureProps = {
  payload: SharedAppearancePayload;
  /** Override scheme for rendering; defaults to the payload's scheme (system resolves from active app scheme). */
  scheme?: "light" | "dark";
  /** `card`: gallery thumbnail with bar text. `detail`: dialog preview with real sample text. */
  variant?: "card" | "detail";
  /** Background image drawn behind the chat pane (a blob or webview URL). */
  imageUrl?: string | null;
  /** Show the palette swatch dots in the top bar. */
  showSwatches?: boolean;
  className?: string;
};

type Radius = "xs" | "sm" | "pill" | "circle" | "row";

/** Custom properties only: `--surface-user-color` fills, `--wb-ink` text colour. */
function vars(fill?: string, ink?: string): CSSProperties {
  return {
    ...(fill ? { "--surface-user-color": fill } : {}),
    ...(ink ? { "--wb-ink": ink } : {}),
  } as CSSProperties;
}

/** One painted region in the preview's own colours. */
function Fill({
  color,
  radius,
  className,
  children,
}: {
  color: string;
  radius?: Radius;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <span {...surfaceAttributes({ variant: "user-color", radius }, className)} style={vars(color)}>
      {children}
    </span>
  );
}

/** One line of sample text in the preview's ink. */
function Ink({
  color,
  className,
  children,
}: {
  color: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Text
      size="caption"
      tone="inherit"
      truncate
      className={cn("min-inline-0 text-(color:--wb-ink)", className)}
      style={vars(undefined, color)}
    >
      {children}
    </Text>
  );
}

/** Placeholder text bar for the small card preview. */
function Bar({ color, className }: { color: string; className: string }) {
  return <Fill color={color} radius="pill" className={cn("block-[3px] flex-none", className)} />;
}

function TopBar({
  preview,
  detail,
  swatches,
}: {
  preview: AppearanceWorkbenchPreview;
  detail: boolean;
  swatches: boolean;
}) {
  return (
    <Fill
      color={preview.sidebar}
      className={cn(
        "flex min-inline-0 items-center",
        detail ? "gap-2 px-2 py-1" : "gap-1 px-1 py-0.5",
      )}
    >
      <Fill
        color={preview.accent}
        radius="xs"
        className={cn(
          "flex-none",
          detail ? "inline-[10px] block-[10px]" : "inline-[5px] block-[5px]",
        )}
      />
      {detail ? (
        <>
          <Ink color={preview.text} className="flex-none">
            {PREVIEW_SAMPLE.windowTitle}
          </Ink>
          <Fill
            color={preview.card}
            radius="pill"
            className="flex min-inline-0 flex-[0_1_9rem] px-2"
          >
            <Ink color={preview.muted}>{PREVIEW_SAMPLE.search}</Ink>
          </Fill>
          <Fill color={preview.selectionFill} radius="pill" className="flex min-inline-0 px-2">
            <Ink color={preview.text}>{PREVIEW_SAMPLE.sessions[0].title}</Ink>
          </Fill>
        </>
      ) : (
        <>
          <Fill color={preview.card} radius="pill" className="inline-[30%] block-[5px]" />
          <Fill color={preview.selectionFill} radius="pill" className="inline-[18%] block-[5px]" />
        </>
      )}
      {swatches ? (
        <span className="ms-auto flex flex-none items-center gap-0.5">
          {preview.swatches.map((color) => (
            <Fill
              key={color}
              color={color}
              radius="circle"
              className={detail ? "inline-[8px] block-[8px]" : "inline-[4px] block-[4px]"}
            />
          ))}
        </span>
      ) : null}
    </Fill>
  );
}

function ProjectRail({
  preview,
  detail,
}: {
  preview: AppearanceWorkbenchPreview;
  detail: boolean;
}) {
  const badge = detail ? "inline-[14px] block-[14px]" : "inline-[5px] block-[5px]";
  return (
    <Fill
      color={preview.sidebar}
      className={cn("flex flex-col items-center", detail ? "gap-1 py-1.5" : "gap-0.5 py-1")}
    >
      {[preview.accent, preview.hoverFill, preview.hoverFill, preview.hoverFill].map(
        (color, index) => (
          <Fill key={index} color={color} radius="xs" className={cn("flex-none", badge)} />
        ),
      )}
    </Fill>
  );
}

function SessionList({
  preview,
  detail,
}: {
  preview: AppearanceWorkbenchPreview;
  detail: boolean;
}) {
  const [active, ...rest] = PREVIEW_SAMPLE.sessions;
  return (
    <Fill
      color={preview.sidebar}
      className={cn("flex min-inline-0 flex-col", detail ? "gap-0.5 p-1.5" : "gap-0.5 p-1")}
    >
      {detail ? (
        <Ink color={preview.muted} className="px-1">
          {t("Sessions")}
        </Ink>
      ) : (
        <Bar color={preview.muted} className="ms-0.5 inline-[40%]" />
      )}
      <Fill
        color={preview.selectionFill}
        radius="sm"
        className={cn(
          "flex min-inline-0 flex-col",
          detail ? "gap-0.5 px-1 py-0.5" : "gap-0.5 p-0.5",
        )}
      >
        {detail ? (
          <>
            <span className="flex min-inline-0 items-center gap-1">
              <Fill
                color={preview.workingColor}
                radius="circle"
                className="inline-[6px] block-[6px] flex-none"
              />
              <Ink color={preview.text}>{active.title}</Ink>
            </span>
            <span className="flex min-inline-0 items-center gap-1">
              <Ink color={preview.muted}>{active.branch}</Ink>
              <Ink color={preview.diffAdded} className="flex-none">
                {active.added}
              </Ink>
              <Ink color={preview.diffRemoved} className="flex-none">
                {active.removed}
              </Ink>
            </span>
          </>
        ) : (
          <span className="flex min-inline-0 items-center gap-0.5">
            <Fill
              color={preview.workingColor}
              radius="circle"
              className="inline-[3px] block-[3px] flex-none"
            />
            <Bar color={preview.text} className="inline-[46%]" />
            <Bar color={preview.diffAdded} className="ms-auto inline-[12%]" />
            <Bar color={preview.diffRemoved} className="inline-[6%]" />
          </span>
        )}
      </Fill>
      {rest.map((session, index) => {
        const row = cn("flex min-inline-0 items-center", detail ? "px-1 py-0.5" : "p-0.5");
        const content = detail ? (
          <Ink color={preview.muted}>{session.title}</Ink>
        ) : (
          <Bar color={preview.muted} className={index === 0 ? "inline-[62%]" : "inline-[48%]"} />
        );
        return preview.stripeFill && index % 2 === 0 ? (
          <Fill key={session.title} color={preview.stripeFill} radius="sm" className={row}>
            {content}
          </Fill>
        ) : (
          <span key={session.title} className={row}>
            {content}
          </span>
        );
      })}
    </Fill>
  );
}

function ChatPane({
  preview,
  detail,
  imageUrl,
}: {
  preview: AppearanceWorkbenchPreview;
  detail: boolean;
  imageUrl: string | null;
}) {
  const column = preview.replySurfaceMode === "column";
  const reply = detail ? (
    <span className="flex min-inline-0 flex-col gap-0.5">
      <Ink color={preview.muted}>{PREVIEW_SAMPLE.assistantHeader}</Ink>
      <Text
        size="caption"
        tone="inherit"
        lines={2}
        className="min-inline-0 text-(color:--wb-ink)"
        style={vars(undefined, preview.bodyInk)}
      >
        {PREVIEW_SAMPLE.assistantReply}
      </Text>
      <span className="flex min-inline-0 items-center gap-1">
        <Fill
          color={preview.hoverFill}
          radius="xs"
          className={cn("flex min-inline-0 px-1", styles.workbenchCode)}
        >
          <Ink color={preview.text}>{PREVIEW_SAMPLE.inlineCode}</Ink>
        </Fill>
        <Fill color={preview.hoverFill} radius="pill" className="flex min-inline-0 px-1.5">
          <Ink color={preview.fileToneColor}>{PREVIEW_SAMPLE.fileChip}</Ink>
        </Fill>
      </span>
    </span>
  ) : (
    <span className="flex min-inline-0 flex-col gap-0.5">
      <Bar color={preview.bodyInk} className="inline-[86%]" />
      <Bar color={preview.bodyInk} className="inline-[64%]" />
      <span className="flex items-center gap-0.5">
        <Bar color={preview.muted} className="inline-[22%]" />
        <Fill color={preview.fileToneColor} radius="pill" className="inline-[20%] block-[4px]" />
      </span>
    </span>
  );
  return (
    <span className="relative flex min-inline-0 min-block-0 overflow-hidden">
      {preview.gradientCss ? (
        <Fill color={preview.gradientCss} className="pointer-events-none absolute inset-0" />
      ) : null}
      {imageUrl ? (
        <>
          <img
            src={imageUrl}
            alt=""
            draggable={false}
            className={cn(
              "pointer-events-none absolute inset-0 size-full object-cover",
              styles.workbenchImage,
            )}
            style={
              {
                "--wb-image-opacity": preview.imageOpacity,
                "--wb-image-blur": `${preview.imageBlurPx * (detail ? 0.5 : 0.25)}px`,
              } as CSSProperties
            }
          />
          {preview.imageVeil ? (
            <Fill
              color={preview.canvas}
              className="pointer-events-none absolute inset-0 opacity-20"
            />
          ) : null}
        </>
      ) : null}
      {preview.liveTintCss ? (
        <Fill color={preview.liveTintCss} className="pointer-events-none absolute inset-0" />
      ) : null}
      <Fill
        color={column ? preview.replySurfaceBg : "transparent"}
        className={cn(
          "relative mx-auto flex inline-full min-inline-0 flex-col justify-between",
          detail ? "max-inline-[92%] gap-1.5 p-2" : "max-inline-[94%] gap-1 p-1",
        )}
      >
        <span className="flex min-inline-0 flex-col gap-1">
          <Fill
            color={preview.userBubbleBg}
            radius="sm"
            className={cn(
              "flex min-inline-0 self-end",
              detail ? "max-inline-[78%] px-2 py-1" : "inline-[52%] px-1 py-0.5",
            )}
          >
            {detail ? (
              <Ink color={preview.text}>{PREVIEW_SAMPLE.userMessage}</Ink>
            ) : (
              <Bar color={preview.text} className="inline-[80%]" />
            )}
          </Fill>
          {preview.replySurfaceMode === "reply" ? (
            <Fill
              color={preview.replySurfaceBg}
              radius="sm"
              className={cn("flex min-inline-0", detail ? "px-2 py-1" : "p-1")}
            >
              {reply}
            </Fill>
          ) : (
            <span className={cn("flex min-inline-0", detail ? "px-2 py-1" : "p-1")}>{reply}</span>
          )}
        </span>
        <Fill
          color={preview.card}
          radius="sm"
          className={cn(
            "flex min-inline-0 items-center justify-between",
            detail ? "gap-2 py-1 ps-2 pe-1" : "gap-1 p-0.5 ps-1",
          )}
        >
          {detail ? (
            <Ink color={preview.muted}>{PREVIEW_SAMPLE.composerPlaceholder}</Ink>
          ) : (
            <Bar color={preview.muted} className="inline-[40%]" />
          )}
          <Fill
            color={preview.accent}
            radius="circle"
            className={cn(
              "flex flex-none items-center justify-center text-(color:--wb-ink)",
              detail ? "inline-[16px] block-[16px]" : "inline-[6px] block-[6px]",
            )}
          >
            {detail ? (
              <span
                className="flex text-(color:--wb-ink)"
                style={vars(undefined, preview.accentText)}
              >
                <ArrowUp className="icon-xs" aria-hidden="true" />
              </span>
            ) : null}
          </Fill>
        </Fill>
      </Fill>
    </span>
  );
}

/**
 * Static three-pane Bycoda workbench drawn from a shared appearance: top bar, project rail,
 * session list and the chat pane with its background layers, messages and composer. Colours come
 * from `appearanceWorkbenchPreview` in `@bycoda/account-contracts`, so the account portal draws
 * the same picture. Every fill is a `Surface` `user-color` region; the image is a real `<img>`.
 */
export function AppearanceMiniature({
  payload,
  scheme,
  variant = "card",
  imageUrl = null,
  showSwatches = false,
  className,
}: AppearanceMiniatureProps) {
  const resolvedScheme: "light" | "dark" =
    scheme ?? (payload.scheme === "system" ? (isLightScheme() ? "light" : "dark") : payload.scheme);
  const preview = appearanceWorkbenchPreview(payload, resolvedScheme);
  const detail = variant === "detail";
  const fonts = {
    ...(preview.interfaceFontFamily ? { "--wb-font": preview.interfaceFontFamily } : {}),
    ...(preview.codeFontFamily ? { "--wb-code-font": preview.codeFontFamily } : {}),
  };

  return (
    <div
      {...surfaceAttributes(
        { variant: "user-color" },
        cn(
          "relative grid inline-full block-full min-inline-0 min-block-0 grid-rows-[auto_minmax(0,1fr)] overflow-hidden",
          styles.workbench,
          className,
        ),
      )}
      style={{ ...vars(preview.canvas), ...fonts } as CSSProperties}
      aria-hidden="true"
    >
      <TopBar preview={preview} detail={detail} swatches={showSwatches} />
      <div
        className={cn(
          "grid min-inline-0 min-block-0",
          detail
            ? "grid-cols-[22px_minmax(0,30%)_minmax(0,1fr)]"
            : "grid-cols-[9px_minmax(0,28%)_minmax(0,1fr)]",
        )}
      >
        <ProjectRail preview={preview} detail={detail} />
        <SessionList preview={preview} detail={detail} />
        <ChatPane preview={preview} detail={detail} imageUrl={imageUrl} />
      </div>
    </div>
  );
}
