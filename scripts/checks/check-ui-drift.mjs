/**
 * UI drift ratchet: regex rules over app/feature source and the feature parts of the shared
 * stylesheets. Existing findings are counted per (file, rule) in ui-drift-baseline.json; only
 * counts above the baseline fail, so debt stays visible without blocking unrelated work.
 *
 *   node scripts/checks/check-ui-drift.mjs                    fail on new findings (whole tree)
 *   node scripts/checks/check-ui-drift.mjs --files a.tsx b.css   limit the comparison to files
 *   node scripts/checks/check-ui-drift.mjs --update-baseline  rewrite the baseline from the tree
 *   node scripts/checks/check-ui-drift.mjs --ratchet          lower baseline buckets only (never raises)
 *   node scripts/checks/check-ui-drift.mjs --report           totals per rule and feature folder
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  cssSelectorRules,
  paneEdgeErased,
  scanViewGuards,
  selectsSharedModuleSlot,
  sharedModuleSlots,
  transcriptBaseInk,
} from "./ui-drift-view-guards.mjs";
import {
  appearanceRuleOfDeclaration,
  appearanceRules,
  classTokenAt,
  controlSizeClass,
  end,
  focusRuleOfDeclaration,
  isBespokePart,
  isBespokeSurface,
  restylesSharedSlot,
  scanAppearanceTsx,
  scanPaletteReferences,
  sizedControls,
  tw,
  variantChars,
} from "./ui-drift-appearance.mjs";

// The UI catalog (JSDoc on shared/ui exports) drives the raw-tag, deprecated-import and modal rules.
// Loaded defensively: a missing module or an unreadable catalog means "no catalog rules".
const catalogModule = await import("./ui-catalog.mjs").catch(() => null);

const defaultRoot = fileURLToPath(new URL("../../", import.meta.url));
export const baselineFile = "scripts/checks/ui-drift-baseline.json";
const productScope = "CSS and TSX in src/app and src/features (excluding tests)";
const productViewScope = "TSX in src/app and src/features (excluding tests)";
const viewScope = "TSX in src/app, src/features, src/shared (excluding tests)";
export const ruleScopes = {
  "segmented-options": viewScope,
  "inline-help-text": viewScope,
  "disabled-without-reason": "TSX in src/app and src/features (excluding tests)",
  "row-text-badge": "TSX in src/app and src/features (excluding tests)",
  "physical-direction-utility": "TSX in src/features (excluding tests)",
  "arbitrary-ui-token-override":
    "TSX in src/app and src/features; deprecated aliases also in CSS there and in TS/TSX outside src/shared/ui (excluding tests)",
  "aria-label-without-role": "TSX in src/app and src/features (excluding tests)",
  "duplicate-feedback-channel": viewScope,
  "redundant-error-details": productViewScope,
  "manual-error-surface": productViewScope,
  "manual-error-truncation": "TS and TSX in src/app and src/features (excluding tests)",
  "button-manual-pending": "TSX in src/app and src/features (excluding tests)",
  "nested-card": "TSX in src/app, src/features, src/shared (excluding tests)",
  "hover-only-reveal": "TSX in src/features, src/shared (excluding tests)",
  "nested-surface": "TSX in src/app, src/features, src/shared (excluding tests)",
  "tooltip-repeats-label": viewScope,
  "shared-internal-selector":
    "CSS in src/app and src/features, including CSS-module and locally imported global classes applied to shared UI slots (excluding tests)",
  "spacing-step": productScope,
  "arbitrary-spacing": productScope,
  "radius-size": `${productScope}; radius literals in src/shared/ui/arc CSS`,
  "inline-style-layout": "TSX in src/app and src/features (excluding tests)",
  "theme-palette-literal": "CSS, TS and TSX in src/app and src/features (excluding tests)",
  "feature-typography": productScope,
  "focus-outline-removed": productScope,
  typography: "CSS in src/shared/ui/arc",
  "transcript-assistant-surface": "TSX in src/features/sessions/ui (excluding tests)",
  "transcript-reply-fill": "TSX in src/features/sessions/ui (excluding tests)",
  "endless-animation-cost": "every CSS file in src (excluding tests)",
  "root-has-selector": "every CSS file in src (excluding tests)",
  "rail-section-caption": "TSX in src/app/shell and src/features (excluding tests)",
  "shell-chrome-icon-size":
    "src/app/shell/SidebarTools.tsx, SidebarAccountFooter.tsx and TitleBar.tsx",
  "settings-row-saving-feedback": "TSX in src/features (excluding tests)",
};

export const rules = {
  "inline-help-text":
    "settings label repeated as description or optional caption beside a field (use the info slot or InfoPopover for distinct optional help)",
  "disabled-without-reason":
    "disabled shared action lacks an explanation (use disabledReason or associate its visible explanation)",
  "row-text-badge":
    "text tag in a list row (use an accessible icon and disclose optional details on demand)",
  "physical-direction-utility":
    "physical left or right utility in feature UI (use logical start/end utilities)",
  "arbitrary-ui-token-override":
    'a className overrides a shared --ui-* token (use the shared variant or define a semantic role), or code uses a deprecated alias (--ui-font-micro, text-ui-micro and Text size="micro" -> caption: --ui-font-caption, text-ui-caption, size="caption"; --ui-control-radius, --control-radius and --radius-control outside src/shared/ui/arc -> --ui-radius-control)',
  "aria-label-without-role":
    "aria-label on a div without a semantic role (use a named semantic element or associate the label with its intended control)",
  "duplicate-feedback-channel":
    "one operation, pending action, or disabled control repeats the same status across feedback channels (keep one visible owner: never spin two buttons for the same loading flag, nest a Spinner inside a loading Button/InlineAction, or pair a loading Button with a sibling running StatusBadge/StatusText/Badge/LiveText/LoadingText)",
  "redundant-error-details":
    'ErrorDetails repeats text already used as its title or as errorHeadline in the same view. Use <ErrorNotice variant="..." detail={...} /> to apply resolveErrorPresentation.',
  "manual-error-surface":
    'A danger Alert, error NoticeCard or error TranscriptNotice passes ErrorDetails in a prop. Use <ErrorNotice variant="banner" detail={...} /> for a strip or <ErrorNotice variant="card" detail={...} /> for a card.',
  "manual-error-truncation":
    "Feature code truncates error text with truncateGraphemes. Pass the full text to ErrorNotice or resolveErrorPresentation to choose truncation and disclosure.",
  "button-manual-pending":
    "Button shows its pending state by hand (use loading with loadingLabel instead of a label swap, and startIcon instead of an icon child)",
  "nested-card":
    "card Surface or surfaceAttributes({ variant: card }) nested lexically inside another card (use page or inset)",
  "hover-only-reveal":
    "opacity-0/invisible revealed on hover without a matching keyboard reveal in the same className (add focus-within/focus-visible/group-focus-within)",
  "nested-surface":
    "settings Group nested in a Group or card Surface, or a card Surface inside a Group (a Group is already a framed card; flatten to rows or use one container)",
  "tooltip-repeats-label":
    "tooltip repeats its visible trigger label or accessible name (remove the repeated hint; keep shortcuts, reasons and details in Tooltip, or use OverflowTooltip to recover clipped text)",
  "undefined-var": "var(--x) / Tailwind (--x) with no definition in src CSS or inline style",
  "arc-var-outside-arc":
    "Arc-only variable (.bycoda-arc block in arc.css) used outside an Arc root",
  typography: "literal px/rem font-size in Arc CSS (use the shared typography scale)",
  "radius-size":
    "literal radius or private size (use a shared component size or a semantic radius token)",
  "shared-internal-selector":
    "feature CSS selects shared UI internals or restyles a shared control through a locally imported stylesheet (use a public prop or variant, or change the shared owner)",
  "pane-edge-erased":
    "CSS that sets border, border-width or border-color to 0/none/hidden/transparent on a workbench pane root (.bycoda-sidebar, .bycoda-project-rail, .sidebar-pane, .body-glass, [data-side-pane], [data-surface-frame=pane]); the 1px edge between panes is owned by --ui-pane-border, so drop the frame through the Surface edge prop instead",
  "specificity-doubling":
    "doubled class selector (.x.x) used to win the cascade; fix the source order or the owning rule instead",
  "transcript-base-ink":
    "transcript text color taken from var(--color-content) (or a color-mix of it), or a --transcript-ink-* / --transcript-surface-* token defined outside transcript-surface.css; use a --transcript-ink-* role (body, chrome, chrome-active, emphasis) so the reading surface owns its ink, and define the roles only in transcript-surface.css",
  "transcript-assistant-surface":
    'assistant reading surface marked with data-chat-message-surface="assistant"; mark it with data-transcript-reply (the user bubble keeps data-chat-message-surface="user")',
  "transcript-reply-fill":
    "background fill or backdrop filter on a transcript element that is not the data-transcript-reply surface; the reply surface owns the fill, so the chrome around it stays transparent",
  "icon-size-class": "size-3/3.5/4/5 on a shared icon component (use icon-* sizes)",
  "rail-section-caption":
    'rail section header on caption type: SectionLabel variant="rail" or RailSectionHeader with size="caption", or caption Text inside a data-rail-section-header row (rail headers use size="secondary", 14px, like All sessions, Standalone chats, Projects, Pinned and Crews)',
  "shell-chrome-icon-size":
    "undersized shell chrome icon in SidebarTools, SidebarAccountFooter or TitleBar: icon-xs/size-3/size-3.5 on an icon, or icon-sm on the icon of an icon-only Button/IconButton (chrome icons are icon-md, 16px, strokeWidth 1.5)",
  "settings-row-saving-feedback":
    "Settings Row renders Saving/loading feedback in unsavedNote or feedback (inserts a second line and shifts rows below; place the spinner/Saving indicator inline beside the row control instead)",
  "icon-numeric-size": "numeric size={n} prop",
  "icon-stroke-width": "strokeWidth other than 1.5 or 2",
  "lucide-import": "direct lucide-react import outside src/shared/ui/icons.tsx",
  "loading-motion":
    "hand-written animate-spin/pulse/shimmer loading (use Spinner, LoadingText or Skeleton)",
  layer:
    "literal layer: z-[n], z-10..50, CSS z-index > 10 (use LAYER from shared/lib/layers.ts or var(--layer-*))",
  "color-base-hue":
    "raw base hue var in feature CSS (var(--color-accent…)); the text|bg|border-danger… utilities are semantic and allowed",
  "color-base-opacity": "opacity-modified base token (bg-background-base/45, border-stroke/60…)",
  "native-title":
    "native title hint (remove repeated copy; use Tooltip for a shortcut, reason or detail, or OverflowTooltip to recover clipped text)",
  "role-alert-text": "<p role=alert> / <span role=alert> (use the shared inline error)",
  "role-alert-container": "<div>/<small>/<li>/<section> role=alert (use the shared inline error)",
  "role-status-banner":
    'role="status" on a component or tone-styled native container (a hand-built banner: use Alert, InlineMessage, Toast or FailureState)',
  "portal-outside-shared":
    "floating surface outside canonical shared overlay owners (use Popover, Modal, Sheet or Tooltip)",
  "ui-wrapper-import":
    "primitive/internal import bypasses shared wrappers (use src/shared/ui/Select, DropdownMenu, Popover, Modal or Tooltip)",
  "component-metadata":
    "shared component needs @group and @use JSDoc (select its owner in the shared catalog)",
  "component-family-choice":
    "@avoid or @replaces must name a sibling in @group (use the named shared owner)",
  "segmented-options":
    "SegmentedControl takes up to four fixed options; use Select for longer or data-driven lists.",
  "component-orphan":
    "no product importer (remove component or add a reasoned runtime-entry exception in orphanAllowlist)",
  "popover-menu": "Popover with role=menu/listbox (use DropdownMenu/picker)",
  "hover-bg": "hover:bg-* recipe in TSX (use shared interaction states)",
  "disabled-opacity": "opacity-30..60 used as the disabled state",
  "fixed-control-size":
    "height, min-height, square size or padding set on a shared control by class, or height/min-height on a button/input/select/textarea/[role=button] selector (use the control's size prop)",
  "motion-literal":
    "literal cubic-bezier( or Nms transition/animation outside :root tokens (use var(--motion-duration-*) / var(--motion-ease-*))",
  // Component-usage conventions (docs/reference/ui-components.md, code-invariants.md).
  "raw-native-control":
    "raw <button>/<input>/<select>/<textarea> outside src/shared/ui (use Button, TextField, TextareaField, Select/SearchableSelect, Checkbox; ProgressBar for meters, Tabs/SegmentedControl for choices)",
  "raw-anchor":
    "raw <a href> in feature code (use Link for a real anchor in prose or a chip, Button variant=link for an action, openExternal() from code)",
  "target-blank":
    'target="_blank" (the desktop webview does not route it; use openExternal() from src/platform/tauri/openExternal.ts)',
  "native-date-input":
    'type="date|time|datetime-local" on inputs or field components (use TimePicker, DatePicker, DateTimePicker, DateRangePicker or DateTimeRangePicker from src/shared/ui)',
  "alert-role-prop": "role= passed to <Alert> (Alert sets alert/status from its tone)",
  "raw-aria-live":
    "aria-live= in feature code (use InlineMessage live=, LoadingText, Toast or Alert)",
  "loader-icon-spinner":
    "Loader/Loader2/LoaderCircle icon used as a spinner (use Spinner from src/shared/ui)",
  "font-weight":
    "font-bold or CSS font-weight above 600 (the type scale uses 400, 500 and 600 only)",
  "theme-palette-literal":
    "literal palette paint in feature code (use a semantic --ui-* or --color-* CSS role or a semantic themePalette role)",
  "arbitrary-spacing":
    "arbitrary fixed spacing or inset in a utility (use the spacing scale or a semantic --ui-space-* token)",
  "inline-style-layout":
    "literal fixed layout in an inline style (use a semantic spacing token or a responsive layout class)",
  "focus-outline-removed":
    "feature code removes the focus outline or paints a shared control on pointer focus (use the shared focus-visible and input-modality contract)",
  "untranslated-jsx-text": "English sentence as raw JSX text (wrap user-visible copy in t())",
  "untranslated-prop":
    "English sentence as a literal label/placeholder/tooltip/aria-label prop (wrap in t())",
  "deprecated-import":
    "named import of a shared/ui export whose catalog status is deprecated (use its @instead)",
  "modal-padded-child":
    '<Modal>/<Sheet> without padding="none" or scroll="none" whose first child adds its own padding, or <Modal minimalHeader> without padding="none" (use a standard header or own the chrome and --modal-close-clearance with padding="none")',
  "feedback-action-slot":
    "JSX element or Button passed to action/actions of Alert, InlineMessage, InlineError, Toast, EmptyState or FailureState (pass a structured { label, onClick } object; `extra` is the escape)",
  "native-message-dialog":
    "message()/ask()/confirm() from @tauri-apps/plugin-dialog or window.alert() in feature/app code (use ConfirmDialog, Alert or Toast; allowlist: updater install/restart failures, app lifecycle, editor close)",
  "hand-rolled-disclosure":
    "element with aria-expanded wrapping a Chevron icon (use Disclosure from src/shared/ui)",
  // Rendering cost, measured in the installed app (docs/reference/DESIGN.md, "Keep motion cheap").
  "endless-animation-cost":
    "endless (infinite) animation whose keyframes animate a property other than transform or opacity; the compositor cannot run it, so it restyles on every display refresh whatever its steps() (animate transform or opacity of an HTML box, or drive the change from a timer)",
  "root-has-selector":
    ":has() anchored on html, :root or body; each insertion a :has() argument names then restyles the whole document (set a state attribute on the root from the component that owns the state)",
  // Appearance ownership: feature code places things, shared components decide how they look.
  ...appearanceRules,
};

// Canonical shared overlay owners: anchored popups, dialog/media/sheet layers,
// toast stacks and OS windows. Legacy self-positioned notices are not owners.
export const floatingSurfaceOwners = new Set([
  "src/shared/ui/Popover.tsx",
  "src/shared/ui/Modal.tsx",
  "src/shared/ui/Sheet.tsx",
  "src/shared/ui/ImageLightbox.tsx",
  "src/shared/ui/ToastRegion.tsx",
  "src/shared/ui/NativePopupHost.tsx",
  "src/shared/ui/arc/context-menu/native-context-menu.tsx",
]);

/** Tag tokens already covered by the static native-control rule. */
const staticRawTags = new Set(["button", "input", "select", "textarea"]);

/**
 * Normalizes a catalog into lookup tables and registers the dynamic raw-<tag> / raw-role-<x> rules
 * in `rules` so reports and messages describe them.
 */
export function catalogRules(catalog = []) {
  const tags = new Map();
  const roles = new Map();
  const deprecated = new Map();
  for (const entry of catalog) {
    if (!entry || typeof entry.name !== "string") continue;
    if (entry.status === "deprecated") {
      deprecated.set(entry.name, entry);
      continue;
    }
    for (const token of entry.replaces ?? []) {
      const role = /^role=(.+)$/.exec(token)?.[1];
      if (role) {
        const rule = `raw-role-${role}`;
        if (!roles.has(role)) roles.set(role, rule);
        rules[rule] ??= `role="${role}" outside src/shared/ui (use ${entry.name})`;
      } else if (/^[a-z][a-z0-9]*$/.test(token) && !staticRawTags.has(token)) {
        const rule = `raw-${token}`;
        if (!tags.has(token)) tags.set(token, rule);
        rules[rule] ??= `<${token}> outside src/shared/ui (use ${entry.name})`;
      }
    }
  }
  return { tags, roles, deprecated };
}

/** Reads the real catalog; any failure yields an empty one. */
export function loadCatalog(root) {
  try {
    return catalogModule?.readUiCatalog?.(root) ?? [];
  } catch {
    return [];
  }
}

/** Variables set at runtime with computed names, or by third-party code. */
const runtimeVariables = [/^--tw-/, /^--radix-/, /^--shiki-/, /^--sdm-/];

const lineStarts = (text) => {
  const starts = [0];
  for (let index = 0; index < text.length; index++)
    if (text.charCodeAt(index) === 10) starts.push(index + 1);
  return starts;
};
const lineAt = (starts, offset) => {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (starts[middle] <= offset) low = middle;
    else high = middle - 1;
  }
  return low + 1;
};
const blank = (match) => match.replace(/[^\n]/g, " ");

export const isTestPath = (file) =>
  /(?:^|\/)(?:__tests__|__fixtures__|fixtures|test-support)\//.test(file) ||
  /\.(?:test|spec|stories|fixture|test-support)\.[cm]?[jt]sx?$/.test(file) ||
  /\.test-support\./.test(file);

/** Which rule families apply to a source path. */
export function scopeOf(file) {
  if (isTestPath(file)) return null;
  if (!/\.(?:tsx?|css)$/.test(file)) return null;
  if (/^src\/(?:app|features)\//.test(file)) return "app";
  // Arc CSS modules answer the px and motion literal rules only.
  if (/^src\/shared\/ui\/arc\/.*\.css$/.test(file)) return "arc-css";
  if (file === "src/styles/index.css" || file === "src/styles/bycoda.css") return "styles";
  // Every other stylesheet answers the rendering cost rules only.
  if (file.startsWith("src/") && file.endsWith(".css")) return "css";
  if (file.startsWith("src/") && file !== "src/shared/ui/icons.tsx" && /\.tsx?$/.test(file))
    return "imports";
  return null;
}

/* ---------- CSS ---------- */

/**
 * Blanks comments (keeping offsets and newlines) while respecting string literals, so globs such
 * as "dist/*.js" are not read as comment openers. JS/TS quotes end at a newline, which bounds the
 * damage when a regex literal contains a quote character.
 */
function stripComments(text, { lineComments }) {
  const parts = [];
  let kept = 0;
  let quote = null;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quote) {
      if (char === "\\") index++;
      else if (char === quote || (char === "\n" && quote !== "`")) quote = null;
      continue;
    }
    if (char === '"' || char === "'" || (lineComments && char === "`")) {
      quote = char;
      continue;
    }
    if (char !== "/") continue;
    const next = text[index + 1];
    let stop = -1;
    if (next === "*") {
      const close = text.indexOf("*/", index + 2);
      stop = close < 0 ? text.length : close + 2;
    } else if (
      lineComments &&
      next === "/" &&
      (index === 0 || /[\s;{}(),]/.test(text[index - 1]))
    ) {
      const close = text.indexOf("\n", index);
      stop = close < 0 ? text.length : close;
    }
    if (stop < 0) continue;
    parts.push(text.slice(kept, index), blank(text.slice(index, stop)));
    kept = stop;
    index = stop - 1;
  }
  parts.push(text.slice(kept));
  return parts.join("");
}
const stripCssComments = (text) => stripComments(text, { lineComments: false });

/** Selector preludes of every style rule (at-rules excluded) with their start offsets. */
export function cssSelectorPreludes(text) {
  const source = stripCssComments(text);
  const preludes = [];
  let start = -1;
  let quote = null;
  let parens = 0;
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (quote) {
      if (char === "\\") index++;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      if (start < 0) start = index;
      quote = char;
    } else if (char === "(") parens++;
    else if (char === ")") parens = Math.max(0, parens - 1);
    else if (char === "{" && parens === 0) {
      const selector = start < 0 ? "" : source.slice(start, index).trim().replace(/\s+/g, " ");
      if (selector && !selector.startsWith("@")) preludes.push({ selector, offset: start });
      start = -1;
    } else if ((char === "}" || char === ";") && parens === 0) start = -1;
    else if (start < 0 && !/\s/.test(char)) start = index;
  }
  return preludes;
}

/** Declarations with their selector chain and absolute offsets. */
export function cssDeclarations(text) {
  const source = stripCssComments(text);
  const declarations = [];
  const stack = [];
  let start = -1;
  let quote = null;
  let parens = 0;
  const flush = (end) => {
    if (start < 0) return;
    const raw = source.slice(start, end);
    const colon = raw.indexOf(":");
    if (/^@apply\s/.test(raw)) {
      declarations.push({
        offset: start,
        property: "@apply",
        value: raw.slice(6),
        valueOffset: start + 6,
        selectors: [...stack],
      });
    } else if (colon > 0 && !raw.startsWith("@")) {
      declarations.push({
        offset: start,
        // Custom property names are case-sensitive (--palette-solidInk).
        property: raw
          .slice(0, colon)
          .trim()
          .replace(/^(?!--).*/, (name) => name.toLowerCase()),
        value: raw.slice(colon + 1),
        valueOffset: start + colon + 1,
        selectors: [...stack],
      });
    }
    start = -1;
  };
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (quote) {
      if (char === "\\") index++;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      if (start < 0) start = index;
      quote = char;
    } else if (char === "(") parens++;
    else if (char === ")") parens = Math.max(0, parens - 1);
    else if (char === "{" && parens === 0) {
      stack.push(start < 0 ? "" : source.slice(start, index).trim().replace(/\s+/g, " "));
      start = -1;
    } else if (char === "}" && parens === 0) {
      flush(index);
      stack.pop();
    } else if (char === ";" && parens === 0) flush(index);
    else if (start < 0 && !/\s/.test(char)) start = index;
  }
  flush(source.length);
  return declarations;
}

const isTokenBlock = (selectors) =>
  selectors.some((selector) => /^(?:html)?:root\b|^@theme\b/.test(selector));
const underArc = (selectors) => selectors.some((selector) => /\.bycoda-arc(?!\w)/.test(selector));

/* ---------- TS/TSX ---------- */

const stripTsComments = (text) => stripComments(text, { lineComments: true });

/** End offset (inclusive `>`) of a JSX opening tag that starts at `<`. */
function tagEnd(text, start) {
  let depth = 0;
  let quote = null;
  const limit = Math.min(text.length, start + 6000);
  for (let index = start + 1; index < limit; index++) {
    const char = text[index];
    if (quote) {
      if (char === "\\") index++;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") quote = char;
    else if (char === "{") depth++;
    else if (char === "}") depth--;
    else if (char === ">" && depth === 0) return index;
  }
  return Math.min(text.length - 1, start + 200);
}

/** Opening tag text with brace expressions blanked, so only top-level attributes remain. */
function topLevel(span) {
  let depth = 0;
  let out = "";
  for (const char of span) {
    if (char === "{") depth++;
    out += depth > 0 ? " " : char;
    if (char === "}") depth = Math.max(0, depth - 1);
  }
  return out;
}

function jsxTags(text) {
  const tags = [];
  const pattern = /(?<![\w$.)\]])<([A-Za-z][\w.]*)(?=[\s/>])/g;
  for (const match of text.matchAll(pattern)) {
    const end = tagEnd(text, match.index);
    tags.push({ name: match[1], start: match.index, end, span: text.slice(match.index, end + 1) });
  }
  return tags;
}

const paddingUtility = new RegExp(
  String.raw`(?<![\w-])(?:${variantChars}+:)*(?:p|px|py|pt|pb|ps|pe)-(?:\d|\[)`,
);

/** The className attribute value text (string or braced expression) of an opening tag. */
function classNameText(span) {
  const at = topLevel(span).search(/\sclassName=/);
  if (at < 0) return "";
  let index = span.indexOf("=", at) + 1;
  const open = span[index];
  if (open === '"' || open === "'") return span.slice(index + 1, span.indexOf(open, index + 1));
  if (open !== "{") return "";
  let depth = 0;
  const begin = index;
  for (; index < span.length; index++) {
    if (span[index] === "{") depth++;
    else if (span[index] === "}" && --depth === 0) break;
  }
  return span.slice(begin, index);
}

function sharedIconNames(text) {
  const names = new Set();
  const pattern = /import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*["'][^"']*shared\/ui\/icons["']/g;
  for (const match of text.matchAll(pattern))
    for (const part of match[1].split(",")) {
      const name = part
        .trim()
        .replace(/^type\s+/, "")
        .split(/\s+as\s+/)
        .at(-1)
        ?.trim();
      if (name && /^[A-Z]/.test(name)) names.add(name);
    }
  return names;
}

/* ---------- definitions (shared by every file) ---------- */

/** The properties each `@keyframes` block of a stylesheet animates, by keyframes name. */
export function keyframeProperties(text, found = new Map()) {
  for (const { property, selectors } of cssDeclarations(text)) {
    const name = selectors
      .map((selector) => /^@keyframes\s+([\w-]+)/.exec(selector)?.[1])
      .find(Boolean);
    // A per-keyframe easing shapes the animation; it is not an animated property.
    if (!name || property === "animation-timing-function") continue;
    if (!found.has(name)) found.set(name, new Set());
    found.get(name).add(property);
  }
  return found;
}

const rootHas = /(?:^|[\s,>+~(])(?:html|:root|body)(?![\w-])[^\s,>+~{]*:has\(/;

/**
 * Rendering cost rules, for every stylesheet. An endless animation the compositor cannot run
 * restyles on every display refresh; a `:has()` on the document root restyles the whole document
 * when an element one of its arguments names is inserted.
 */
function renderingCostFindings(text, definitions) {
  const found = [];
  for (const { selector, offset } of cssSelectorPreludes(text))
    if (rootHas.test(selector)) found.push({ rule: "root-has-selector", offset });
  const local = keyframeProperties(text);
  for (const { property, value, valueOffset } of cssDeclarations(text)) {
    if (property !== "animation") continue;
    for (const part of value.split(/,(?![^(]*\))/)) {
      if (!/(?<![\w-])infinite(?![\w-])/.test(part)) continue;
      const animated = part
        .trim()
        .split(/\s+/)
        .map((word) => local.get(word) ?? definitions.keyframes?.get(word))
        .find(Boolean);
      if ([...(animated ?? [])].some((name) => name !== "transform" && name !== "opacity"))
        found.push({ rule: "endless-animation-cost", offset: valueOffset });
    }
  }
  return found;
}

const cssVarDefinition = /(?<![\w-])(--[\w-]+)\s*:/g;
const tsVarDefinitions = [
  /["'`](--[\w-]+)["'`]/g,
  /\[(--[\w-]+):/g,
  /setProperty\(\s*["'`](--[\w-]+)/g,
];

export function collectDefinitions(sources, tailwindTheme = "", catalog = []) {
  const defined = new Set();
  const prefixes = new Set();
  const nonArc = new Set();
  const arcBlock = new Set();
  const sharedSlots = new Map();
  const modulesByImporter = new Map();
  const keyframes = new Map();
  const catalogNames = new Set(catalog.map((entry) => entry?.name).filter(Boolean));
  for (const match of tailwindTheme.matchAll(cssVarDefinition)) {
    defined.add(match[1]);
    nonArc.add(match[1]);
  }
  for (const [file, text] of sources) {
    if (file.endsWith(".css")) {
      for (const declaration of cssDeclarations(text)) {
        if (!declaration.property.startsWith("--")) continue;
        defined.add(declaration.property);
        const arcRoot =
          file === "src/styles/arc.css" &&
          declaration.selectors.length === 1 &&
          declaration.selectors[0] === ".bycoda-arc";
        if (arcRoot) arcBlock.add(declaration.property);
        // Arc roots, Arc component classes (.bycoda-arc-segmented) and Arc registry CSS are all
        // Arc-scoped; only a definition outside them makes the name safe for the rest of the app.
        else if (
          !file.startsWith("src/shared/ui/arc/") &&
          !declaration.selectors.some((selector) => selector.includes(".bycoda-arc"))
        )
          nonArc.add(declaration.property);
      }
      for (const match of text.matchAll(/@property\s+(--[\w-]+)/g)) defined.add(match[1]);
      if (!isTestPath(file)) keyframeProperties(text, keyframes);
    } else if (!isTestPath(file)) {
      if (/^src\/(?:app|features)\//.test(file))
        sharedModuleSlots(file, text, catalogNames, (module, member, component) => {
          if (scopeOf(module) !== "app") return;
          if (!sharedSlots.has(module)) sharedSlots.set(module, new Map());
          const slots = sharedSlots.get(module);
          if (!slots.has(member)) slots.set(member, new Set());
          slots.get(member).add(component);
          if (!modulesByImporter.has(file)) modulesByImporter.set(file, new Set());
          modulesByImporter.get(file).add(module);
        });
      for (const pattern of tsVarDefinitions)
        for (const match of text.matchAll(pattern)) defined.add(match[1]);
      for (const match of text.matchAll(/["'`](--[\w-]{3,})\$\{/g)) prefixes.add(match[1]);
    }
  }
  const arcOnly = new Set([...arcBlock].filter((name) => !nonArc.has(name)));
  return {
    defined,
    prefixes: [...prefixes],
    arcOnly,
    sharedSlots,
    modulesByImporter,
    keyframes,
    catalog: catalogRules(catalog),
  };
}

const isDefined = (name, definitions) =>
  definitions.defined.has(name) ||
  runtimeVariables.some((pattern) => pattern.test(name)) ||
  definitions.prefixes.some((prefix) => name.startsWith(prefix));

/* ---------- scanning ---------- */

const twRules = [
  // z-[var(--layer-*)] is the token form of a layer; any other literal is drift.
  ["layer", tw(String.raw`-?z-(?:\[(?!var\(--layer-)[^\]\s]+\]|10|20|30|40|50)` + end)],
  [
    "color-base-opacity",
    tw(
      String.raw`(?:bg|text|border(?:-[trblxyse])?|divide|ring|outline|fill|stroke|from|via|to)-(?:background-base|stroke|content)\/(?:\d+|\[[^\]\s]+\]|\([^)\s]+\))`,
    ),
  ],
  ["font-weight", tw(String.raw`font-(?:bold|extrabold|black)` + end)],
];
const hoverBackground = new RegExp(
  String.raw`(?<![\w\-:])(?:${variantChars}+:)*hover:bg-[\w\-[(]`,
  "g",
);
// Deprecated aliases that must not gain new uses: micro type and the three radius-control spellings.
const deprecatedAlias =
  /(?<![\w-])(?:--ui-font-micro|text-ui-micro|--ui-control-radius|--control-radius|--radius-control)(?![\w-])|\bsize=(?:["']micro["']|\{\s*["']micro["']\s*\})/g;
const sizingRules = new Set(["radius-size", "arbitrary-spacing", "spacing-step"]);

const translatableProps =
  /\s(?:label|placeholder|aria-label|tooltip|description|confirmLabel|cancelLabel|loadingLabel|pendingLabel|emptyLabel|title)=["']([A-Z][a-z]+(?: [a-z]+){2,}[.…!?]?)["']/g;
// A capitalized word followed by at least two lowercase words between tags: prose, not an
// identifier, code sample or a single product name.
const jsxProse = />\s*([A-Z][a-z]+(?: [a-z]+){2,}[.…!?]?)\s*</g;

const varUse = /var\(\s*(--[\w-]+)(?![\w-]|\$\{)/g;
const twVarUse = /-\((?:[a-z-]+:)?(--[\w-]+)\)/g;
const iconSizeClass = tw(String.raw`size-(?:3|3\.5|4|5)` + end, "");

/** Files that may still use the OS message dialog (installer/lifecycle prompts outside the webview). */
export const nativeDialogAllowlist = new Set([
  "src/app/model/updater.ts",
  "src/app/model/appLifecycle.ts",
  "src/features/files/model/editorClose.ts",
]);

/** True when the action=/actions= prop of a tag span holds JSX (an element, not a structured object). */
export function hasJsxInActionSlot(span) {
  for (const match of span.matchAll(/\sactions?=\{/g)) {
    let depth = 1;
    let index = match.index + match[0].length;
    const begin = index;
    for (; index < span.length && depth > 0; index++) {
      if (span[index] === "{") depth++;
      else if (span[index] === "}") depth--;
    }
    if (/<[A-Z]/.test(span.slice(begin, index))) return true;
  }
  return false;
}

/** Source of an element from its opening tag through its matching closing tag. */
export function subtreeOf(source, tag) {
  if (tag.span.endsWith("/>")) return tag.span;
  const pattern = new RegExp(
    String.raw`<(/?)${tag.name.replace(".", String.raw`\.`)}(?=[\s>/])`,
    "g",
  );
  pattern.lastIndex = tag.end + 1;
  let depth = 1;
  for (let match = pattern.exec(source); match; match = pattern.exec(source)) {
    if (match[1]) depth--;
    else if (!source.slice(match.index, source.indexOf(">", match.index) + 1).endsWith("/>"))
      depth++;
    if (depth === 0) return source.slice(tag.start, match.index);
  }
  return source.slice(tag.start);
}

/**
 * True when `previous` (the line above a finding) carries `ui-drift-ignore: <rule>[, <rule>] -- <why>`.
 * Bespoke product surfaces (chat composer, transcript, scene previews) use it with a reason.
 */
export function ignoredOn(previous, rule) {
  const match = /ui-drift-ignore:\s*([\w-]+(?:\s*,\s*[\w-]+)*)\s+--\s+\S/.exec(previous ?? "");
  return Boolean(match && match[1].split(/\s*,\s*/).includes(rule));
}

/**
 * Findings for one file. `definitions` comes from collectDefinitions over the whole src tree.
 * Each finding: { file, rule, line, text }.
 */
export function scanFile(file, text, definitions) {
  const scope = scopeOf(file);
  if (!scope) return [];
  const findings = [];
  const isCss = file.endsWith(".css");
  // Shared code also answers the JSX view guards before the import-only early return.
  const source = isCss ? stripCssComments(text) : stripTsComments(text);
  const starts = lineStarts(text);
  const lines = text.split("\n");
  // A narrower rule reports first; an appearance rule never reports the same spot again.
  const reported = new Set();
  const reportedRules = new Set();
  const appearance = scope === "app" && !isBespokeSurface(file);
  // Avatar and Crew Table palette entries paint pixel-art assets in their content owners.
  const artworkPalette =
    /^src\/features\/crews\/model\/(?:crewTableArt|memberAvatar(?:Agent|Art|Droid|Ent|Shared))\.ts$/.test(
      file,
    ) ||
    /^src\/features\/sessions\/ui\/crew(?:Characters|Environment|CodeSign|CodeColor)\.ts$/.test(
      file,
    );
  const add = (rule, offset) => {
    if (rule === "theme-palette-literal" && artworkPalette) return;
    const key = rule + ":" + offset;
    if (reportedRules.has(key)) return;
    reportedRules.add(key);
    if ((rule in appearanceRules || rule === "hover-bg") && reported.has(offset)) return;
    reported.add(offset);
    const line = lineAt(starts, offset);
    if (ignoredOn(lines[line - 2], rule)) return;
    findings.push({ file, rule, line, text: (lines[line - 1] ?? "").trim().slice(0, 160) });
  };

  if (!isCss) {
    for (const match of source.matchAll(
      /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["']([^"']+)["']/g,
    )) {
      const target = (
        match[1].startsWith(".")
          ? path.posix.normalize(path.posix.join(path.posix.dirname(file), match[1]))
          : match[1].replace(/^@\//, "src/")
      ).replace(/\.(?:tsx?|jsx?)$/, "");
      // Shared components may split their implementation into owning subfolders.
      const wrapper = /^src\/shared\/ui\/.*\.[jt]sx?$/.test(file);
      // nativeContextMenu only installs a bootstrap event guard; it renders no menu.
      if (
        !wrapper &&
        !file.startsWith("src/shared/ui/arc/") &&
        (/^src\/shared\/ui\/arc(?:\/|$)/.test(target) ||
          /(?:native-popup\/|\/NativePopupHost$|\/nativePopup(?:\/|$)|\/nativeActionMenu$)/.test(
            target,
          ))
      )
        add("ui-wrapper-import", match.index);
    }
    if (!floatingSurfaceOwners.has(file)) {
      const portalNames = ["createPortal"];
      for (const imported of source.matchAll(/import\s*\{([^}]+)\}\s*from\s*["']react-dom["']/g))
        for (const alias of imported[1].matchAll(/\bcreatePortal\s+as\s+(\w+)/g))
          portalNames.push(alias[1]);
      for (const match of source.matchAll(
        new RegExp(`\\b(?:${portalNames.join("|")})\\s*\\(`, "g"),
      ))
        if (scope === "app" || /\b(?:fixed|absolute)\b/.test(source))
          add("portal-outside-shared", match.index);
    }
  }
  if (!isCss) scanViewGuards(file, text, add);
  if (scope === "app" || (scope === "imports" && !file.startsWith("src/shared/ui/")))
    for (const match of source.matchAll(deprecatedAlias)) {
      // An Arc-rooted file legitimately reads Arc's own --radius-control.
      if (match[0] === "--radius-control" && /["'`\s]bycoda-arc(?=["'`\s])/.test(source)) continue;
      add("arbitrary-ui-token-override", match.index);
    }
  if (scope === "imports") {
    for (const match of source.matchAll(/(?:from\s*|import\s*\(?\s*)["']lucide-react["']/g))
      add("lucide-import", match.index);
    return findings;
  }

  // A fallback does not exempt an undefined name: the fallback then always wins silently.
  const checkVar = (name, offset, arcAllowed) => {
    if (definitions.arcOnly.has(name)) {
      if (!arcAllowed && scope === "app") add("arc-var-outside-arc", offset);
      return;
    }
    if (!isDefined(name, definitions)) add("undefined-var", offset);
  };

  if (isCss) {
    for (const { rule, offset } of renderingCostFindings(text, definitions)) add(rule, offset);
    if (scope === "css") return findings;
    if (scope === "app")
      for (const { selector, offset } of cssSelectorPreludes(text))
        for (const rule of cssSelectorRules(selector)) add(rule, offset);
    for (const declaration of cssDeclarations(text)) {
      const { property, value, offset, valueOffset, selectors } = declaration;
      const arc = underArc(selectors);
      if (scope === "arc-css") {
        // Arc modules own their layout; only literal type/radius px and motion are tracked.
        if (property === "font-size" && /\d(?:\.\d+)?(?:px|rem)\b/.test(value))
          add("typography", valueOffset);
        if (
          /^border(?:-[a-z]+)*-radius$/.test(property) &&
          /(?<![\w.])(?:0?\.\d+|[1-9]\d*(?:\.\d+)?)(?:px|rem)\b/.test(value)
        )
          add("radius-size", valueOffset);
      } else
        for (const match of value.matchAll(varUse))
          checkVar(match[1], valueOffset + match.index, arc);
      if (scope === "app") {
        for (const match of value.matchAll(
          /var\(\s*--color-(?:accent|danger|warning|success)(?![\w-])/g,
        ))
          add("color-base-hue", valueOffset + match.index);
        if (
          property === "font-weight" &&
          /\b(?:[7-9]\d\d|6(?:0[1-9]|[1-9]\d)|bold|bolder)\b/.test(value)
        )
          add("font-weight", valueOffset);
      }
      if (scope !== "arc-css" && property === "z-index" && Number.parseInt(value, 10) > 10)
        add("layer", valueOffset);
      // Reduced-motion overrides (0ms/1ms) are the accessible fallback, not drift.
      if (
        !isTokenBlock(selectors) &&
        !selectors.some((selector) => /reduced-motion/.test(selector))
      ) {
        const motionProperty =
          /^(?:transition|animation)(?:-duration|-delay|-timing-function)?$/.test(property);
        if (/cubic-bezier\(/.test(value) || (motionProperty && /(?<![\w.])\d+ms\b/.test(value)))
          add("motion-literal", valueOffset);
      }
      if (scope === "app" || scope === "styles")
        if (paneEdgeErased(declaration, isTokenBlock(selectors)))
          add("pane-edge-erased", valueOffset);
      if (scope === "app" || scope === "styles")
        if (transcriptBaseInk(file, declaration, isTokenBlock(selectors)))
          add("transcript-base-ink", valueOffset);
      if (appearance && !isTokenBlock(selectors)) {
        const explicitHook = selectors.some((selector) =>
          cssSelectorRules(selector).includes("shared-internal-selector"),
        );
        const slots = definitions.sharedSlots?.get(file);
        const matchingSlots = !explicitHook && selectsSharedModuleSlot(selectors, slots);
        const sharedSlot = Boolean(matchingSlots?.size);
        const fillable =
          sharedSlot &&
          [...matchingSlots].every((name) => ["Surface", "Pane", "ScrollArea"].includes(name));
        const rule =
          focusRuleOfDeclaration(declaration, sharedSlot || explicitHook) ??
          (sharedSlot && restylesSharedSlot(declaration, fillable)
            ? "shared-internal-selector"
            : null) ??
          (explicitHook && restylesSharedSlot(declaration)
            ? null
            : appearanceRuleOfDeclaration(declaration));
        if (rule && !isBespokePart(file, rule, { selectors, text: `${property}:${value}` }))
          add(rule, rule === "shared-internal-selector" ? offset : valueOffset);
      }
    }
    return findings;
  }

  // TS/TSX
  const arcFile = /["'`\s]bycoda-arc(?=["'`\s])/.test(source);
  for (const match of source.matchAll(varUse)) checkVar(match[1], match.index, arcFile);
  for (const match of source.matchAll(twVarUse)) checkVar(match[1], match.index, arcFile);

  if (appearance) scanPaletteReferences(file, text, add);
  for (const [rule, pattern] of twRules)
    for (const match of source.matchAll(pattern)) add(rule, match.index);

  for (const match of source.matchAll(/(?:from\s*|import\s*\(?\s*)["']lucide-react["']/g))
    add("lucide-import", match.index);
  const tags = jsxTags(source);
  const containing = (offset) => {
    let best = null;
    for (const tag of tags)
      if (tag.start <= offset && offset <= tag.end && (!best || tag.start > best.start)) best = tag;
    return best;
  };
  const context = (offset) => {
    const tag = containing(offset);
    if (tag) return tag.span;
    const line = lineAt(starts, offset);
    return lines[line - 1] ?? "";
  };

  // Icon props: numeric size on components (QR codes, avatars, images and charts excluded) and
  // stroke widths on components only, so hand-drawn inline SVG illustrations are not flagged.
  for (const match of source.matchAll(/\bsize=\{\s*\d+(?:\.\d+)?\s*\}/g)) {
    const tag = containing(match.index);
    if (!tag || !/^[A-Z]/.test(tag.name) || /QR|Avatar|Image|Canvas|Chart/i.test(tag.name))
      continue;
    add("icon-numeric-size", match.index);
  }
  for (const match of source.matchAll(/\bstrokeWidth=\{?\s*["']?(\d*\.?\d+)/g)) {
    const tag = containing(match.index);
    if (tag && /^[A-Z]/.test(tag.name) && !["1.5", "2"].includes(match[1]))
      add("icon-stroke-width", match.index);
  }

  for (const match of source.matchAll(tw(String.raw`animate-(?:spin|pulse|shimmer)` + end))) {
    add("loading-motion", match.index);
  }
  for (const match of source.matchAll(tw(String.raw`opacity-(?:30|40|50|60)` + end))) {
    if (/disabled/.test(match[1]) || /(?<![\w-])disabled(?![\w-])/.test(context(match.index)))
      add("disabled-opacity", match.index);
  }

  // Transcript reading surface: the assistant reply is data-transcript-reply, and only that
  // element fills or blurs; the chrome around it stays transparent.
  if (file.startsWith("src/features/sessions/ui/")) {
    for (const match of source.matchAll(/data-chat-message-surface=["']assistant["']/g))
      add("transcript-assistant-surface", match.index);
    for (const match of source.matchAll(
      /(?<![\w-])(?:[\w:-]*:)?(?:backdrop-(?:blur|filter)|bg-(?!transparent|none)[\w[(/.%-]*)/g,
    ))
      if (!/data-transcript-reply/.test(context(match.index)))
        add("transcript-reply-fill", match.index);
  }

  const icons = sharedIconNames(source);
  // Shell chrome (top-left tools, account footer, title bar) keeps one 16px icon step.
  const shellChrome =
    /^(?:src\/app\/shell\/(?:SidebarTools|SidebarAccountFooter|SidebarUpdate|TitleBar|WorkspaceControls|UsageFooter)\.tsx|src\/features\/host-tools\/ConversationToolsButton\.tsx)$/.test(
      file,
    );
  const isIconTag = (name) => icons.has(name) || /^(?:[A-Z]\w*)?Icon$/.test(name);
  const railHeaderScope =
    !isCss && /^src\/(?:app\/shell|features)\//.test(file) && !isTestPath(file);
  const catalog = definitions.catalog;
  if (catalog?.deprecated.size) {
    const importPattern =
      /import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*["'][^"']*shared\/ui\/([\w-]+)["']/g;
    for (const match of source.matchAll(importPattern))
      for (const part of match[1].split(",")) {
        const name = part
          .trim()
          .replace(/^type\s+/, "")
          .split(/\s+as\s+/)[0]
          ?.trim();
        const entry = name && catalog.deprecated.get(name);
        if (entry && path.basename(entry.file ?? "", path.extname(entry.file ?? "")) === match[2])
          add("deprecated-import", match.index);
      }
  }
  for (const [index, tag] of tags.entries()) {
    if (catalog) {
      const tagRule = catalog.tags.get(tag.name);
      if (tagRule) add(tagRule, tag.start);
      if (/^[a-z]/.test(tag.name))
        for (const [role, rule] of catalog.roles)
          if (new RegExp(String.raw`\srole\s*=\s*\{?\s*["']${role}["']`).test(tag.span))
            add(rule, tag.start);
    }
    if ((tag.name === "Modal" || tag.name === "Sheet") && !tag.span.endsWith("/>")) {
      const attrs = topLevel(tag.span);
      const child = tags[index + 1];
      const hasUnknownPaddingOrScroll = /\s(?:padding|scroll)=(?!["'])/.test(attrs);
      const hasNonePadding = /\spadding=["']none["']/.test(attrs);
      const hasNonePaddingOrScroll = /\s(?:padding|scroll)=["']none["']/.test(attrs);
      // A minimalHeader modal floats its close button over the top-end corner, so it requires
      // padding="none" and dedicated chrome/clearance rather than a default-padded body.
      if (
        tag.name === "Modal" &&
        /\sminimalHeader(?:\s|>|$)/.test(attrs) &&
        !hasUnknownPaddingOrScroll &&
        !hasNonePadding
      )
        add("modal-padded-child", tag.start);
      // A braced padding/scroll value (topLevel blanks it to `padding= `) is unknown at scan time: skip rather than guess.
      else if (
        !hasUnknownPaddingOrScroll &&
        !hasNonePaddingOrScroll &&
        child &&
        /^\s*$/.test(source.slice(tag.end + 1, child.start)) &&
        paddingUtility.test(classNameText(child.span))
      )
        add("modal-padded-child", tag.start);
    }
    const attributes = topLevel(tag.span);
    if (icons.has(tag.name) && iconSizeClass.test(tag.span)) add("icon-size-class", tag.start);
    if (railHeaderScope) {
      const railCaption = /\ssize=["']caption["']/.test(attributes);
      if (
        railCaption &&
        (tag.name === "RailSectionHeader" ||
          (tag.name === "SectionLabel" && /\svariant=["']rail["']/.test(attributes)))
      )
        add("rail-section-caption", tag.start);
      if (/\sdata-rail-section-header(?=[\s=/>])/.test(attributes)) {
        const subtree = subtreeOf(source, tag);
        for (const inner of subtree.matchAll(
          /<(?:Text|TabLabel)(?=[\s/>])[^>]*\ssize=["']caption["']/g,
        ))
          add("rail-section-caption", tag.start + inner.index);
      }
    }
    if (shellChrome && isIconTag(tag.name)) {
      const iconClass = classNameText(tag.span);
      if (/(?<![\w-])(?:icon-xs|size-3|size-3\.5)(?![\w.-])/.test(iconClass))
        add("shell-chrome-icon-size", tag.start);
    }
    if (
      shellChrome &&
      (tag.name === "IconButton" ||
        (tag.name === "Button" && /\siconOnly(?=[\s=/>])/.test(attributes)))
    ) {
      const subtree = subtreeOf(source, tag);
      for (const inner of jsxTags(subtree))
        if (
          inner.start > 0 &&
          isIconTag(inner.name) &&
          /(?<![\w-])icon-sm(?![\w-])/.test(classNameText(inner.span))
        )
          add("shell-chrome-icon-size", tag.start + inner.start);
    }
    if (
      file.startsWith("src/features/") &&
      (tag.name === "Row" || tag.name === "SettingRow") &&
      /\s(?:unsavedNote|feedback)\s*=\s*\{/.test(tag.span)
    ) {
      const propMatch = /\s(?:unsavedNote|feedback)\s*=\s*\{/.exec(tag.span);
      if (propMatch) {
        const expr = tag.span.slice(propMatch.index);
        if (/(?:<LoadingText\b|t\(["']Saving)/.test(expr))
          add("settings-row-saving-feedback", tag.start + propMatch.index);
      }
    }
    // title="" only suppresses an inherited tooltip; it renders nothing.
    const title = attributes.search(/\stitle\s*=/);
    const emptyTitle = /^\stitle\s*=\s*(?:""|'')/.test(attributes.slice(title));
    if (
      title >= 0 &&
      !emptyTitle &&
      !["svg", "iframe"].includes(tag.name) &&
      (/^[a-z]/.test(tag.name) ||
        icons.has(tag.name) ||
        /^(?:Button|InlineAction|InlineTextAction|InlineMoreAction|Badge|Text|Link|TextField|TextareaField|Checkbox|Switch)$/.test(
          tag.name,
        ))
    )
      add("native-title", tag.start + title + 1);
    if (/^[a-z]/.test(tag.name)) {
      const role =
        /\srole\s*=\s*\{?\s*["'](listbox|menu|dialog|tooltip|progressbar|tablist|tab|switch|option|menuitem)["']/.exec(
          tag.span,
        )?.[1];
      if (role && !catalog?.roles.has(role))
        add(
          ["progressbar", "tablist", "tab", "switch", "option", "menuitem"].includes(role)
            ? "raw-native-control"
            : "portal-outside-shared",
          tag.start,
        );
    }
    if (["p", "span"].includes(tag.name) && /\srole=\{?["']alert["']/.test(tag.span))
      add("role-alert-text", tag.start);
    if (
      ["div", "small", "li", "section"].includes(tag.name) &&
      /\srole=\{?["']alert["']/.test(tag.span)
    )
      add("role-alert-container", tag.start);
    // A neutral live region (counter, loading text, sr-only) stays legitimate; only tone words
    // in its class or style make it a hand-built banner.
    if (
      ["div", "p", "span", "section", "li", "small"].includes(tag.name) &&
      /\srole\s*=\s*\{?\s*["']status["']/.test(tag.span) &&
      /(?:danger|warning|success|error|banner|notice|callout|tone)/i.test(tag.span) &&
      !/\bsr-only\b/.test(tag.span)
    )
      add("role-status-banner", tag.start);
    if (["button", "input", "select", "textarea"].includes(tag.name))
      add("raw-native-control", tag.start);
    if (
      /^(?:Alert|InlineMessage|InlineError|Toast|EmptyState|FailureState)$/.test(tag.name) &&
      hasJsxInActionSlot(tag.span)
    )
      add("feedback-action-slot", tag.start);
    if (/\saria-expanded\b/.test(attributes) && /Chevron(?!sUpDown)/.test(subtreeOf(source, tag)))
      add("hand-rolled-disclosure", tag.start);
    if (tag.name === "a" && /\shref=/.test(attributes)) add("raw-anchor", tag.start);
    if (/\starget=\{?["']_blank["']/.test(attributes)) add("target-blank", tag.start);
    if (
      (tag.name === "input" || /^[A-Z]/.test(tag.name)) &&
      /\stype\s*=\s*["'](?:date|time|datetime-local)["']/.test(
        topLevel(
          tag.span.replace(
            /(\stype\s*=\s*)\{\s*(["'])(date|time|datetime-local)\2\s*\}/g,
            '$1"$3"',
          ),
        ),
      )
    )
      add("native-date-input", tag.start);
    if (tag.name === "Alert" && /\srole=/.test(attributes)) add("alert-role-prop", tag.start);
    if (/\saria-live\s*=/.test(attributes)) add("raw-aria-live", tag.start);
    if (/^(?:Loader|Loader2|LoaderCircle)$/.test(tag.name) && icons.has(tag.name))
      add("loader-icon-spinner", tag.start);
    for (const match of attributes.matchAll(translatableProps))
      add("untranslated-prop", tag.start + match.index + 1);
    if (
      tag.name === "Popover" &&
      (/\srole=\{?["'](?:menu|listbox)["']/.test(attributes) ||
        /\brole:\s*["'](?:menu|listbox)["']/.test(tag.span))
    )
      add("popover-menu", tag.start);
    if (sizedControls.has(tag.name) && controlSizeClass.test(classNameText(tag.span)))
      add("fixed-control-size", tag.start);
  }
  if (!nativeDialogAllowlist.has(file)) {
    for (const imported of source.matchAll(
      /import\s*\{([^}]+)\}\s*from\s*["']@tauri-apps\/plugin-dialog["']/g,
    ))
      for (const part of imported[1].split(",")) {
        const name = part
          .trim()
          .replace(/^type\s+/, "")
          .split(/\s+as\s+/)[0];
        if (["message", "ask", "confirm"].includes(name))
          add("native-message-dialog", imported.index);
      }
    for (const match of source.matchAll(/\bwindow\.alert\s*\(/g))
      add("native-message-dialog", match.index);
  }
  for (const match of source.matchAll(jsxProse)) {
    // Text inside code samples and keyboard hints is literal by design.
    const before = source.lastIndexOf("<", match.index);
    if (/^<(?:code|kbd|pre|samp)\b/.test(source.slice(before, before + 6))) continue;
    add("untranslated-jsx-text", match.index + 1);
  }
  if (appearance)
    scanAppearanceTsx(source, (rule, offset) => {
      if (reported.has(offset)) return;
      const token = classTokenAt(source, offset);
      if (rule === "interaction-state" && /(?:^|:)hover:bg-/.test(token)) return;
      if (
        sizingRules.has(rule) &&
        sizedControls.has(containing(offset)?.name) &&
        controlSizeClass.test(token)
      )
        return;
      if (!isBespokePart(file, rule, { text: token })) add(rule, offset);
    });
  for (const match of source.matchAll(hoverBackground)) add("hover-bg", match.index);
  return findings;
}

/* ---------- tree, baseline, comparison ---------- */

export function listSources(root) {
  const out = [];
  const walk = (directory) => {
    for (const entry of fs.readdirSync(path.join(root, directory), { withFileTypes: true })) {
      const file = `${directory}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules") walk(file);
      } else if (/\.(?:tsx?|css)$/.test(entry.name)) out.push(file);
    }
  };
  walk("src");
  return out.sort();
}

export function readTree(root, overrides = new Map(), catalog = loadCatalog(root)) {
  const sources = new Map();
  for (const file of listSources(root))
    sources.set(file, fs.readFileSync(path.join(root, file), "utf8"));
  for (const [file, text] of overrides) sources.set(file, text);
  // Tailwind's default theme variables (--text-xs, --radius-md, --spacing…) are real definitions.
  const theme = [root, defaultRoot]
    .map((base) => path.join(base, "node_modules/tailwindcss/theme.css"))
    .find((file) => fs.existsSync(file));
  if (!theme)
    throw new Error("UI drift needs installed dependencies (node_modules/tailwindcss/theme.css)");
  return {
    sources,
    definitions: collectDefinitions(sources, fs.readFileSync(theme, "utf8"), catalog),
  };
}

export function countFindings(findings) {
  const counts = {};
  for (const { file, rule } of findings) {
    counts[file] ??= {};
    counts[file][rule] = (counts[file][rule] ?? 0) + 1;
  }
  return counts;
}

export function sortedCounts(counts) {
  return Object.fromEntries(
    Object.keys(counts)
      .sort()
      .filter((file) => Object.keys(counts[file]).length)
      .map((file) => [
        file,
        Object.fromEntries(
          Object.keys(counts[file])
            .sort()
            .map((rule) => [rule, counts[file][rule]]),
        ),
      ]),
  );
}

export function readBaseline(root) {
  const file = path.join(root, baselineFile);
  if (!fs.existsSync(file)) return null;
  const baseline = JSON.parse(fs.readFileSync(file, "utf8"));
  if (baseline.schemaVersion !== 1 || typeof baseline.counts !== "object")
    throw new Error(`Unsupported ${baselineFile}`);
  return baseline.counts;
}

/** Buckets above baseline (regressions) and below it (improvements), for the given files. */
export function compareCounts(current, baseline, files) {
  const regressions = [];
  const improvements = [];
  const scope = files ?? new Set([...Object.keys(current), ...Object.keys(baseline)]);
  for (const file of scope) {
    const now = current[file] ?? {};
    const before = baseline[file] ?? {};
    for (const rule of new Set([...Object.keys(now), ...Object.keys(before)])) {
      const a = before[rule] ?? 0;
      const b = now[rule] ?? 0;
      if (b > a) regressions.push({ file, rule, baseline: a, count: b });
      else if (b < a) improvements.push({ file, rule, baseline: a, count: b });
    }
  }
  const order = (x, y) => x.rule.localeCompare(y.rule) || x.file.localeCompare(y.file);
  return { regressions: regressions.sort(order), improvements: improvements.sort(order) };
}

/** Marks findings whose line text is not present (as often) in the HEAD version of the file. */
function markNew(root, file, findings, definitions) {
  let previous;
  try {
    previous = execFileSync("git", ["show", `HEAD:${file}`], {
      cwd: root,
      encoding: "utf8",
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch {
    return findings.map((finding) => ({ ...finding, fresh: true }));
  }
  const remaining = new Map();
  for (const old of scanFile(file, previous, definitions)) {
    const key = `${old.rule}|${old.text}`;
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  return findings.map((finding) => {
    const key = `${finding.rule}|${finding.text}`;
    const left = remaining.get(key) ?? 0;
    remaining.set(key, left - 1);
    return { ...finding, fresh: left <= 0 };
  });
}

function treeCatalogFindings(sources) {
  if (!catalogModule?.catalogFindings) return [];
  const entries = [...sources]
    .filter(
      ([file]) =>
        /^src\/shared\/ui\/[^/]+\.tsx$/.test(file) &&
        !isTestPath(file) &&
        !/Specimen|ControlBehaviorMatrix|\/icons\.tsx$/.test(file),
    )
    .flatMap(([file, source]) => catalogModule.readUiCatalogSource(file, source));
  return catalogModule.catalogFindings(entries, sources);
}

/** Programmatic entry for local checks; overrides contain source blobs and files limits comparison. */
export function checkUiDrift({ root = defaultRoot, overrides = new Map(), files, catalog } = {}) {
  const baseline = readBaseline(root);
  if (!baseline)
    return {
      success: true,
      skipped: `${baselineFile} is missing`,
      regressions: [],
    };
  const { sources, definitions } = readTree(root, overrides, catalog);
  const targets = files
    ? [
        ...new Set(
          [...files]
            .filter((file) => scopeOf(file))
            .flatMap((file) => [file, ...(definitions.modulesByImporter.get(file) ?? [])]),
        ),
      ]
    : [...sources.keys()];
  const findings = targets.flatMap((file) =>
    sources.has(file) ? scanFile(file, sources.get(file), definitions) : [],
  );
  findings.push(
    ...treeCatalogFindings(sources).filter((finding) => !files || targets.includes(finding.file)),
  );
  const current = countFindings(findings);
  const result = compareCounts(current, baseline, files ? new Set(targets) : undefined);
  const details = result.regressions.map((bucket) => {
    const items = findings.filter((item) => item.file === bucket.file && item.rule === bucket.rule);
    return { ...bucket, items: markNew(root, bucket.file, items, definitions) };
  });
  return { success: details.length === 0, ...result, regressions: details, findings, current };
}

export function formatRegressions(regressions) {
  const out = [];
  let rule = null;
  for (const bucket of regressions) {
    if (bucket.rule !== rule) {
      rule = bucket.rule;
      out.push(`\n${rule}: ${rules[rule]}`);
    }
    out.push(`  ${bucket.file}: ${bucket.count} (baseline ${bucket.baseline})`);
    const fresh = bucket.items.filter((item) => item.fresh);
    const shown = fresh.length ? fresh : bucket.items;
    for (const item of shown.slice(0, 12))
      out.push(`    ${item.file}:${item.line}${fresh.length ? " new" : ""}  ${item.text}`);
    if (shown.length > 12) out.push(`    … ${shown.length - 12} more`);
  }
  return out.join("\n");
}

const folderOf = (file) =>
  /^src\/(?:features|app)\/[^/]+/.exec(file)?.[0] ??
  (file.startsWith("src/styles/") ? file : "other");

export function formatReport(findings) {
  const byRule = new Map();
  const byFolder = new Map();
  for (const { file, rule } of findings) {
    byRule.set(rule, (byRule.get(rule) ?? 0) + 1);
    const folder = folderOf(file);
    byFolder.set(folder, (byFolder.get(folder) ?? 0) + 1);
  }
  const table = (map) =>
    [...map]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([name, count]) => `  ${String(count).padStart(5)}  ${name}`);
  const top = [];
  for (const rule of Object.keys(rules)) {
    const perFile = new Map();
    for (const item of findings.filter((finding) => finding.rule === rule))
      perFile.set(item.file, (perFile.get(item.file) ?? 0) + 1);
    if (!perFile.size) continue;
    top.push(`\n${rule} (${byRule.get(rule)}): ${rules[rule]}`, ...table(perFile).slice(0, 10));
  }
  return [
    `UI drift report: ${findings.length} findings`,
    "\nPer rule:",
    ...table(byRule),
    "\nPer folder:",
    ...table(byFolder),
    "\nTop 10 files per rule:",
    ...top,
    "",
  ].join("\n");
}

function parseArguments(args) {
  const options = { files: null };
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    if (argument === "--update-baseline") options.update = true;
    else if (argument === "--ratchet") options.ratchet = true;
    else if (argument === "--report") options.report = true;
    else if (argument === "--files") {
      options.files = [];
      while (index + 1 < args.length && !args[index + 1].startsWith("--"))
        options.files.push(args[++index].replace(/\\/g, "/").replace(/^\.\//, ""));
    } else throw new Error(`Unknown option: ${argument}`);
  }
  return options;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const root = defaultRoot;
  try {
    const options = parseArguments(process.argv.slice(2));
    if (options.update || options.ratchet || options.report) {
      const { sources, definitions } = readTree(root);
      const findings = [...sources].flatMap(([file, text]) => scanFile(file, text, definitions));
      findings.push(...treeCatalogFindings(sources));
      if (options.report) process.stdout.write(formatReport(findings));
      if (options.update || options.ratchet) {
        const previous = readBaseline(root);
        let counts = sortedCounts(countFindings(findings));
        // --ratchet only lowers buckets, so another writer's new drift is never accepted by accident.
        if (options.ratchet) {
          if (!previous) throw new Error(`--ratchet needs an existing ${baselineFile}`);
          const lowered = {};
          for (const [file, perRule] of Object.entries(previous))
            for (const [rule, count] of Object.entries(perRule)) {
              const now = Math.min(count, counts[file]?.[rule] ?? 0);
              if (now > 0) (lowered[file] ??= {})[rule] = now;
            }
          counts = sortedCounts(lowered);
        }
        const { regressions, improvements } = compareCounts(counts, previous ?? {});
        fs.writeFileSync(
          path.join(root, baselineFile),
          `${JSON.stringify(
            {
              schemaVersion: 1,
              purpose:
                "Existing UI drift counted per file and rule by scripts/checks/check-ui-drift.mjs. Counts may only fall; regenerate with --update-baseline after reducing them.",
              counts,
            },
            null,
            2,
          )}\n`,
        );
        console.log(
          `Wrote ${baselineFile}: ${Object.values(counts)
            .flatMap(Object.values)
            .reduce(
              (sum, count) => sum + count,
              0,
            )} findings in ${Object.keys(counts).length} files ` +
            `(${improvements.length} buckets lowered, ${regressions.length} raised).`,
        );
        for (const bucket of previous ? regressions : [])
          console.log(
            `  raised ${bucket.file} ${bucket.rule}: ${bucket.baseline} -> ${bucket.count}`,
          );
      }
    } else {
      const result = checkUiDrift({ root, files: options.files ?? undefined });
      if (result.skipped) console.log(`UI drift check skipped: ${result.skipped}`);
      for (const bucket of result.improvements ?? [])
        console.log(
          `improved ${bucket.file} ${bucket.rule}: ${bucket.baseline} -> ${bucket.count}`,
        );
      if (result.improvements?.length)
        console.log(
          "Run node scripts/checks/check-ui-drift.mjs --update-baseline to lock these in.",
        );
      if (!result.success) {
        console.error(
          `New UI drift (counts above ${baselineFile}):${formatRegressions(result.regressions)}`,
        );
        console.error(
          "\nUse the shared primitive/token for these lines. Only an owner-approved exception may be accepted with --update-baseline.",
        );
        process.exitCode = 1;
      } else if (!result.skipped)
        console.log(`UI drift: no new findings (${result.findings.length} baseline-tracked).`);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
