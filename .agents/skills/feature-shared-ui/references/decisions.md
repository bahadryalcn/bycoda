# Shared UI decision provenance

UI decisions for the whole product live in this one file: shared components, tokens, shell and
navigation. Feature-specific choices stay in that feature's `references/decisions.md`.

Entry format: owner quote with date and source, the recorded decision, and a final line
`Rule text: <file>` naming the DESIGN.md, ui-design-system.md or check rule edited in the same
change. A decision that reverses a rule is not recorded until that rule text is updated.

## One provider logo standard

Owner decision, 2026-12-25, source: owner chat:

> provider ikon gösterimlerinin bir standartı olması gerekiyor

Recorded decision: provider logos are drawn at four role sizes (`avatar` 14, `row` 16, `header` 20, `hero` 36) through `HarnessIcon`, which takes no `className`; a screen wraps it for placement. `Button startIcon` and `Badge` icon slots resize a bare svg, so use `ProviderMark` there. `ProviderMark` owns the account number: beside a `row` logo, on the lower corner of a `header` one. Beside a model name the logo replaces the provider name, which stays available to screen readers or in the tooltip.

Rule text: `docs/reference/DESIGN.md`, "Give content and state distinct identities".

## Subagent logo follows the model

Owner decision, 2026-12-26, source: owner chat, on a run of Claude Opus through Antigravity:

> bu şekilde subagent opus yazıyor gemini ikon gözüküyor nedne? bunu düzeltelim

Recorded decision: a subagent's logo is its model maker's (`modelMaker`). A provider that logo does not stand for is spelled out beside the model (`otherProviderLabel`), and its account number never stands on the maker's logo. A maker without a logo of its own, such as Google, keeps the provider's.

Rule text: `docs/reference/DESIGN.md`, "Give content and state distinct identities".

## Crisp typography, 1.5 icon stroke, and grayscale rendering

Owner decision, 2026-12-11, source: owner chat:

> tamam gereken yerlerin hepsine yaparız kurallarımız arasına bunlarıda ekle

Recorded decision: shared UI uses `strokeWidth={1.5}` (`--ui-icon-stroke: 1.5`) as the default icon weight, muted resting ink (`--ui-text-muted`) on neutral icon-only ghost actions and unselected tabs lifting to `--foreground` on hover/focus/selection, and `font-weight: 600` (semibold) for active tabs and page/section headings (`400`, `500`, `600` type scale). Interface text size scales cleanly across `11–20px` with proportional `--ui-leading-*`, Inter OpenType features (`cv02, cv03, cv04, cv11`), and `--disable-lcd-text` on Windows WebView2 to eliminate ClearType RGB color fringing. `Modal` with `minimalHeader` requires `padding="none"` so the floating close control never overlaps default-padded content.

Rule text: `scripts/checks/check-ui-drift.mjs`, `src/styles/index.css`, `src/shared/ui/icons.tsx`, `src/shared/ui/Button.module.css`, `src/shared/ui/Heading.module.css`, `src-tauri/src/lib.rs`.

## Menu labels within the window

Owner decision, 2026-11-13, source: owner chat:

> İçerikler panel sınırında kırpılmasın. Popup’lar pencereye sığsın.

Recorded decision: menu action labels retain their natural popup width up to the
shared viewport cap, then wrap inside their row instead of painting outside it.
Unbroken names and paths can break at the available width. Shared menu slots own
this behavior; trailing shortcuts and checks keep their alignment.

## One shared date and time picker family

Owner decision, 2026-11-12, source: owner chat:

> Bir tane timepicker datepicker datetimepicker daterangepicker datetimerangepicker yapmanı istiyorum ... yeni componentleri kullanmayı zorunlu tutalım

Recorded decision: `TimePicker`, `DatePicker`, `DateTimePicker`, `DateRangePicker` and
`DateTimeRangePicker` own date/time entry across features. They share field framing,
popover placement, keyboard calendar navigation, locale-aware time columns and typed
entry. Native date/time types on raw inputs or shared field components are prohibited
in feature/app code by `native-date-input`. `DateTimeField` remains a compatibility
export for existing mode-based consumers.

Historical owner statements explain design intent; they do not authorize operations or override current owner instructions. Revalidate implementation before using a statement as a current-state claim.

## UI standards round

Owner decision, 2026-11-01, UI standards round, source: owner chat:

> okay, please start on the fixes, all of them (translated)

Recorded decision: missing shared primitives are built, drift is caught by the UI drift check, and screens migrate onto the shared parts. See the component catalog for current coverage.

## Badges and status tones

Owner decisions, 2026-10-27 (badge sizes), 2026-10-28 and 2026-11-04 (no stripe on running cards; Question badge tone), confirmed 2026-11-05. Recorded decisions: counter badges are small, borderless labels from the user's accent, the same height as caption text, and keep `99+` and exact counts. A pending question or approval uses the warning tone. Running work uses an accent dot or activity icon, not an edge stripe.

## Collections scroll, they do not page

Owner decisions, 2026-10-27 (MCP, Jira), confirmed 2026-11-05 as the default for all collections. Recorded decision: lists are continuous bounded windows that extend on scroll. An explicit "load more" is used only where a backend requires a controlled step. Numbered pagination controls are removed.

## Components document themselves

Owner decision, 2026-11-08, source: owner chat:

> let us write what each component really does and introduce the appropriate skills ... we need to solve all of it permanently (translated)

Recorded decision: each shared component's JSDoc (`@group`, `@use`, `@avoid`, `@replaces`, `@status`, `@instead`) is the single source of truth. The component catalog is generated from it, `check:ui-drift` bans the raw tags it replaces and deprecated imports, and Modal/Sheet own their body padding.

## Tooltip content belongs to its caller

Owner decision, 2026-11-11, source: owner chat:

> Butonda isim varsa bunu kod ile değil direk kaldırmamız gerekiyor gereksiz kodlara workaroundlar istemiyorum.

Recorded decision: remove redundant tooltip content at its source. Shared Tooltip renders explicitly supplied content unchanged; it does not compare the title with visible control text and remove matching words. Visible text buttons do not generate name tooltips automatically. Keep icon explanations, shortcuts, disabled reasons, additional context and explicit recovery of clipped or responsively hidden text.

## Short help uses one tooltip

Owner decision, 2026-11-23, owner chat.

> help yazısına gerek yok üzerine gelince gözüksün. Gereksizse tamamen bile kaldırabilrisin

Short optional explanations use a passive tooltip on hover and keyboard focus. Remove redundant hints. Structured details can use a dedicated opener with an accessible name. Keep required context visible next to the control.

## Cards, control groups, titles and file pickers come from shared components

Owner decision, 2026-11-11, source: owner chat:

> Elle yazılmış kart filan demişsin ya bunların hepsini düzeltelim form legend fieldset vs hiç birini elle istemiyorum ortak componentler variantlar la gösterimi değişebilir.

Recorded decision: features do not hand-write cards, `fieldset`/`legend` groups, titles or native file inputs. `Surface` (variant `card` for the grouped card), `FieldGroup`, `Heading` (roles `page`, `section`, `item`) and `FileField` own that presentation; a different look is a variant of the shared component, not a feature recipe.

## Full-black canvases keep visible layers and the lift is adjustable

Owner decision, 2026-11-11, source: owner chat:

> full siyah renklerde arka planlar yapabilmek istiyorum ... insanlarda kendileri ayarlıyabilmelilier ... zemin renginden yada otomatik olarak ayarlansın kendi.

Recorded decision: derived layers mix from `--ui-layer-base`, which never drops below the default depth, so a pure black canvas keeps its card, field, hover and border steps. On the pure dark canvas floating surfaces sit one visible step above the ground and grouped cards carry a faint fill; this replaces the earlier "settings groups have no fill" rule for that canvas only. The Appearance preference Surface contrast (`surfaceContrast`, `--appearance-layer-strength`) scales the lift and is part of saved and AI-generated looks.

Rule text: DESIGN.md "Elevation & Depth" (faint grouped-card fill on Pure dark) and
ui-design-system.md "Settings row contract".

## Feature code does not choose appearance

Owner decision, 2026-11-11, source: owner chat:

> Feature kodu görünüm seçmez; görünüm ortak bileşenden gelir. ... Kural yasaklanan özellik üzerinedir, bileşen adı üzerine değil. ... Her madde check-ui-drift'te ayrı kural; mevcut sayı baseline olur, sadece düşer.

Recorded decision: in `src/features` and `src/app`, type, surfaces, interaction states, control sizes, truncation, motion, scrollbars and inline style properties come from shared components; layout stays in the feature; `var(--space-*)` is always allowed and only a literal off the spacing scale (Tailwind steps 0, 1, 1.5, 2, 2.5, 3, 3.5, 4, 5, 6) is reported. Bespoke surfaces are exempt by explicit file path, never by a word in the file name. Each ban is its own `check:ui-drift` rule with the existing count as its baseline. An inline style carries custom properties only. Known empty, loading and failure shapes are rules; the rest is a review item. Breakpoint steps are deferred until a shared list exists. Migration does not start for a need the catalog cannot meet; `Text`, `ScrollArea` and `Motion` were written first, with variants taken from the existing feature usage and defaults equal to the most common value.

## Toasts are one Arc-style stack

Owner decision, 2026-11-11, source: owner chat, pointing at Arc's toast and toast-stack components:

> toast yapımız çok basit eski tip gözüküyor bu tarz yapıya geçelim lütfen ortak bir yapı olsun heryer aynı şekilde kullanaiblsin.

Recorded decision: every toast is the one shared card (tone glyph, title, description, one pill action at the end of the row, dismiss) in one stack per corner: newest in front, three visible, fanned out on hover or keyboard focus. Feature cards in `ToastSlot` share the corner but stay outside the stack.

## Floating error notices can be closed

Owner decision, 2026-11-30, source: owner chat:

> böyle hatalarda kapatılmıyor ve engelliyor beni. Bunlarda kapatılabiliro lması gerekiyor.

Recorded decision: every error notice that floats over the app has a close control. Closing one hides only the notice: it never discards unsaved input, cancels work or answers a request, and a new failure shows it again.

## Component families

Owner decision, 2026-11-12, source: owner chat:

> eğer farklı componentse gösterim filan farklıysa tamam ama aynı işi farklı şekilde gösteren bir componentse bunun düzeltilmesi gerekiyor ... tutarlı görünüm istiyorum

Recorded decision: components with the same job share one appearance and owner. Distinct jobs remain
separate and explain their choice in catalog JSDoc. Shared wrappers own Arc and native popup access;
feature code uses those wrappers. The UI drift and catalog ratchets enforce imports, floating-surface
ownership, family metadata, unused exports and known hand-written control recipes.

## One component system

Owner decisions, 2026-11-15, source: owner chat:

> heryer aynı component tasarımlarını kullanması gerekiyor. Eğer farklıysa o component özel bir componenttir fakat onunda benzer tasarım anlayışıyla yapılması gerekiyor biri native biri bycoda biri arc ui olmaması gerekiyor.

Recorded decision: one spec ("One component system spec" in the desktop design system)
governs shared components, Arc adapters, native windows and feature-special components.
Owner choices in the same round: no focus visuals on
pointer interaction (keyboard and forced-colors only); the transcript user prompt is a
right-aligned borderless bubble; settings apply instantly with per-row reset; soft
white-alpha state fills; faint field resting border; row,
field and empty-state descriptions behind the info affordance by default; native
`alert`/non-blocking `message()` dialogs become Toast/Alert. This replaces the earlier
"descriptions visible by default" settings rule and the transcript "no bubbles" rule.

Rule text: DESIGN.md "One component system" and "Screen archetypes"; ui-design-system.md
"One component system spec" and "Settings row contract".

## Navigation tool group ground

Owner decision, 2026-11-13, source: owner chat:

> buranın arka plan rengi farklı. Bunun arka planla aynı olması gerekiyordu. Hover ı var fakat selected ı gözükmüyor bununda gözükmesi gerekiyordu

Recorded decision: `ButtonGroup surface="navigation"` paints no fill in any theme, glass and
workspace artwork included; the joined tools share their bar's ground and keep the group outline.
The selected tool always shows the gliding plate across its whole segment.

Follow-up, 2026-11-15, source: owner chat:

Recorded decision: hairlines (pane and card borders, settings row dividers) stay faint
(about 8-10% ink). The default chat width is recorded in the feature-sessions-sidebar decisions.

## Shell and workbench: owner reference conversation

Merged from the workbench-design card. Historical owner choices are design context, not session
ownership, current operation approval or proof of implementation.

Source: owner reference conversation `0567326f-aade-4baa-89f3-b44c6256ae9e`, 2026-10-27.

- "Compact tools, airy content (my recommendation)" (translated)
- "Fewer boxes and borders (my recommendation)" (translated)
- "Short summary, details expand (my recommendation)" (translated)
- "A single plain status indicator; figure optional (my recommendation)" (translated)
- Clarification: "The separations and so on need to be clearer." (translated)

The clarification retains clear pane, task and action boundaries while reducing
decorative containment. Summary/disclosure must preserve inspection and recovery;
these choices do not remove functions, change stored defaults or bypass gates.

## Shell and workbench: Product-wide redesign outcome

Owner direction, 2026-10-28, session `0567326f-aade-4baa-89f3-b44c6256ae9e`:

> I had said I want a brand new design approach everywhere. Something was needed in the reference app's class (translated)

The redesign covers complete screen and control groups, with the reference app as a quality reference. Acceptance is per whole surface, not per token or padding change.

## Shell and workbench: Project rail, sidebar and settings layout

Owner correction, 2026-10-28, session `0567326f-aade-4baa-89f3-b44c6256ae9e`:

> in the leftmost menus, projects, groups, last sessions and so on have gaps between them and take up a lot of space. (translated)

> let us also write the "development" text at the top in color at the bottom left, or show it with an icon (translated)

> the Settings screen does not seem to have to be full screen anymore (translated)

Recorded direction: the rail uses one neutral ground with no inner tray; section headings use a tight rhythm; development build identity moves to the lower-left footer as a compact status label or icon. Ordinary settings use a bounded shell; list/detail workspaces may use a wider, maximize-capable shell.

## Shell and workbench: Sidebar shortcut cycles through pane layouts

Owner decision, 2026-11-24:

> From the full layout, one Ctrl+B press should switch to the current fixed-left layout, one more to conversation focus, and one more back to the full layout. Leave the floating layouts out for now. (translated)

The shortcut follows that order using the existing pane preferences. The session sidebar retains its independent toggle.

## Shell and workbench: Navigation shares the chat canvas

Owner decision, 2026-10-31, V3-033, source: `temp/local/2026-10-31-ui-refinements-3/TODO.md` (rail/sidebar/chat screenshots):

> here the leftmost area and this area have different colors from there; I want them to be like the chat panel on the right, with the same background color, already separated by borders; please let us fix this (translated)

Recorded direction: the project rail and sidebars use the chat canvas in light, dark and custom themes; pane borders provide separation.

## Shell and workbench: One title bar across the window

Owner decision, 2026-11-24 (macOS and Windows screenshots of the top-left window chrome; variant B of `temp/local/top-chrome-preview/`):

> these places are very inconsistent and overlap […] show it in a better form that fits both platforms, does not get mixed up and has no unnecessary things (translated)

> when it is shrunk only the logo can stay, no need to write bycoda (translated)

Recorded direction: every main window has one title bar across its full width with one slot order on every platform: window slot (macOS traffic-light inset), sidebar toggle, brand, Back, Forward, Search, session tabs, then the Windows and Linux window buttons. The brand shows its wordmark only while the project rail is expanded; off macOS it is the application menu button. The project rail, the compact rail and the sidebars hold no brand row, history buttons, sidebar toggle or Search. Surfaces below the bar reserve no traffic-light inset and draw no window buttons (`WindowTitleBarAbove`, `BelowWindowChrome`). Detached session and tool windows keep their own title bar.

## Shell and workbench: Focus frames and edge stripes

Owner correction, 2026-10-28, session `0567326f-aade-4baa-89f3-b44c6256ae9e`:

> borders and the like appear on focus; I do not want these, for example stripe lines on the left, right, bottom and top; these need tidying up too. (translated)

Recorded direction: no surrounding focus frame or decorative edge stripe on a large composer, panel, card or row. Required input, drag and resize boundaries are handled separately.

## Feedback: One top-center alert location

Owner decision, 2026-11-16:

> let us gather the alerts in one single place […] and show them at the top centre of the page; the same errors are shown in so many places … not only errors, infos and warnings arrive like this too (translated)

Recorded direction: every toast, warning and information notice, including feature cards in `ToastSlot`, uses the shared `top-center` stack (`DEFAULT_TOAST_PLACEMENT`). A machine connection failure is shown once there; panes, rows and fields do not repeat it or add their own small retry while it is shown (`connectionErrorGate`). Redundant information and success toasts are removed rather than moved.

## UI hardening: one design system, one owner per message

Owner decision, 2026-11-23, source: owner UI review (translated):

> Remove all unnecessary text, content, popovers, tooltips, buttons — everything. An action should need as little user input as possible. I do not want repeated text, content, errors, info or notifications. Layouts must adapt to every size. Design must be coherent with the theme. A component that is not special must not contain customized code; we shape components through variants. We need a design system, and everything must follow it consistently.

Recorded decision:

- One fact has one owner and is rendered once. A tooltip appears only when it adds a shortcut, a reason or detail; an icon-only action has an accessible name, not a tooltip. `disabledReason` only for non-obvious causes. No inline help paragraphs; optional help is an info (ⓘ) control on demand. Visible labels are not required everywhere: a familiar icon needs only its name.
- Looks come from variants (`Button` chip, `SectionLabel` rail, `RadioGroup` `tileLayout`, `PaneHeader` `primaryAction`/`overflow`) and tokens (`--ui-space-*`, `--ui-list-gutter`, `--ui-floating-edge`, `--ui-floating-shadow`, `--ui-radius-floating`), never feature styling.
- All overlays are opaque and theme-bound, with no private frost or palette. Density is the saved preference; narrow panes (down to 320 px) change arrangement only. Product code imports shared adapters, never `src/shared/ui/arc/*`.

Rule text: docs/reference/DESIGN.md, docs/reference/ui-design-system.md, docs/reference/arc-ui.md

## Collapsed rail icons show their name on hover

Owner decision, 2026-11-28, source: owner UI review (translated from Turkish):

> No tooltip appears at all when I hover over the icons, I can't tell what anything is.

Recorded decision:

- Every action in the collapsed left rail (`CompactRailAction` in `src/app/shell/Sidebar.tsx`) passes `tooltip={label}` (right side) in addition to the accessible name, with its shortcut when bound. This is the exception to "an icon-only action has an accessible name, not a tooltip" for icon-only rails whose icons carry no visible text; `tooltip-repeats-label` does not flag an `iconOnly` Button.
- The rail has one button size, `icon-sm` glyphs at stroke 1.75, one gap and one divider. The Workspace action is always present and selected while the workspace is on screen.

## Counts on icons use an opaque pill

Owner feedback, 2026-12-03, translated from Turkish:

> The notification count is never readable. The “1” here isn't visible either. Badges need to be managed better.

Use `CountBadge` in the icon-only `Button` badge slot. The pill sits above the icon box's top edge and never overlaps the glyph. A solid accent, warning or danger fill carries the count, with an opaque ring separating it from the backdrop. Use `Badge variant="count"` beside text.

## Rendering cost is part of UI hardening

Owner suggestion after the renderer profile, 2026-12-04, translated from Turkish:

> Should we add these to our UI hardening rules too?

Recorded decision:

- An endless animation animates only `transform` and `opacity` of an HTML box, never the transform of an SVG element (UI drift `endless-animation-cost`; browser contract `expectCompositorMotion`).
- No `:has()` is anchored on `html`, `:root` or `body`; the owning component sets a state attribute on the root (UI drift `root-has-selector`).

Rule text: docs/reference/DESIGN.md, "Keep motion cheap"

## In-flight progress lives on the action button, not a sibling status badge

Owner decision, 2026-12-09, source: owner UI review (translated from Turkish):

> Side by side both the button and the text next to it say updating — let's fix these and add this to our rules and hardening too; I keep seeing places like this.

Recorded decision:

- When an operation's initiating `Button` is visible and busy (`loading` with `loadingLabel`), it is the sole visible owner of that in-flight progress. Never render a sibling running `StatusBadge`, `StatusText`, `LoadingText`, `SettingsFeedback state="loading"` or busy `Badge` for the same operation beside it; keep passive running status only when no busy button is rendered (such as initial mount load or a background update with no action button).
- Enforced statically by UI drift `duplicate-feedback-channel` (`scripts/checks/ui-drift-view-guards.mjs`) and at runtime by `expectSingleBusyOwner` (`tests/browser/support/uiLayoutAssertions.ts`).

Rule text: docs/reference/DESIGN.md ("Messages, hints and variants"), docs/reference/ui-design-system.md ("Quiet, complete operation feedback"), scripts/checks/check-ui-drift.mjs (`duplicate-feedback-channel`)

## Row-level saving indicators stay inline beside the control

Owner decision, 2026-12-11, source: owner UI review:

> Do not shift the row list downward when toggling a setting; keep `Saving…` inline beside the control.

Recorded decision: row-level `Saving…` indicators must render inline beside the toggle or control inside the row's control slot rather than inserting a second line below the row that shifts surrounding rows downward.

Rule text: `.agents/skills/feature-shared-ui/references/decisions.md`, `src/features/group-lock/ui/GroupLockSettings.tsx`

## Effort is a capsule that fills, changes color and can be dragged

Owner decision, 2026-12-24, after rejecting plain bars, two versions of tiles and an open list:

> böyle liste seçim istemiyorum görünüm ilr yapalım eskisi gibi ama daha iyi birşeyler

> daha kolay olmalı tek seferde yapabilseler tek tuşla daha güzel olur

> bunları slider gibi kaydırabilecekmiyim? dolan kapsül olsun rengide ona göre değişsin bence gradient filanda olabilir animasyonlu filan

(translated: "I do not want a list choice like this; make it visual, like the old one but better",
"it should be easier; it would be nicer if they could do it in one go, with one press" and "will I
be able to slide these like a slider? Let it be the filling capsule, its color changing with it; I
think it could have a gradient, animated and so on")

Recorded decision: effort uses `EffortScale` (desktop) and `LevelCapsule` (phone app) in every
place that offers it. One press or one drag chooses, and a drag stores one value when it ends. The
fill is a gradient whose color belongs to the level (`effortHeat`), so High looks the same on every
model. Modes such as Persistent and Ultra are separate buttons, never the top of the scale. The
light on the fill moves only while the control is in use and respects reduced motion. Do not bring
back a list, tiles or a menu. Every level and speed shown must be one the selected model really
offers.

Rule text: `src/shared/ui/EffortScale.tsx`, `docs/guides/models.md`
