import { INLINE_VISUAL_THEME_TOKENS } from "../../src/features/sessions/model/inlineVisual";
import { readHostFile } from "../workspaces/workspace";

// Only transport semantic literals. Never copy selectors, imports, URLs or scripts from a workspace.
function token(name: string, value: string) {
  if (name === "--radius") return /^(?:0|[\d.]+(?:rem|px))$/.test(value) ? value : undefined;
  if (name === "--font-sans" || name === "--font-mono") {
    const stack = value.replace(
      /^var\(--font-([a-z0-9-]+)\),/i,
      (_, family: string) => `"${family.replaceAll("-", " ")}",`,
    );
    return /^[-\w ,"']+$/.test(stack) ? stack : undefined;
  }
  if (/^[\d.]+\s+[\d.]+%\s+[\d.]+%$/.test(value)) return `hsl(${value})`;
  if (/^(?:#[\da-f]{3,8}|(?:rgba?|hsla?|oklch|oklab)\([-+\d.,% /]+\))$/i.test(value)) return value;
}

function projectTokens(source: string) {
  const base = new Map<string, string>();
  const dark = new Map<string, string>();
  const css = source.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const [, selector, block] of css.matchAll(
    /(?:^|(?<=[{}]))\s*(:root|\.dark|@theme(?:\s+inline)?)\s*\{([^{}]*)\}/g,
  )) {
    const target = selector === ".dark" ? dark : base;
    for (const declaration of block.split(";")) {
      const [name, raw] = declaration.split(":").map((part) => part.trim());
      if (!raw || raw.length > 160 || !Object.hasOwn(INLINE_VISUAL_THEME_TOKENS, name)) continue;
      const value = token(name, raw);
      if (value) target.set(name, value);
    }
  }
  if (!base.has("--background") || !base.has("--foreground")) return "";
  return Array.from(base, ([name, value]) => {
    const night = dark.get(name);
    return `${name}:${night && !name.startsWith("--font-") && name !== "--radius" ? `light-dark(${value},${night})` : value}`;
  }).join(";");
}

const entries = [
  "app/globals.css",
  "src/app/globals.css",
  "src/index.css",
  "src/globals.css",
  "globals.css",
];

async function workspaceTokens(root: string) {
  for (const prefix of ["", "apps/web/"]) {
    for (const path of entries) {
      const css = await readHostFile(root, prefix + path, 512 * 1024).catch(() => "");
      const tokens = projectTokens(css);
      if (tokens) return tokens;
    }
  }
  return "";
}

export async function withProjectUi(root: string, html: string) {
  if (!/<(?:input|select|textarea)\b|<(?:body|html)\b[^>]*\sdata-project-ui\b/i.test(html))
    return html;
  const tokens = await workspaceTokens(root);
  // The page keeps the conversation's ground; only a mocked .screen stands on the project's.
  const style = `<style data-project-ui>
:root{${tokens}}
body{font:14px/1.5 var(--font-sans)}
:where(*, *::before, *::after){box-sizing:border-box}
:where(.screen){background:var(--background);color:var(--foreground);border:1px solid var(--border);border-radius:calc(var(--radius)*1.5);padding:1rem;overflow:hidden}
:where(.card){background:var(--card);color:var(--card-foreground);border:1px solid var(--border);border-radius:var(--radius);padding:1rem}
:where(input:not([type=checkbox],[type=radio],[type=range]),select,textarea,button){font:inherit;color:inherit;background:var(--background);border:1px solid var(--border);border-radius:calc(var(--radius)*.65);padding:.5rem .75rem;max-width:100%}
:where(button){cursor:pointer;font-weight:500}
:where(button.primary){background:var(--primary);color:var(--primary-foreground);border-color:transparent}
:where(label,small,.muted){font-size:13px;color:var(--muted-foreground)}
:where(:focus-visible){outline:2px solid var(--ring);outline-offset:2px}
</style>`;
  return html.replace(
    /^(\s*(?:<!doctype[^>]*>\s*)?(?:<html\b[^>]*>\s*)?(?:<head\b[^>]*>)?)/i,
    (start) => start + style,
  );
}
