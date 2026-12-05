import { createContext, useContext, type ComponentPropsWithRef, type ReactNode } from "react";
import { IS_MAC } from "../../platform/tauri/platform";
import styles from "./PaneHeader.module.css";
import { Heading } from "./Heading";

/**
 * True below a window title bar that spans the window and already holds the macOS window
 * buttons: headers in that subtree reserve no traffic-light inset.
 * @group layout
 * @use Provide `true` once, around everything below a title bar that spans the window.
 * @avoid Reading it to place window chrome by hand: PaneHeader `chromeInset` and WindowChromeInset already do.
 */
export const WindowTitleBarAbove = createContext(false);

export type WindowChromeInsetProps = {
  /** Reserve the space only when this is true (e.g. `!besideRail`). Default true. */
  active?: boolean;
  /** `traffic-lights` (78px, `--ui-window-chrome-inset`) beside the macOS window buttons;
   *  `compact` (16px) where a compact rail already holds them. */
  size?: "traffic-lights" | "compact";
  className?: string;
};

/**
 * The space a header row leaves for the macOS traffic lights. Renders nothing on other
 * platforms, so it replaces `{IS_MAC ? <div className="w-[78px] shrink-0" /> : null}`.
 * @group layout
 * @use Leave room for the macOS window buttons at the start of a custom header row (PaneHeader does it via `chromeInset`).
 * @avoid Fixed-width spacers like w-[78px]. Inside PaneHeader: pass `chromeInset`.
 *
 * @example
 * <div className="flex items-center" data-tauri-drag-region="deep">
 *   <WindowChromeInset active={!besideRail} />
 *   …
 * </div>
 */
export function WindowChromeInset({
  active = true,
  size = "traffic-lights",
  className,
}: WindowChromeInsetProps) {
  const titleBarAbove = useContext(WindowTitleBarAbove);
  if (!IS_MAC || !active || titleBarAbove) return null;
  return (
    <span
      aria-hidden="true"
      data-window-chrome-inset={size}
      className={[styles.chromeInset, className].filter(Boolean).join(" ")}
    />
  );
}

export type PaneHeaderProps = Omit<ComponentPropsWithRef<"div">, "title"> & {
  /** The pane's name. Plain text truncates with an ellipsis; a node (picker, breadcrumb) is placed as is. */
  title?: ReactNode;
  /** Element for the title. Default `h2`; use `div` when the pane already has a heading. */
  titleAs?: "h2" | "h3" | "div";
  titleId?: string;
  /** Before the title: back/navigation controls. */
  leading?: ReactNode;
  /** Glyph before the title, drawn in secondary ink at the small icon size. */
  icon?: ReactNode;
  /** Secondary text after the title (count, branch, path). */
  meta?: ReactNode;
  /** Trailing actions: ghost icon Buttons, overflow menu. */
  actions?: ReactNode;
  /** One short primary action (a labelled or icon Button). It stays visible at every width, before `actions`. */
  primaryAction?: ReactNode;
  /** Overflow menu trigger holding the same secondary `actions`. Shown only in a narrow header, where `actions` are hidden. Without it `actions` never hide. */
  overflow?: ReactNode;
  /** After the actions, flush to the end: window controls on Windows/Linux. */
  trailing?: ReactNode;
  /** Reserve the macOS traffic-light space at the start (no-op elsewhere). */
  chromeInset?: boolean | "compact";
  /** Make the row a window drag region (`data-tauri-drag-region`). `true` = `"deep"`
   *  (children drag too); control slots are always excluded. */
  dragRegion?: boolean | "deep" | "self";
  /** Optional second band under the title row: a 24px tab strip (`Tabs`/`TabList`). Together with the title row, at most two bands above the content. */
  tabs?: ReactNode;
  /** Bottom hairline (`--ui-pane-border`). Default true. */
  bordered?: boolean;
  /** Tighten leading inset when the title is a padded interactive control (e.g. a switcher button). */
  compactStart?: boolean;
  /** Let the actions group shrink below its content width (default: fixed), for a header whose actions wrap. */
  shrinkActions?: boolean;
  /** `div` (default) or `header`. A `header` outside a section reads as a page banner. */
  as?: "div" | "header";
};

/**
 * Title row of a pane or tool view: slots leading, icon, title, meta, children (tabs/search), actions, trailing.
 * Pane header contract: one 40px row (`--ui-pane-header-height`, density-aware, same as the title bar), body-size title, at most 4 actions (more go into an overflow menu), optional 24px tab strip (`tabs`, `--ui-pane-tabs-height`) as the only second band.
 * The title shrinks and truncates first. In a narrow header `primaryAction` stays and `actions` give way to the `overflow` menu.
 * Only a header with `overflow` measures its own width (a size container); it then needs a width from its parent, not from its content.
 * Owns height (`--ui-pane-header-height`), bottom hairline, and optional window drag region plus macOS traffic-light inset.
 * Heading levels: PaneHeader = pane title row; PanelHeader = dialog/sheet/popover header (a different pattern, not merged); SectionLabel = caption over a group inside either.
 * @group layout
 * @use The top bar of a view, side pane or tool panel, including a window title bar.
 * @avoid Dialog, sheet or popover header: PanelHeader. Group caption in content: SectionLabel. Tabs alone: Tabs.
 *
 * @example
 * <PaneHeader
 *   chromeInset={!besideRail}
 *   dragRegion
 *   leading={<OverlayNav onBack={onClose} />}
 *   icon={<Inbox />}
 *   title={t("Inbox")}
 *   meta={t("{p0} unread", { p0: unread })}
 *   actions={<Button variant="ghost" iconOnly label={t("Refresh")} …><RefreshCw /></Button>}
 *   trailing={IS_MAC ? null : <WindowControls />}
 * />
 */
export function PaneHeader({
  title,
  titleAs = "h2",
  titleId,
  leading,
  icon,
  meta,
  actions,
  primaryAction,
  overflow,
  trailing,
  tabs,
  chromeInset = false,
  dragRegion = false,
  bordered = true,
  compactStart = false,
  shrinkActions = false,
  as: Root = "div",
  className,
  children,
  ...props
}: PaneHeaderProps) {
  const drag = dragRegion === true ? "deep" : dragRegion === "self" ? "" : dragRegion || undefined;
  const noDrag = drag !== undefined ? "false" : undefined;
  const titleBarAbove = useContext(WindowTitleBarAbove);
  const inset = chromeInset !== false && IS_MAC && !titleBarAbove;
  const row = (
    <Root
      {...props}
      data-tauri-drag-region={drag}
      data-drag-region={drag !== undefined || undefined}
      data-bordered={bordered || undefined}
      data-compact-start={compactStart || undefined}
      data-chrome-inset={inset || undefined}
      data-pane-header-collapsible={overflow != null || undefined}
      className={[styles.header, className].filter(Boolean).join(" ")}
    >
      {chromeInset !== false ? (
        <WindowChromeInset size={chromeInset === "compact" ? "compact" : "traffic-lights"} />
      ) : null}
      {leading != null ? (
        <div className={styles.leading} data-tauri-drag-region={noDrag}>
          {leading}
        </div>
      ) : null}
      {title != null || icon != null || meta != null ? (
        <div className={styles.heading} data-pane-header-heading>
          {icon != null ? (
            <span className={styles.icon} aria-hidden="true">
              {icon}
            </span>
          ) : null}
          {title != null ? (
            <Heading as={titleAs} size="section" id={titleId} truncate className={styles.title}>
              {title}
            </Heading>
          ) : null}
          {meta != null ? <span className={styles.meta}>{meta}</span> : null}
        </div>
      ) : null}
      {children != null ? (
        <div className={styles.body} data-pane-header-body>
          {children}
        </div>
      ) : null}
      {actions != null || primaryAction != null || overflow != null ? (
        <div
          className={styles.actions}
          data-pane-header-actions
          data-shrink={shrinkActions || undefined}
          data-tauri-drag-region={noDrag}
        >
          {primaryAction}
          {actions != null && overflow != null ? (
            <div className={styles.secondary} data-pane-header-secondary>
              {actions}
            </div>
          ) : (
            actions
          )}
          {overflow != null ? (
            <div className={styles.overflow} data-pane-header-overflow>
              {overflow}
            </div>
          ) : null}
        </div>
      ) : null}
      {trailing != null ? (
        <div className={styles.trailing} data-tauri-drag-region={noDrag}>
          {trailing}
        </div>
      ) : null}
    </Root>
  );
  if (tabs == null) return row;
  return (
    <div className={styles.root}>
      {row}
      <div className={styles.tabs} data-bordered={bordered || undefined} data-pane-header-tabs>
        {tabs}
      </div>
    </div>
  );
}
