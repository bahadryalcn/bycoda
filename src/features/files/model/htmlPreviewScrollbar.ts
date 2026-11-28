/** The app's scrollbar tokens, resolved to concrete values for a separate document. */
export type HtmlPreviewScrollbarTheme = {
  size: string;
  thumb: string;
  thumbHover: string;
  thumbActive: string;
  /** The resting thumb is visible without hover (Appearance > Interface "Always"). */
  always: boolean;
};

/** The sandboxed preview cannot inherit app CSS; macOS keeps its native overlay bars. */
export function readHtmlPreviewScrollbarTheme(root: HTMLElement): HtmlPreviewScrollbarTheme | null {
  if (root.classList.contains("is-mac")) return null;
  const style = getComputedStyle(root);
  const read = (name: string) => style.getPropertyValue(name).trim();
  const theme = {
    size: read("--ui-scrollbar-size"),
    thumb: read("--ui-scrollbar-thumb"),
    thumbHover: read("--ui-scrollbar-thumb-hover"),
    thumbActive: read("--ui-scrollbar-thumb-active"),
    always: root.dataset.scrollbarVisibility === "always",
  };
  return theme.size && theme.thumb ? theme : null;
}

/** Inserted first, so a page's own scrollbar rules still win. */
export function withHtmlPreviewScrollbar(
  source: string,
  theme: HtmlPreviewScrollbarTheme | null,
): string {
  if (!theme) return source;
  // Token values come from computed styles; drop anything that could close the tag.
  const value = (text: string) => text.replace(/[<>{};]/g, "");
  const rest = theme.always ? "::-webkit-scrollbar-thumb" : ":hover::-webkit-scrollbar-thumb";
  const css = [
    `::-webkit-scrollbar{width:${value(theme.size)};height:${value(theme.size)}}`,
    "::-webkit-scrollbar-track,::-webkit-scrollbar-corner{background:transparent}",
    "::-webkit-scrollbar-thumb{background:transparent;border-radius:9999px}",
    `${rest},:focus-within::-webkit-scrollbar-thumb{background:${value(theme.thumb)}}`,
    `::-webkit-scrollbar-thumb:hover{background:${value(theme.thumbHover || theme.thumb)}}`,
    `::-webkit-scrollbar-thumb:active{background:${value(theme.thumbActive || theme.thumb)}}`,
  ].join("");
  const doctype = /^\s*<!doctype[^>]*>/i.exec(source);
  const offset = doctype?.[0].length ?? 0;
  return `${source.slice(0, offset)}<style data-bycoda-scrollbar>${css}</style>${source.slice(offset)}`;
}
