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

## The switch decides what agents really get

Owner quote, 2026-12-28, after an added Claude account listed none of the owner's
personal skills.

> Açık/kapalı durumu Bycoda'nın Yetenekler ekranı belirlemeli, ajan da açık olanları
> kendiliğinden bulup kullanabilmeli. […] Hook'lar komut çalıştırdığı için onları bana
> sormadan taşıma.

Implementation interpretation: each launch delivers the enabled skills without
writing to the account's folder, a disabled name also covers plugin copies, and the
screen reports what the agent listed.

Owner quote, 2026-12-28, asked about hooks, `CLAUDE.md` and synced plugins.

> bykit hook dışında gerek yok […] claude md kalsın gerek yok kapalı kalsın.

Added accounts get no hook of the owner's but bykit's, which Bycoda adds itself, and no
user-level `CLAUDE.md`. Synced plugins the owner turned off stay off there.
