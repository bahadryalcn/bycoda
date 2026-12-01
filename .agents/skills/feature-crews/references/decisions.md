# Crews decision provenance

Historical owner statements explain design intent; they do not authorize operations or override current owner instructions. Revalidate implementation before using a statement as a current-state claim.

## Library members stay linked to their profile

Owner decision, 2026-11-10, crew member library, source: owner chat:

> tek kayıt.

Recorded decision: a crew member that came from the member library stays linked to that library profile. Library edits update every crew that uses the profile, unless the member was customized inside that crew. Running work keeps the snapshot it started with.

## Calling a member from chat opens its own conversation

Owner decision, 2026-11-10, member calls from chat, source: owner chat:

> Ayrı bir yerde gözüksün ama subagents gibi gösterilsin istenirse ordan tıklayıp açıp konuşabilelim yani.

Recorded decision: calling a member from chat (`@handle`) runs that member in its own conversation. The calling conversation shows the run as a subagent-style card, and the owner can open that conversation from the card and talk to the member directly.

## Crew faces are a group of member faces

Owner decision, 2026-11-10, crew avatars, source: owner chat:

> amcaların toplu resmi olabilir

Recorded decision: a crew is represented by its members' faces together. At large sizes this is a group portrait; in lists the faces overlap; at icon size a small sign stands in. Members have pixel "uncle" avatars.

## Avatars follow the device scene theme

Owner decision, 2026-11-10, avatar theme, source: owner chat:

> evet değişsin.

Recorded decision: member and crew avatars follow the device's ambient scene theme (uncle, droid, Ent, Agent). The stored look is independent of the theme, so switching theme changes how avatars are drawn without changing what was saved.

## Crews are managed on a full Crews page

Owner decision, 2026-11-10, crew management location, source: owner chat:

> tamam olur önerini yapalım.

Recorded decision: crews are created and managed on a full Crews page. Settings keeps only the rail toggle and a link to that page.

## Crew look is stored on the Host; rail visibility is per device

Owner decision, 2026-11-10, crew look storage, source: owner chat:

> dediğin gibi olsun.

Recorded decision: a crew's look (icon and color) and each member's look are stored on the Host and are identical on every device. The "show crews on rail" setting stays device-local.

## Automatic model selection uses shared routing

Owner decision, 2026-11-10, automatic model selection, source: owner chat:

> bu otomatik model seçimi ayrı bir yerden hepsi için hazırlanabilmesi gerekiyor otomatik böyle çalışması gerekiyor yoksa her bir üyeye ayrı bu tanımı yapacaksam hiç bir anlamı yok. Birden fazla automatic model seçimide tanımlayabilmeliyim hatta. Bunlarıda atayabilmem gerekiyor.

Recorded decision: automatic choices use Host-wide routing roles or pools. Pools reference shared ordered entries and their limits; resolve concrete member models at run start.

## Member tools combine

Owner decision, 2026-11-10, member tool profiles, source: owner chat:

> Birden fazla tool verebilmemiz gerekiyor sanki.

Recorded decision: a member's tool capabilities (write code, image generation, browser) combine; the allowance is their union on top of read-only.

## One model order and limit definition for every feature

Owner decision, 2026-11-12, model routing, source: owner work package H:

> one priority order and one limit definition for every feature; crew cost/quality scoring and crew-owned pools are removed

Recorded decision: automatic crew members use the Host-wide routing role `crew.member`, main order or a routing pool. Capabilities and independent reviewer identity remain eligibility filters. Running and historical snapshots retain their concrete models.

## Crews are simplified like Tasks

Owner decision, 2026-11-23, Crews, Automations and Voice simplification, source: owner chat (translated):

> We did Tasks. Let's also do Crews and simplify them, Automation and the voice assistant too. You need to edit every setting, every dialog, settings etc. I do not want anything unnecessary.

Recorded decision: the Crews page has three tabs, Teams, Members and Work. The Work tab is the one work manager; there is no modal work manager or separate Active tab. Each form keeps its common controls visible and puts the rare ones behind one More options disclosure, never nested. Superseded for the Work tab by the decision below.

## Crews keeps team definitions; crew work is on the Work board

Owner decision K4, 2026-11-28, work hub plan, source: owner chat (translated):

> Crews is a separate tool, only team definitions (Teams, Members); the Work tab goes.

Recorded decision: the Crews page has Teams and Members. Crew work is listed on the Work board (Source: Crew, Team filter, `openWorkBoardAt`); a run request opens the crew work dialog (`CrewManagementDialog`) over the page.

## A stopped lead is never restarted by a crew event

Owner decision, 2026-11-30, Stop behavior, source: owner chat (translated):

> Manage it the way another coding tool does.

Recorded decision: a lead the owner stopped (an idle session whose last turn is stopped), or whose turn a restart cut short, pauses its run like an interrupted one, using the shared `isStoppedConversation` rule. Member results and requests then wait without starting a turn; Resume, with its pending delivery, continues. `list` has only status metadata, so the next tick, which reads the lead anyway, applies the full rule.

## The Host starts crews from the owner's message

Owner decision, 2026-12-01, crews in chat, source: owner chat:

> Ekip ve ekip üyesi anmaları ile `/crew` komutu çalışmalı, ilgili işi başlatmalı. `/crew` menüde görünmeli.

Recorded decision: `host/sessions/owner-crews.ts` starts the work for `/crew:name` and for mentions, under one request id for each message and target. `/crew` no longer asks the model to find or message a crew, because a model cannot start work exactly once; it always starts new work, also when that crew already has a lead. The menus and the Host use the same tokens (`crewMentionTargets`). Targets whose names give the same token get a suffix from their id, a handle always means its member, and a shared or unknown `@crews:` token starts nothing. Plan turns start nothing. A run that waits for a model counts as started. A message with the same text as the failed, stopped or interrupted run before it reuses that run's request ids, so a retry does not double real work; changed text starts new work. A provider that is off has no models for crews.

## A name that is also a file starts no crew

Coordinator decision for the release, 2026-12-01, crews in chat, source: task brief:

> Typed handles still work, but a name that is also a listed file or folder starts nothing by itself. The owner then needs the clear form (`@crews:…` or `/crew:…`). The agent and the owner get a short note that says this. If the file list can't be read, the same applies.

Recorded decision: `host/sessions/crew-plan.ts` compares each bare name that matches a crew or member with the names that `fileMentionNames` gives for the chat's folder, ignoring case. Names that several files share count too. A bare name that matches only a nested folder still starts its target; the owner has not decided on that. A list that may miss files (a limit, a failed read, a skipped or empty nested folder, a link in a folder without Git, or a folder that Git ignores) counts as unreadable. Code that decides something because a file is not listed uses `listAllHostFiles` and checks `complete`. The agent goes on with the message, because the owner may mean the file. Nothing in code or quotes starts a crew: the Markdown parser finds indented code, and code and quotes inside lists, and the rule notes and files share also applies. Composers and saved drafts keep the indentation that makes the first line code, also after a mode command such as `/draft` (`trimMessage`, `messageAfterCommand`). The Host also reads the text after a leading command or skill on its own; a path is neither. HTML tags and the addresses and titles of links start nothing. Every target gets the message without the `/crew` command, and the limit of five counts the command's crew. A user block whose id differs from the owner's message id, such as a queued row's, keeps that id as `ownerMessageId`, so a retry finds the work. A retry is followed back through earlier retries, also when steers were joined to it. For an Operator message, both the comparison and the request use the text without the command (`operatorRequest`), as in the engine. A branch drops `ownerMessageId`. The text is never part of a request id, so edited text cannot start the work twice; the owner is told that it did not reach the crew or member, and to change the wording for new work, because the same text can count as a retry. A row edited to name another target starts that one, and the first keeps working. Nothing more starts after a Stop.
