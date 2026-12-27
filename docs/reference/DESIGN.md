---
version: alpha
name: bycoda
description: A compact, quiet workspace for conversations, projects and agent work.
---

# bycoda design language

## Overview

bycoda puts the conversation, current work and next useful action first. Its
interface is compact, neutral and quiet, with familiar controls, readable type
and precise alignment. Apple-inspired clarity means removing repetition and
competing emphasis while keeping every capability discoverable.

This document states product rules only. The owner decisions behind them are kept
in each owning feature's `references/decisions.md`, and token names and values
live in the desktop design system.

Apply this product language through the [desktop design system](ui-design-system.md)
and the native mobile design system (`mobile/docs/reference/design-system.md` in the separate mobile repository).
Keep their platform-specific controls, geometry and behavior; consistent intent
does not require copying desktop controls into a touch interface.

## Product-wide redesign outcome

Provenance: feature-workbench-design decisions.

The outcome is a coherent product-wide visual and interaction redesign, with
the reference app as a quality reference. Evaluate complete screen and control groups:
navigation, task hierarchy, content layout, surfaces, typography, controls,
collections, overlays, scroll ownership and operation states together. Every
shared family and feature-local composition belongs to the coverage inventory.
Existing native and mobile surfaces retain their platform conventions and need
explicit mapping rather than implied acceptance from desktop changes.

A closed defect, token substitution, smaller padding or successful compiler run
does not by itself deliver this outcome. Existing implementations may be reused
when they meet the target; changes must still produce the intended hierarchy in
real application consumers. Preserve all capabilities, drafts, permissions,
accessibility, theme/font/scale/density preferences and recovery behavior.

The approved direction remains compact tools/lists, more comfortable reading
and forms, neutral semantic surfaces, restrained accent, fewer decorative boxes
and clear pane/input/selection/focus/drag boundaries. Use the existing Arc
adapters and shared theme to establish one control and composition language.
Do not introduce marketing typography, decorative textures, another UI library
or new product defaults as an interpretation of higher quality.

Each change states its target composition as well as its source gaps. Design
acceptance covers the whole surface and its states, checked in real light and
dark consumers at desktop and narrow widths, with independent review. Shipping
source and accepting the design are separate states: a surface is not visually
accepted because its source landed or because it was marked done.

## Colors

### Canvas first

Provenance: feature-appearance decisions.

The ground is pure black in dark mode and pure white in light mode by default,
and every ordinary surface shares it. Project rail, sidebars, chat and transcript
areas, assistant chat, settings pages and their groups, collection lists, detail
panes and empty states are the canvas, with hairline borders or spacing as
separation. Nothing ordinary gets a gray fill, a mid-gray panel layer or a card
tone of its own.

Raised surfaces are reserved for: floating surfaces (menus, popovers, dialogs,
toasts), the composer writing area, code/terminal/log viewers, inputs, and the
hover/selected/drag states that already have roles. Appearance previews and danger
zones keep their status tone. Tinted canvas and custom surface colors keep the same
hierarchy one step above their own ground.

Settings dialogs use a visible outer frame, a divider between navigation and content,
and a header that shows the current page. Keep empty-state actions and the save bar in
the editor's content column so the next step and its result read together.

Background tone offers Pure (the default) and Tinted. A new install starts in dark mode on
the pure ground with the dot grid scene, which ripples softly until a reply streams, and
without the agent crew. Under Pure, the window, rail, sidebars, chat, side
panels, editor and terminal share one pure ground. Derived layers (surfaces, text,
borders) keep their steps above that ground, and floating surfaces (menus, popovers,
dialogs, toasts) always tint with the active theme rather than falling back to flat gray.
Native glass keeps its own opacity settings and tints with the active canvas.

Build hierarchy with neutral surfaces, text contrast and restrained emphasis.
Use the user's accent for intentional emphasis and semantic status colors for
actual information, success, warning and failure. Keep action hierarchy separate
from its meaning: a destructive action does not automatically become primary.

Consume the shared semantic surface, text, border, focus and interaction roles.
Define a genuinely new role in the owning theme for every supported appearance;
do not invent a palette, color mixture or opacity recipe in a feature.

Preserve light, dark, system mode, custom accents and existing appearance
preferences. Keep focus, essential boundaries and text readable on their actual
backgrounds. Pair status color with a label or meaningful icon.

## Typography

Use the shared interface and code font roles and retain the user's font and
scale preferences (`interfaceTextSize` supports 11–20 px). Type has two main chrome steps:
chrome (rows, Settings navigation, rail section headers, toolbars, labels) uses the
secondary role (14 px) and metadata/helper captions use the caption role (12 px); reading
text (messages, documents, form prose) uses the body role (14 px). Title and heading roles
mark the page or dialog heading. Allowed weights are regular (400), medium (500), and
semibold (600) for active tabs, headings, and selected session rows. Unselected rows,
collapsed groups/folders, and resting neutral icons use the muted ink role (`--ui-text-muted`,
74% in dark mode) and lift to primary on hover/selection. Standard icons use 1.5 px stroke;
shell chrome icons (`SidebarTools`, `SidebarAccountFooter`, `TitleBar`) and rail section
marks use `icon-md` (16 px). Row-level `Saving…`/loading indicators render inline beside
the row control rather than inserting a second line that shifts surrounding rows. Keep
changing numbers tabular. Do not shrink required labels or content to make a toolbar fit,
or import marketing typography into the workbench.

## Layout

Provenance: feature-workbench-design decisions.

The project rail uses one neutral ground. Its tools fill the available rail width
without an inner raised tray, decorative frame or an unrelated surface color.
Collapsed section headings use a tight shared rhythm; spacing after expanded
content is a separate role. Section add and overflow actions occupy one aligned
trailing slot. These overflow actions remain visible and keyboard discoverable;
do not globally change unrelated inline-action reveal behavior. Development build
identity belongs in the lower-left footer as a compact semantic status label or
icon with a useful accessible name, including the collapsed/hidden-rail fallback.

Settings presentation follows the task. Ordinary preferences use a bounded shell
with the workspace context retained behind it; list/detail workspaces such as
Skills use a wide, maximize-capable shell. Analytics and collection managers may
also use the wider presentation. A universal narrow content column inside a
full-window replacement leaves unnecessary empty space and does not satisfy this
direction. Reuse the existing overlay/focus/navigation owners, retain the same
mounted page across maximize/restore and preserve drafts, selected items, search
targets and return navigation. Narrow windows may use the viewport and the
existing category picker. Specific dimensions remain implementation proposals.

Give each surface a clear purpose and keep its heading, content and actions
aligned. Keep toolbars and lists compact; give reading and form areas more
breathing room through line height, field grouping and spacing. This contrast
is the default composition, while the user's shared density, type and scale
preferences remain authoritative. Do not fake it with screen-specific control
sizes. Adapt interactive targets to the platform without widening every desktop
toolbar to match a touch example.

Keep frequent actions direct and secondary commands in the existing menu system.
Put collection filters in a named compact trigger with an active indication and
reset. Optional explanations belong in help or disclosure; labels, validation,
approval state, connection failures and recovery remain visible. Appearance
preferences retain their existing always-visible sections, including advanced
fields.

Use disclosure for meaningful optional detail, not for a single short fact that
is cheaper to read directly. Keep ordinary dates and current values inline.
Render diagnostic disclosure only when its extra content exists; keep actionable
failures, uncertainty, prerequisites and consequences visible beside the task.

Use the shared spacing rhythm and a consistent content gutter. Let rows and
panels shrink without hiding useful controls. Bound long text, tables, logs and
editors within their surface; preserve the intended content scroll region and
the user's drafts when panels resize or navigation changes.

### Make ownership and boundaries readable

Keep navigation, the current content, its actions and application-wide status
visually distinguishable. A user should be able to identify the current task,
its execution location and the next action without interpreting several unrelated
rows. Give each control group one clear purpose and keep its status with it.

Independent panes, resize edges, overlays and editable areas need a persistent,
readable boundary in their resting state. Strengthen a shared separator or surface
role when spacing alone leaves ownership ambiguous. Check both themes and custom
appearance settings; hover must not be required to discover where a region ends.

## Elevation & Depth

Provenance: feature-workbench-design decisions (navigation and focus); feature-appearance
decisions (background tone); feature-chat-composer decisions (composer surface);
feature-settings decisions (groups).

The project rail and sidebars share the chat canvas in light, dark and custom
themes; pane borders provide the separation. Navigation is not a separate gray
layer. Order the layers as canvas and navigation together, then reading and form
surfaces, then floating surfaces. Muted fields, hover, selection, group colors and
pane borders keep their own roles. Native glass keeps its shared base tint,
independent sidebar and main opacity settings, and its light-mode opaque policy.

On the Pure background the chat composer writing area is one quiet step above the
ground, slightly lifted in dark mode and faintly tinted in light mode, with its
border keeping the writing area distinct.

Settings groups sit on a subtly raised surface with a thin rounded border and
hairline dividers. Compact layer editors stay flat.
Inputs, selected rows, focus rings and drag targets keep their own boundary roles.
Appearance previews, danger zones and code or path views stay colored or filled.

Floating surfaces (menus, popovers, dialogs) are distinguished from the work
beneath them by shared floating treatments. Preserve existing glass and background
preferences while keeping content and focus readable; effects do not replace task
hierarchy.

Make separation clear before reducing containment. Separate ordinary sections
primarily with spacing and subtle surface-tone differences.
Use alignment and type to reinforce hierarchy; reserve boxes and borders for
real task grouping, structural separation or an interaction that needs a visible
boundary. Keep input, selection, focus and drag boundaries distinguishable.
Do not add nested cards, repeated headers or decorative boxes around ordinary
content.

Do not introduce a surrounding focus frame or decorative edge stripe on a large
composer, panel, card or row. Use the owning surface, text/icon emphasis and
caret to convey the relevant state. Pointer interaction shows no focus visuals at
all; only keyboard (Tab) navigation and forced-colors mode show a subtle local focus
cue. Treat required input/drag/resize and system high-contrast
boundaries separately. Do not wrap a composer's subordinate workspace toolbar
in another attached outline. Apply this rule to screen compositions and shared
controls together rather than inventing an edge treatment on each screen.

## Shapes

Keep controls, panels and floating surfaces in their existing shared shape
families. Choose an intentional shared variant rather than restyling the same
control independently on each screen. Icon-only actions retain a full usable
target and an accessible name. Use a tooltip for a shortcut, reason or detail.
Use the Button chip variant for compact selectors that show an icon and a readable value;
at rest it is icon and text on the canvas, and it gains a fill only while open or
set to a non-default value.

### Messages, hints and variants

Provenance: owner decision 2026-11-23 (`feature-shared-ui/references/decisions.md`).

- **One fact, one owner.** A message has one owner: the field, the row, the form
  footer, a pane banner or one toast. Never repeat it in another channel or in a
  tooltip, and an operation's retry updates its own card. In-flight action progress
  belongs on the initiating `Button` (`loading` with `loadingLabel`), never repeated
  in a sibling running `StatusBadge`, `StatusText` or `LoadingText` (enforced by
  UI drift `duplicate-feedback-channel` and browser contract `expectSingleBusyOwner`).
- **Name versus hint.** An icon-only action needs an accessible name (`label`); that
  name is not a tooltip. A tooltip appears only when it adds a shortcut, a reason or
  detail. Familiar icons (close, add, search, settings) get no tooltip.
- **Disabled reasons** only for a non-obvious cause with no visible explanation next
  to the control. A visible message is associated with the control, not repeated.
- **No inline help paragraphs.** Optional help sits behind an info (ⓘ) control on
  demand; required validation, consequences and recovery stay visible. Delete a
  redundant sentence before turning it into another info button.
- **Variants, not feature styling.** Pick `Button` chip, `SectionLabel` rail,
  `RadioGroup` tiles with `tileLayout`, or `PaneHeader` `primaryAction` and
  `overflow`. A narrow pane keeps one short primary action and moves the rest into
  overflow; it never changes density.
- **Opaque, theme-bound overlays.** Modal, Sheet, Popover, menus, tooltips, toasts and
  native popups share one floating ground, edge, shadow and radius. No private frost,
  palette or per-feature frame.

## Components

### One component system

Provenance: feature-shared-ui decisions (2026-11-15).

The product has one component language. A shared component, an adapted Arc source,
a native window and a feature's special component all follow the same control,
feedback, container, type, icon, state and motion spec in the desktop design system.
A component that does a different job may look different, but it is built from the
same roles and parts; a second recipe for the same job is a defect. Native OS dialogs
are kept only for boot and updater fatal errors, file pickers and menus that a popover
cannot fit.

- **Quiet default.** A resting row, chip, toolbar item or button is text on the
  canvas. A border, fill, colour, badge, icon tint or second line is earned by state:
  working, needs input, error, selected, or a non-default safety mode. Those states
  never lose their emphasis to make a screen quieter.
- **Two steps of everything.** Two text sizes for chrome and one for reading (see
  Typography), two weights, three button looks (primary, outline, ghost) and one row
  height per list. Other Button variants place an action in a structure (item, tab,
  link); they are not additional looks.
- **One name per job.** One component, one prop and one token serve one purpose. A
  second component, prop or token for a job that already has one is a defect; merge
  them rather than choosing between them per screen.

The quiet look comes from the shared component's default. Feature code places
components; it does not restyle them. When a look is wrong on many screens, change
the component default once instead of auditing screens one by one.

### Admission gate

The shared vocabulary may only shrink. `pnpm check:ui-vocabulary` counts shared
components, their props, style tokens, font-size and radius roles and feature CSS
lines, and fails when a total rises above its baseline.

- A new shared component, variant, prop or token is admitted only when the same
  change shows three call sites in two features and deletes something of equal
  weight (a component, variant, prop or token).
- A look one feature needs stays in that feature as layout: placement, gap and
  order, built from shared components and roles. It does not become a shared variant.
- Judge a UI round by rendered screenshots of the screen archetypes in both themes,
  not by rule or finding counts. A lower count with a worse screen is a regression.
- Fix a recurring look by changing the shared default; do not run screen-by-screen
  audit waves that patch each consumer.

### Choose the interaction for the task

Decide whether the user is executing a command, setting a value, switching a view
or navigating before choosing a control. Use visible choices when comparison
matters, searchable selection for growing named collections, and explicit free
entry where custom values are supported. Preserve capabilities rather than old
button counts or element tags.

Use SegmentedControl for two to four fixed choices with English labels of at most
12 characters. Use Select for longer labels, more choices or data-driven options,
and SearchableSelect for more than 12 choices or growing lists. DropdownMenu runs
commands. SegmentedControl switches to Select when labels exceed the available
width and returns to segments once there is at least 8 px of spare space.
Compact equal-column controls keep their compact layout.

Reuse the shared platform adapters and existing owners; a new shared component,
variant or prop passes the admission gate above. Keep domain data,
validation, permissions and operation state in their feature owners. Desktop
Arc source is an implementation resource, not a second application theme.

### Two conversation layouts

Provenance: feature-assistant decisions (messaging layout) and feature-sessions-sidebar
decisions (transcript layout).

The product has exactly two conversation layouts; do not invent a third per screen.

- Messaging layout: the personal assistant chat, social direct messages and any
  person-to-person or person-to-assistant thread. The owner's messages sit on the
  right, the other party on the left, in bounded-width bubbles one quiet step above
  the canvas. Day separators, a small time under each bubble, a compact composer at
  the bottom; Enter sends, Shift+Enter breaks a line. Voice and send are separate
  controls that never overlap.
- Transcript layout: agent and coding sessions. A bounded reading column (default
  52rem, the user's width and surface preferences win); messages sit directly on the
  pane without a fill by default, and Appearance can add a bubble or a reading surface;
  the user's prompt is on the right, agent output is full-width text on the left, one step (15/14) above
  the interface body. Tool and command steps are single-line summaries with details on
  demand, led by their outcome mark and drawn without rails; active work and approvals
  always visible. When a turn settles, its short progress notes fold with the work, while
  questions and structured messages stay in the reply. What a message carries is laid out by
  count: one image keeps its shape, more form one mosaic of at most six tiles, and four or
  more files form one list. Red marks only the failed step's icon and result.

Both keep drafts, attachments, selection and scroll position; both use the shared
composer owner for text entry.

### Badges and status tones

Provenance: feature-shared-ui decisions.

- A badge, tone or tint reports a state; it never decorates a resting row. Static
  facts (kind, origin, model, a default setting) are plain text or an icon with a
  label, not a badge.
- Counts beside text use frameless `Badge variant="count"` at the surrounding
  caption height.
- Counts on icons use `CountBadge` in the icon-only `Button` badge slot. The
  pill sits above the icon box's top edge and never overlaps the glyph. Its
  solid semantic fill and opaque theme ring separate it from the backdrop.
  Counts above 99 display as `99+`. The button exposes the exact
  count to assistive technology.
- A pending question or approval uses the warning tone, not the information tone;
  it is a request for the owner's attention, not a notice.
- Running work shows an accent dot or activity icon beside its title. No colored
  edge stripe on rows, cards or panes to indicate running, draft or selected state.
- Information, success, warning and failure tones are reserved for real status and
  always come with a label or meaningful icon.

### Permission, readiness and activity are three states

Provenance: feature-settings decisions.

Opening a settings page must never activate a capability, and the page must not say
"active" because a permission is stored. Show three separate facts wherever a
capability has them: whether the owner has enabled it, whether the helper or
provider is verified ready, and whether an operation is running right now. A failed
refresh clears a stale "ready" or "active" reading instead of keeping it. The same
triad applies to voice, devices, providers, skills and MCP servers.

### Collections scroll, they do not page

Provenance: feature-shared-ui decisions.

Lists are continuous, bounded windows that extend as the user scrolls, with an
explicit "load more" only where a backend requires a controlled step. Numbered
pagination controls are removed, not restyled. Keep the query, filters, selection
and scroll position across loads; show loading, empty, error and partial states
inline at the end of the list.

### Give content and state distinct identities

Lead lists and detail views with the user's task or a useful human title. Keep
model, account, branch, elapsed time and debugging identifiers subordinate.
Retain account identity when it affects the action and preserve user-authored
names; attachment transport markers must not displace a readable generated title.

A provider logo has four sizes, chosen by role and never by pixel: `avatar` 14px inside a
round avatar, `row` 16px beside text in rows, menus and triggers, `header` 20px in a header
or provider rail, `hero` 36px on sign-in. `HarnessIcon` draws the logo; `ProviderMark` adds
the account number, beside a `row` logo and on the lower corner of a `header` one. Icons
that share a column with logos use `icon-md`. Beside a model name the logo replaces the
provider name: keep the name for screen readers or the tooltip. Spell it out where the
provider is the subject (settings, provider lists, usage, sign-in) or no model is known.
A subagent run wears its model maker's logo (`modelMaker`); when another provider runs that
model, spell the provider out beside it, such as "Opus 5.5 · Antigravity".

Keep expanded, selected, focused, hovered and drop-target states distinguishable.
Name what a count measures. Distinguish an action from an informational meter,
an agent from a command, and historical failure from a current approval request.
Avoid repeating the same status or explanation in several competing locations.

Use concise task language for normal operation and keep exact commands, paths,
hashes and execution history available in details and copy actions. Keep safety
consequences, excluded local changes, blocking reasons and recovery visible in
language the user can understand; simplifying copy must not hide those facts.

### Keep activity and detail easy to read

Use a compact summary for an operation and a clear detail region when it opens.
Show completed ordinary tool and command steps as a single-line summary by
default, with their command, output and history available on demand. Keep active
work, failures and pending approvals visible without requiring disclosure.
Distinguish the request, current execution, final result and execution history.
Avoid adding a new bordered card at every nested activity level. Preserve full
content, failure details, honest truncation and inspection/copy capabilities.

Agent panels and command details should have a readable identity and actual
state, a dominant content region and local actions. Keep static instructions
subordinate to the work being read; keep real delivery limitations, pending
approvals and failures visible. A message relay must distinguish acceptance by
the main conversation from confirmed delivery to an agent.

### Make actions and outcomes clear

Use at most one primary action per active task context. Keep related commands
coherent while preserving each action's own target, focus and disabled state.
Give the same intent the same terminology, hierarchy and state presentation
across features.

Show pending state on the initiating control or affected row/card. Guard against
duplicate execution, preserve the label and layout, and keep unrelated actions
available. Report real progress only when the operation supplies it; keep
cancellation reachable where supported.

Show success through updated content or a concise local result. Keep failures
beside the operation with recovery and the user's input intact. Distinguish
loading, empty, unavailable, disconnected and failed states. Do not replace a
populated surface with a spinner during refresh or repeat the same progress in
several places.

### Preserve focus and platform behavior

Use the existing overlay lifecycle for layering, dismissal and focus return.
Keep one visible focus owner and preserve keyboard, selection, drag and native
window behavior. Make essential help and actions reachable without hover.

### Use motion to explain a change

Use the shared platform motion tokens for state changes and preserve reduced
motion. Keep content and controls stable while work runs. Avoid decorative
entrances, bounce, blur or repeated layout animation that competes with reading
or makes large collections expensive to render.

Use one simple live-state signal per activity region. Keep the existing animated
activity figure optional; it must not be required to understand whether work is
running, stopped or failed. Avoid stacking shimmer, pulses and decorative motion
around the same status.

### Keep motion cheap

An endless animation must run on the compositor: animate only `transform` and
`opacity`, on an HTML box. An SVG element's transform leaves the compositor
whenever the interface size is not 100%, so put the animation on an HTML wrapper
around the `<svg>`. Any other property (`background-position`, `color`,
`stroke-dashoffset`) restyles on every display refresh whatever its `steps()`:
240 style passes a second on a 240 Hz display for one small element.

Do not anchor `:has()` on `html`, `:root` or `body`. Each inserted element that a
`:has()` argument names then restyles the whole document (50 to 130 ms with
10,000 elements). The component that owns the state sets an attribute on the
root instead, as `SettingsView` does with `data-app-settings-open`.

Enforced by the UI drift rules `endless-animation-cost` and `root-has-selector`,
and in browser suites by `expectCompositorMotion`.

## Do's and Don'ts

- Preserve functions, drafts, persistence, validation, permission gates,
  cancellation and recovery through every visual change.
- Preserve appearance and layout preferences instead of resetting them during
  a migration.
- Keep primary actions and necessary information discoverable; a quieter screen
  must still make the next action understandable.
- Do not create screen-specific control skins, a parallel theme or another
  overlay/focus system.
- Ask the owner before adopting an agent-proposed improvement beyond the agreed
  design direction. Treat a proposal as a proposal until the owner chooses it.

## Screen archetypes

- **Collection:** PaneHeader, at most one filter row, continuous list, and in-place empty, loading and failure states. Place the primary action in the header.
- **List and detail:** a selectable master list and detail pane separated by a Sash. Put the detail action and status in its header; show empty, loading and failure states in the affected pane.
- **Settings:** page header followed by Group and Row controls. Show short descriptions below labels. Reserve the info control for details. Keep prerequisites and consequences visible. Place any primary action with the relevant group.
- **Panel with toolbar:** at most two chrome bands: header and one toolbar. Put status in the header and the primary action in either band. Render content states in place.
- **Dialog or sheet form:** Modal or Sheet with FieldGroup and footer actions. Put the primary action in the footer; show validation and pending state by the affected control.
- **State pane:** use shared empty, loading and failure components in the content region. Keep recovery with the failure and avoid hand-written substitutes.

## Review checklist

Review redundancy, hierarchy, containment, density, consistency, states, copy, visual finish and accessibility. Check that status appears once (one owner per message), one primary action leads each action group, controls retain keyboard access, and color never carries meaning alone. Keep optional help behind an info control; required errors and recovery remain visible. Check each pane at 320 px. Fix repeated defects at the shared token or component default before local workarounds.

Classify unreadable information, lost state or broken primary controls as S1; visible consistency and usability defects as S2; polish as S3. Route fixes through shared component defaults, theme tokens, shared compositions, and drift checks before feature-local changes. A UI round ends by moving recurring findings into the shared component default, and it is accepted on rendered archetype screenshots, not on finding counts.

For visual acceptance, capture affected archetypes in light and dark at 1280 and 800 pixels. Exercise empty, single, populated, loading and error states where applicable, with long names, Turkish, RTL and emoji. Inspect hover, selection and keyboard focus on their actual hosts; fixture evidence is separate from installed-app acceptance.

## Status, confirmation and copy

Use StatusText for concise icon-and-word status. Use ConfirmMorph for in-place single-item removal; use ConfirmDialog when consequences, typed confirmation or acknowledgement need review. Keep destructive intent explicit.

Use Run for executing work, Start for beginning a persistent process, Remove for detaching an item, and Delete for permanently removing it. Cancel abandons an unfinished action; Close dismisses a view; Dismiss removes a notice. Use Settings for configuration and Options for choices within an action.
