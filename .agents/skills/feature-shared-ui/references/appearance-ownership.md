# Appearance ownership

Feature code places things; the shared component decides how they look. In `src/features` and
`src/app` (CSS, CSS modules, `className` and `style`) the rules below are enforced by
`check:ui-drift`, one rule each. They ban properties, not component names: the component to use
comes from the catalog.

| Not written in feature code                                                | Use                                            |
| -------------------------------------------------------------------------- | ---------------------------------------------- |
| Font size, weight, line height, letter spacing, text color                 | `Text`                                         |
| Border, outline, radius, background, shadow                                | `Surface`, `Divider`, `FieldGroup`, `Badge`    |
| `:hover`, `:active`, `:focus*`, `[aria-selected]` and their class variants | shared interaction states                      |
| Height, minimum height or padding on a control                             | the control's size prop                        |
| Truncation and line clamp                                                  | `Text truncate`, `ClampText`, `MiddleTruncate` |
| Transition and animation                                                   | `Motion`                                       |
| Scrollbar styling                                                          | `ScrollArea`                                   |
| A CSS property in `style={{ ... }}`                                        | custom properties only                         |
| A literal gap, padding or margin off the spacing scale                     | `var(--space-*)`                               |
| Icon size and stroke                                                       | icon size roles                                |

Rule names and text are generated in [rules.md](../../../../docs/reference/rules.md) (ui-drift section); this page does not copy them.

- Layout is free: `display`, `grid`, `flex`, `gap`, `margin`, `width`, `overflow` and alignment
  belong to the feature.
- Spacing: the semantic `var(--ui-space-*)` steps and `var(--ui-list-gutter)` are the preferred form;
  `var(--space-*)` is always allowed. Only a literal off the
  scale is reported: a bare px/rem value other than 0, 2, 4, 6, 8, 10, 12, 14, 16, 20, 24, 32, 40 or 48
  px, or a Tailwind step other than 0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 5, 6, 8, 10, 12.
- Classes are read from `className`-like attributes, properties and variables and from the
  arguments of `cn(…)`/`clsx(…)`, whatever the result is named.
- A clickable row or card is `Button variant="item"`, or `ActionHost` when it carries inline
  actions; a hover fill written in feature CSS is not a way to make one.
- No matching role or variant: add it to the shared component (or write a new one), regenerate
  the catalog, then use it. Never solve it in the feature and never invent a component name.
- Migrating existing code: behavior, ids, `aria-*`, `data-*` and test ids stay. Tests are
  updated, not deleted. Do not start a migration that needs a component the catalog does not
  have yet; see "Migration" below.
- The rules skip the bespoke surfaces listed by file path in
  `scripts/checks/ui-drift-appearance.mjs` (transcript and markdown output, chat composer editor,
  terminal, code and diff editors, document and media viewers, appearance previews, drawn scenes); every other
  drift rule still applies there. A toggle, menu or toolbar next to such a surface is an ordinary
  control and is not listed. Adding a file to the list is an owner decision. A single deliberate
  rule, selector or ink inside an ordinary file goes in `bespokeParts` instead (see "Deliberate exceptions").
- Breakpoints (`@media`, `@container`) have no shared step list yet and are not checked.

## Models

Wherever the app shows an AI model (select or filter option and trigger, table row, chart legend,
badge, tooltip, setting, form), the user sees the provider icon plus a readable name, never a bare
raw id and never a model without its icon.

- Name: `modelDisplayName(id, harness?)` (`features/sessions/public/modelDisplayName`). The catalog's
  display name first; for an id no catalog knows, a name derived from it (`claude-haiku-4-5-20251001`
  becomes "Claude Haiku 4.5"). Do not format ids by hand and do not add a second naming scheme.
- Icon plus name: `ModelLabel` (`features/sessions/public/ModelLabel`). In a select, filter or menu
  option use `icon: <ModelLabel model={id} harness={harness} iconOnly />` with the readable `label`.
- The stored and submitted value stays the raw id. Search matches the readable name and the raw id:
  pass the id as the option's `keywords` or use `modelSearchText`. Do not put the raw id in `meta`,
  `description` or a tooltip.
- A line that already shows the same provider's icon beside the name needs no second icon.

Review, because no rule can see it: empty, loading and failure states are `EmptyState`,
`LoadingText`, `Skeleton` and `FailureState`. The rules catch the known shapes (a loader icon as
a spinner, `role="alert"`, `aria-live`, unguarded `animate-spin`); a hand-written "nothing here"
block or a text-only "Loading…" passes them and must be caught in review.

## Popup lists

Every shared popup list (Select, SearchableSelect, DropdownMenu and its submenus, ContextMenu, Combobox,
MorphSelect, ExpandingSearch, PickerPopover) follows one sizing rule. It lives in `Popover` and the
Arc primitives; feature code never restates it.

- Every option row is one line. The popup is as wide as its longest primary label: the trigger width
  (or the component's `width`/`panelWidth`) is the floor, not the width. It may be wider than the
  trigger and than the popover or dialog it opened from.
- The cap is `POPUP_MAX_WIDTH` (800px, `src/shared/lib/popover.ts`) and never more than the viewport
  minus its padding. Only a label longer than that wraps or ellipsizes, as its row does today.
- `Popover` takes `minWidth` for a list and `width` for a fixed panel (form, filter, details card).
  A feature never passes `width` to a list popup, and never sets `inline-size`, `max-inline-size` or
  `white-space` on a popup or its rows.
- Secondary text (descriptions, a menu `header`) sets `contain: inline-size`, so it fills the width the
  label chose and never widens the popup. Short right-aligned hints count as part of the row.

- Semantic containers with inherited type use `Text as="section"`, `as="ul"`, `as="ol"`, `as="header"`, `as="footer"`, `as="nav"`, `as="aside"` or `as="main"`.
- Preformatted output with inherited or relaxed line height uses `OutputBlock leading="inherit"` or `leading="relaxed"`.

Decisions that hold for every migration of existing feature code to `Text`, `ScrollArea` and
`Motion`:

- Order: typography first, then scrollbars and motion.
- Nothing grows: pick the role equal to the old value, or the nearest smaller one. Never round up.
- Line height 1.6 becomes `leading="normal"` (1.5), not `relaxed` (1.625).
- Truncation: one line is `Text truncate`, several lines are `ClampText`, a path or id is
  `MiddleTruncate`. A clamp that had no "Show more" migrates with `expandable={false}`.
- `ScrollArea` is required only where the scrollbar itself is touched (hidden bar, stable gutter).
  A plain `overflow` is layout: it stays in the feature and is not migrated.
- Text whose size came from a CSS rule but whose line height came from the container keeps it
  with `leading="inherit"`.
- `Text` is also `li`, `label`, `strong`, `em` and `figcaption`; keep the element kind.
- A literal in the monospaced face is `Code`; preformatted command or log output is
  `OutputBlock`; added and removed line counts are `DiffStat`; a change letter or a changed line
  is `Text tone="added"` or `tone="removed"`.
- A shared component that renders its own text (`Timestamp`, `MiddleTruncate`, `LiveText`) takes
  `size` and `tone`; do not pass type classes in `className`.
- No size outside the type scale (micro 11px, caption 12px, secondary 13px, body 14px). Text in
  another size stays as it is until its design is decided.
- `Motion` adds an element. Inside a flex or grid container the new box takes the place of the
  child, so check that the layout is unchanged before migrating; when it cannot be kept, leave
  the finding in the baseline.

## Deliberate exceptions

Findings the shared components do not cover stay in the baseline on purpose; each needs an owner
decision (a new variant, a new component, or a bespoke-surface entry) before it can be migrated.
Current counts come from `node scripts/checks/check-ui-drift.mjs --report`, never from this page.

`bespokeParts` in `scripts/checks/ui-drift-appearance.mjs`
exempts only what an entry names (file, rules, a selector of the CSS chain or a class token), each
with a one-line reason; the rest of the file still counts. The classes:

- One-off or drawn animations: the prompt outline wave, composer tip reveal, settings reveal flash,
  session card dwell ring, star prompt dismiss, voice launcher dot and side slides, chat delivery,
  queue and context charge keyframes, the new-feature dot ping.
- Markup that is not rendered by a shared component or the feature: `AgentMarkdown` descendant
  rules, DOM nodes built inside CodeMirror, Joyride overrides.
- Appearance specimens whose TSX is already a bespoke surface (sidebar row, scrollbar, theme).
- Product colours of one feature, not a text tone: skill, mention, orchestration, attachment chip,
  presence, social activity and terminal suggestion inks; the voice visualizer's drawn inks.

## Component families

Same job means the same shared component and appearance. A distinct component needs a distinct job.
Import wrappers from `src/shared/ui/*`; Arc primitives and native-popup internals belong behind those
wrappers, and product code never imports `src/shared/ui/arc/*` (`registry-import`). Overlay frames
(ground, edge, shadow, radius) are the shared floating tokens: features pass no frame paint, frost
or palette through `className`, `panelStyle` or glass hooks. A missing look is a variant of the
shared component (`Button` chip, `SectionLabel` rail, `RadioGroup` `tileLayout`, `PaneHeader`
`primaryAction`/`overflow`), never feature styling. Only canonical shared overlay owners listed in `floatingSurfaceOwners` position floating
surfaces: `Popover`, `Modal`, `Sheet`, `ImageLightbox`, `ToastRegion` and the explicit OS-window
owners. Dialog, sheet and media owners use the shared overlay stack; toast owners use its menu
layer. This does not permit feature portals or legacy self-positioned notices. Features use
`Popover`, `Modal`, `Sheet`, `Tooltip`, `Select` or `DropdownMenu`.

Every exported shared component, including internal parts, declares `@group` and `@use`. When a group
has siblings, `@avoid` or `@replaces` names a sibling so the catalog explains the choice. An unused
export is removed; runtime entry points may use `orphanAllowlist` only with a reason for each entry.
Tests and specimens do not count as product consumers.

Use `Spinner`/`LoadingText`/`Skeleton` for loading, `ProgressBar` for progress, `Badge` for chips,
`Tabs`/`SegmentedControl` for choices and `Tooltip`/`OverflowTooltip` instead of native `title`.
The existing loading, native-control, surface and interaction rules also reject these known recipes.
Catalog metadata and orphan debt share `ui-drift-baseline.json`; both catalog and drift checks reject
new debt. Baselines only fall; a new or widened rule needs a reasoned baseline approval when it records
existing debt. Regenerate the catalog after changing component JSDoc.

## Container states

- List/picker: `EmptyState size="inline" context="list"`, no decorative icon; inline `LoadingText` or `Skeleton`; `FailureState size="inline"` with retry.
- Panel/group: `EmptyState context="panel"`, title + one action; `LoadingText layout="fill"` or skeleton; `FailureState context="panel"` with promise-returning `onRetry`.
- Page: `context="page"`; fill `LoadingText` or lazy `SurfaceLoading`. Replace content, keep header.
- States are exclusive; Retry follows failure. Keep refresh data; errors use `InlineError`. Filtered empty: `kind="filtered"` + `onReset`. No duplicate header actions; explanations use info.

## UI rounds

Start from DESIGN.md "Review checklist" and `decisions.md`; route each finding to a shared component default, token, shared composition or a local layout fix, in that order. Change a default once instead of auditing and patching screens one by one. A round adds no net shared vocabulary (DESIGN.md "Admission gate", `pnpm check:ui-vocabulary`) and is accepted on rendered archetype screenshots in both themes, not on rule or finding counts. Write any reversed rule into DESIGN.md and `decisions.md` in the same change; round folders under `temp/local/` hold evidence only.
