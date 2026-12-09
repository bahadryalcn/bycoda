# Skills decision provenance

## Session startup cost

Owner quote, 2026-12-02, in response to whether bycoda should manage the skill
descriptions providers may include at session start.

> Önce ölç ve göster

Implementation interpretation: measure eligible description metadata and show
its estimated cost and the limits of adapter evidence before considering a
policy change. The decision grants measurement and display scope.

## Invoked skills are sent as paths

Owner quote, 2026-12-09, after a message with two skill groups (28 skills)
exceeded Antigravity's input limit and lost the request at its end.

> hepsi için "/" kullanalım arkada biz "$" a filan çeviririz […] tüm provider
> lar için path verelim

Implementation interpretation: no provider receives skill bodies from the Host.
Each invoked skill is one line with its `SKILL.md` path after the owner's
message; a group lists its members and the model reads only the relevant ones.
Composers keep `/name`; the Codex adapter converts it to `$name`.
