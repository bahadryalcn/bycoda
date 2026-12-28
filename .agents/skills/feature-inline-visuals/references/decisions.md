# Inline visual decisions

## Stored references instead of embedded snapshots

2026-11-07, owner: "let's do it like the reference app" (translated) (match the reference app's inline HTML visuals).

- `visuals.render` accepts full pages (512,000 characters, height 80–2000) and stores
  them content-addressed in the Host data folder. The tool result is a version 2
  reference, so provider output limits never cut a page and the model never reads
  the page back.
- The desktop resolves local references from the local Host folder by id.
- 2026-11-21, owner: “hatayı tamamen düzeltelim.” On a remote conversation the
  desktop asks its authenticated Host for the stored visual. The Host checks that
  the conversation references the id and verifies the stored content before returning it.
- Pages receive app theme variables named like the reference app's (`--background`,
  `--chart-1`…) so agents can write one page that fits both themes.
- 2026-11-07, owner: "users should not have to bother with installing; all of these need to come built in"
  and "however the reference app does it, let's do it that way" (both translated). Like the reference app, the Host
  package ships npm beside its Node runtime, and the browser runtime (Playwright,
  Chromium headless shell, ffmpeg) and device tools install themselves in the
  background on first use. Chromium is downloaded, not bundled; `visuals.preview`
  answers `installing: true` meanwhile.

## One preview across inline, panel and full view

2026-11-19, owner task #1006: "Maintain a single live sandboxed iframe/preview token across
inline/panel/full transitions using existing stable container mechanisms" (translated).

- The card mounts one HtmlPreview into a host element it creates once. Views only provide a
  slot (card, shared Sheet body, shared Modal body); the host moves between them and the
  card slot keeps the snapshot height in every view. Every view change leaves the card slot
  first, so closing a panel or dialog never removes the frame with it.
- The move uses `moveBefore`, which keeps an iframe's document and focus. Without it (or when
  it refuses) `appendChild` reparents the host, which reloads the frame's document from the
  same live token: still one token, no create/close churn, no new authority, but page state
  resets on that transition. Chromium-based WebViews support `moveBefore`; check the other
  platform WebViews natively before claiming state survives there.
- CSS-only retention (a fixed-position frame under the Sheet or Modal) was rejected: the
  overlays are body portals with their own stacking, so the frame cannot sit above their glass.

## Visuals that belong to the conversation

2026-12-25, owner on why inline previews looked worse than a reference: "start, fix all of it"
(translated).

- Mockups follow the same ground rule as charts: the page has no background of its own. A mocked
  screen stands in `.screen`, which carries the project's ground, colors, font and radius.
- `visuals.preview` measures what the rules ask for (own background, text below 12px, frame-sized
  height) and returns `issues`, because written rules alone were not followed.
- The preview uses the viewer's mode and palette, so the agent judges what the owner sees.
- The card follows the page's height. Pages with `vh`, a full-height body or `innerHeight` keep the
  declared height, since following them would grow the card without end.
- MCP App cards follow the same look, owner: "fix the MCP app cards too" (translated). No frame
  around them; the title row stays, because it names the server the content comes from. The card's
  height is the app's reported height plus that row, and only inline reports count.

## Visuals on the phone

2026-12-28, owner: "interaction should always be on, this button is not needed. Reload can be shown
more compactly in a better place. The preview must also fit every device" (translated).

- No interaction switch in any HTML preview. Mail is the one exception to always-on scripts: its
  content comes from strangers, so it is shown without scripts and without a control for it.
- One title row holds reload, full screen and options as icons; nothing sits above or below the page.
- The phone shows the whole page at the height it needs. The page is not scaled down to fit, since
  that makes text unreadable; instead the tool rules ask for a layout that reflows and
  `visuals.preview` reports a page wider than a 360px phone. Stored visuals are immutable and keep
  their own columns.
