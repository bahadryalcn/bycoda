# Appearance decision provenance

Historical owner statements explain design intent; they do not authorize operations or override current owner instructions. Revalidate implementation before using a statement as a current-state claim.

## Chat message surfaces

2026-11-21. Owner requested “bunun saydamlığını filan ayarlar görünüm üzerinden ayarlanabilir yapalım … hatta AI mesajları içinde bu şekilde düşünebiliriz”. User messages and AI replies share a theme-aware color choice and have independent opacity in Appearance. Chat preference writes by an agent use the existing desktop review.

Owner quote, 2026-12-25, about the default look: "chat mesajlarınında arka planı olmasın". User messages (opacity 0) and replies (surface `off`) have no fill by default. Code and tables keep their inset, saved values stay, and the Glass and High contrast looks keep their surfaces.

## Pure canvas default

Owner quote, 2026-10-31; source: owner chat with Appearance and main-window screenshots, preserved from the original feature-appearance entry, section "V3-039 Layout fill and Pure background":

> the appearance section turned out like this but is not fully filled. The preview is not fully filled either; these need fixing and polishing. Also I want to make this area, that area, or everywhere with this background color full #000000 like in the reference app, and white in light mode. But I cannot do it in Appearance and it is not among the options. We should expand these options too. The default should even be full black and full white (translated)

The retained model contract is Pure/Tinted as an explicit preference, Pure for a missing field, and preserved custom-surface behavior. This quote does not imply resetting existing unrelated preferences.

## Black dot grid by default

Owner quote, 2026-12-25; source: owner chat with a preview of the proposed look:

> default uygulama görünümünü full black güzel sadece dot grid li motion crew aktif olmayan birşey yapmanı istiyorum [...] uygula. boşta şuandaki haliyle kalsın

Dark mode, the Pure canvas, the `dot-grid` scene and a hidden agent crew are the defaults. The scene rests as a still frame and moves only while a reply streams. Saved choices, including Tinted, stay. The dark Pure chat pane shares the canvas instead of sitting one step above it.

## Source of current shared presentation

The shared group/row decisions are maintained in `docs/reference/ui-design-system.md` and `docs/reference/DESIGN.md`; do not duplicate their changing CSS details here. The advanced-visibility disagreement is recorded in [surfaces](surfaces.md), without selecting one source as the superseding owner decision.

## Live scene artwork: ASCII mask and Code visage

Owner quotes, 2026-10-30 and 2026-11-01; source: owner chat in the live background refresh session, with screenshots of the installed scenes.

> it should be something futuristic like an AI; I do not want facial features or shoulders, think of a film (translated)

This applies to `ascii-mask`, which became an AI core (glowing lens, orbit rings, HUD scale) in `live-background/asciiMask.ts`.

> I want a robot whose face isn't fully visible, emerging from behind; we made one in the early versions and I want something similar. What shows now looks quite bad and not aesthetic at all; even depicting just eyebrows, nose and mouth would be enough, no neck or the like is needed (translated)

This applies to `code-visage` (screenshot of the hooded figure): a machine face emerging from the dark inside the code rain, with lit brows, eye slits, nose, cheekbones and mouth only, no outline, neck or shoulders (`machineFace` in `live-background/latentFace.ts`). Proposal, not decided: the picker description for Code visage still says "A dark figure in front of falling code" and could be reworded through the locale catalogs.

## Live scene artwork: Serene face

Owner quote, 2026-11-01; source: owner chat in the live background refresh session, right after the Code visage robot face:

> we could have made a calmer face; keep this one, but let's also make a calm, mild face that is not fully a robot, as a separate additional one (translated)

This added the separate `serene-face` scene (Code visage stays): a halftone face with closed eyes and a soft smile, lit mostly from the front, fading into the dark, with two faint accent seams as the only machine hint (`createSereneFaceScene` and `sereneTone` in `live-background/latentFace.ts`).

## Live scenes: silhouettes, calm motion

Owner quote, 2026-12-25; source: owner chat in the live background review session:

> the face shapes especially are very bad; I do not want them to look like faces, I want most of them to be like a silhouette. Among the others there are also very bad ones, ones that stutter and ones that strain the eyes. Dot grid and the like look very nice (translated)

This supersedes the face artwork in the two sections above. `latent-face`, `code-visage` and `serene-face` keep their saved ids but draw featureless figures, labelled Silhouette, Code shadow and Stillness (`live-background/silhouette.ts`, `codeShadow.ts`, `stillness.ts`). `ascii-mask` stays the AI core and is labelled so. `dot-grid` is the quality reference for every scene: a fixed composition at rest, a calm reading column, fuller flanks, one slow event during replies, and no per-frame glyph changes or flicker.

Owner quotes, 2026-12-25; source: same session, with a screenshot of the earlier Serene face:

> let something like this stay, only the head, but we can show it more like a mask; the face should not be very apparent, yet still understood. Add this as a new one (translated)

> it could have been better, this looks too much like a mock-up (translated, about a first flat oval with cut-out eyes)

This added the separate `dot-mask` scene, labelled Mask (`live-background/mask.ts`, sculpture in `maskSculpt.ts`): a carved head in fine dots that sinks into the dark at the hairline, sides and chin. Nothing moves except the light. The other figures stay featureless.

## Live scene timing

Owner quote, 2026-11-03; source: owner chat in the live background timing session:

> live background effects disappear very quickly; they should stay visible for a while and then vanish, e.g. faces should vanish after 10-15 seconds and reappear after a while, but that is not how it works now (translated)

This set the appear/hold/rest rhythm in `live-background/calmSignal.ts` (`SHOW_SECONDS`, `REST_SECONDS`) for every live scene. Reappearance needs new output from the running turn, and an idle pane stays at rest; both are implementation choices, not owner decisions.

Owner quote, 2026-12-27; source: owner chat in the live background review session:

> not all of the live backgrounds are live; please fix that and make them better (translated)

This supersedes the still rest state of the earlier sections, including "a fixed composition at rest" for `dot-grid`. Scenes drift between replies, figures return without new output, and scenes whose motion was too small to notice gained more of it. Rest speed, frame rate and per-scene motion are implementation choices.

## Canvas first

Owner decision, 2026-11-05 (rules audit, confirming the 2026-10-31 Pure canvas default and the 2026-11-04 chat corrections). Recorded decision text:

The ground is pure black in dark mode and pure white in light mode by default, and every ordinary surface shares it. Project rail, sidebars, chat and transcript areas, assistant chat, settings pages and their groups, collection lists, detail panes and empty states are the canvas, with hairline borders or spacing as separation. Nothing ordinary gets a gray fill, a mid-gray panel layer or a card tone of its own.

Raised surfaces are reserved for floating surfaces, the composer writing area, code/terminal/log viewers, inputs and the hover/selected/drag states that already have roles. Appearance previews and danger zones keep their status tone.

This supersedes the earlier default that standard panel and card surfaces use the shared raised surface role everywhere in the desktop app. The raised role is kept only for the cases above. Tinted canvas and custom surface colors keep the same hierarchy one step above their own ground.

The Pure background tone (default) and Tinted tone are the origin of this rule; the 2026-10-31 Pure canvas quote above is their provenance.

## Generated themes cover every tab, images only on request

Owner quote, 2026-11-28 (translated):

> as soon as I pick any option it generates an image, I shouldn't need to press Generate image under it... the AI was supposed to edit every Appearance setting but it doesn't; it always leaves things without animation, it doesn't even know about the Chat tab. Let it know and edit everything.

Choosing a generated or random look applies it but never draws; only the card's Generate image draws. Generated themes carry a group per Appearance tab, including Chat, and a theme or saved look applies decorative motion as given, so the high refresh default no longer blocks a look from turning motion on. Behavior and accessibility preferences (word wrap, wheel zoom, collapsed rail, follow system motion) and per-kind file tones stay outside generated themes.

## Generations run on the Host and share one screen

Owner quote, 2026-12-01:

> Ekranlar kapatılınca veya alta alınınca işlem sürüyor ama takip edilemiyor. Durumunu toast ile göster, toast'a tıklayınca ekran geri açılsın. Sağdaki "Create a design" ekranı çok kötü ve bir sürü hatası var, baştan düzenle. Motion hiç çalışmıyor, onu da düzelt. [...] Kaldırma seçeneği yok, ekle. [...] İki ekranı birleştirmek gerekir mi emin değilim, değerlendir.

The owner left the merge open. Create a design and Generate with AI are one screen, because they stacked two prompts, two model pickers and two unrelated statuses. The app shell hosts it, so it opens from any screen and outlives Settings.

The Host owns each generation as a job instead of holding a request open. The toolbar button and one toast show the same status; the owner asked for both, which is the exception to one message per fact. The toast stays until dismissed and opens the screen.

The automatic decorative motion off on fast displays no longer stops live scenes and video backgrounds the owner chose. An explicit off and reduced motion still do. A look or preset stores `motionChoice` only when the owner or the preset explicitly chose it. Without one, applying it leaves the owner's setting alone. The older `decorative` field mixed automatic and chosen values, so it is ignored.

"Sahne kalitesi düşmesin" (2026-12-01): HTML scenes have no 30 fps limit. Every refresh is drawn up to about 118 Hz. Faster displays draw about 60 frames a second or more, in even steps, and only skip the rest. A scene with its own limit draws as often as without the guard.

Missed refreshes, busy scenes and pauses never turn pacing off. Only a slower display makes the guard measure again. A few frames may be lost then, for about 0.1 s.

Paid results are saved on the Host before they show as done. They survive a restart and stay until they are dismissed; reading one is not enough. Saving an image or scene dismisses its result, because its file is then synced to disk in the background library. Themes and motion presets are saved only in webview storage, which can reach the disk later, so their results stay until the owner dismisses them. At the limit the Host refuses new work instead of dropping a result. Work that a restart cut short shows as interrupted, damaged files fail only their own job, and only the owner starts a new paid attempt.

All credentials of this computer's own desktop share their jobs, which never expire, so updating, reinstalling or pairing again with the same Host loses no saved result while the Host's data is kept. On other devices, only a replacement that the Host confirms takes jobs over. A removed device's jobs are deleted 30 days after the Host first notices.

## Installed fonts only

On 2026-12-05, the owner asked why a font dependency was needed and approved using installed fonts without the two remaining bundled families.

The app bundles no fonts. The default is the platform font stack, and the font pickers list families installed on the computer (the native `system_fonts_list` command: DirectWrite on Windows, NSFontManager on macOS, none on Linux; a browser build uses Local Font Access). Code and terminal list only fixed-pitch families. A typed installed name stays allowed. Font pairings were removed, because they relied on bundled families. Generated themes choose from the installed families sent with the request.

## Harmonized AI looks, unified Apply and automatic visual verification

Owner quote, 2026-12-08 (translated):

> Consult Fable 5.2 as well so we redesign this area properly; otherwise it produces poor, mismatched results. It can even take an image of the final state and run a self-verification refinement round automatically without sending another message. AI must be able to configure everything.

Supersedes the 2026-11-28 "word wrap and per-kind file tones stay outside generated themes" and "Apply never applies the look's drawn image" constraints:

- One Apply per look applies theme, drawn image (when ready, or once finished if selected while drawing) and image tuning together.
- Image generation receives the look's scheme, canvas, accent and palette context.
- When a background image arrives, client pixel analysis and deterministic blur-0 contrast calibration run automatically for all providers, including hue harmonization when the image has clear chroma.
- Automatic one-pass vision self-verification is enabled by default for vision-capable providers (with an opt-out switch in the composer) and replaces the look in place; text-only providers keep free calibration automatic and manual refine on demand.
- AI ranges match slider bounds for saturation (0-100), image blur (0-40) and image opacity (5-65), guarded dynamically by contrast calibration, and cover gradient `mesh`, custom scrollbar color, panel blur `"theme"`, and `workingMascot`.

## Generation as a conversation

Owner quote, 2026-12-22 (translated):

> This AI creation screen is an incredibly bad design and unusable. Redesign it completely, maybe it should be like a chat. It should be able to make updates if I ask, and offer options such as use now, change, try something else. The same for images.

- Generate with AI is one conversation for every kind, with the chosen result on a stage beside it. There is no separate activity list, refinement form or revision switch.
- Every result offers Use now, Change and Try something else. A message changes the result on the stage unless the owner starts fresh.
