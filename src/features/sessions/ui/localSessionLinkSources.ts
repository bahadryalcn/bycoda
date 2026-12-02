import type { Element, Root } from "hast";
import { parseLocalSessionLink } from "../model/localSessionReference";
import { parseMessageLink } from "../../../shared/model/integrationLinks";

const heldLinks = new WeakMap<Element, string>();

export function isLocalSessionLinkAddress(href: string): boolean {
  return /^(?:bycoda:|https?:\/\/link\.bycoda\.codes\/session(?:[/?#]|$))/i.test(href);
}

function eachLink(node: Root | Element, visit: (link: Element) => void) {
  for (const child of node.children) {
    if (child.type !== "element") continue;
    if (child.tagName === "a") visit(child);
    eachLink(child, visit);
  }
}

/** Runs after sanitizing. Harden sees only its ordinary safe placeholder URL. */
export function rehypeHoldLocalSessionLinks() {
  return (tree: Root) =>
    eachLink(tree, (link) => {
      const href = link.properties.href;
      if (typeof href !== "string" || !isLocalSessionLinkAddress(href)) return;
      if (!parseLocalSessionLink(href) && !parseMessageLink(href)) {
        delete link.properties.href;
        return;
      }
      heldLinks.set(link, href);
      link.properties.href = "/";
    });
}

export function rehypeRestoreLocalSessionLinks() {
  return (tree: Root) =>
    eachLink(tree, (link) => {
      const href = heldLinks.get(link);
      if (href === undefined) return;
      heldLinks.delete(link);
      link.properties.href = href;
      delete link.properties.target;
      delete link.properties.rel;
    });
}
