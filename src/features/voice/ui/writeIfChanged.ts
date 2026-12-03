/**
 * DOM writes for the voice paint loops. Writing an SVG attribute repaints its element even when
 * the value is the same, and most of a quiet visual does not change between two paints.
 */
export function setAttributeIfChanged(
  element: Element | null | undefined,
  name: string,
  value: string,
) {
  if (element && element.getAttribute(name) !== value) element.setAttribute(name, value);
}

export function setStyleIfChanged(
  element: ElementCSSInlineStyle | null | undefined,
  property: "opacity" | "transform",
  value: string,
) {
  if (element && element.style[property] !== value) element.style[property] = value;
}

export function setDataIfChanged(element: HTMLElement, name: string, value: string) {
  if (element.dataset[name] !== value) element.dataset[name] = value;
}
