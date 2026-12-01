const PROPERTIES = [
  "box-sizing",
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "font-variant",
  "line-height",
  "letter-spacing",
  "word-spacing",
  "text-indent",
  "text-align",
  "text-transform",
  "direction",
  "writing-mode",
  "tab-size",
  "white-space",
  "overflow-wrap",
  "word-break",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "border-top-width",
  "border-right-width",
  "border-bottom-width",
  "border-left-width",
];

/** Makes `mirror` wrap the same text exactly like the textarea. */
export function copyTextareaTextStyle(styles: CSSStyleDeclaration, mirror: HTMLElement) {
  for (const property of PROPERTIES)
    mirror.style.setProperty(property, styles.getPropertyValue(property));
}
