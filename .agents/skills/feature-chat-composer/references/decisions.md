# Chat composer decision provenance

Historical owner statements explain design intent; they do not authorize operations or override current owner instructions. Revalidate implementation before using a statement as a current-state claim.

## Refuse sends while disconnected and settle unsent stops locally

Owner decision, 2026-12-18, source: owner chat, “böyle takıldı mesela bağlantı yoksa mesaj atamamalıydım. en azından stop edebilmem gerekiyor ama onuda yapamıyorum”.

When a remote machine is unreachable, turned off, or needs sign-in (`blocksSending`), the composer refuses sends and keeps the draft in place instead of queueing an optimistic turn behind a background reconnect. A stale saved preview (`pageCacheOnly`) while disconnected does not display a live running turn. Pressing Stop settles any local send proven never to have left this computer (`not-sent` or unused unsent row) immediately without requiring the offline Host, and surfaces an explicit error instead of stalling or silently dropping Stop when a Host run cannot be reached.

## Subagent avatars beside the draft

Owner decision, 2026-12-15, source: owner chat, “daha sıkı olsun avatarlar”.
Keep Clear above the tightly stacked avatars when space allows. In reading mode
and short drafts, show one avatar and the remaining count without growing the field.

## Composer surface on the Pure background

Owner decision, 2026-11-01, composer surface, source: owner chat:

> this area's color is 1e1e1e; use 0e0e0e instead, and in light mode the opposite or something suitable (translated)

Recorded decision: on the Pure background the composer is no longer the mid-gray step. It is one quiet step above the pure ground, with a faint lift in dark mode and a faint tint in light mode. The composer border keeps the writing area distinct. This supersedes the general rule that composer roles stay unchanged, for the Pure background only. The implementation was source-checked, not visually verified, when recorded.

## Translucent chat writing surface

Owner decision, 2026-11-21, chat appearance, source: owner chat:

> Burası yarı saydam bir yapı olması gerekiyordu hatta

The session composer lets the conversation backdrop show through its theme fill. Reduced transparency and forced colors use a solid fill. The question form that once docked above it shared this surface; that is superseded by the 2026-11-30 entry below.

## Provider, account and model switches as one transcript row

Owner decision, 2026-11-07, switch history, source: owner chat:

> I think we could merge these into one: provider icon - account name - model, written into the history and shown on a single line; how about that? (translated)

Recorded decision: provider, account and model picks no longer post "Continuing with …" status text. `recordModelSwitch` writes a `modelSwitch` system row (`modelSwitchHistory.ts`) showing provider icon, account and model before and after the latest switch. Picks with no message between fold into that row with a count and a timed history. A pick made during a running turn is recorded as waiting and is settled when it applies or dropped when it fails or is withdrawn. A ready handoff divider that the row already names is hidden; preparing, failed and cancelled handoffs still show.

## Reply and selected passages

Owner decision, 2026-12-12, chat transcript:

> reply işini bizde yapalım ama seçerek yanıtlama işi de kalsın.

Keep both entry points. Reply appends a reference to the settled answer without replacing a draft selection. Add citation uses the selected passage and the composer caret. Both use the same snapshots and reuse an identical source, passage and comment.

## Citations as inline quote tokens

Owner decision, 2026-11-08, chat citations, source: owner chat:

> like an image for the chat, I should have been able to mention it easily inside a conversation sentence (translated)

Recorded decision: Add citation writes a `[quoteN]` token at the composer caret (or the end) so a quote can be named inside a sentence, the way `[imageN]` tokens work. The snapshot itself still lives outside the textarea; quote chips show their `quoteN` label, removing one renumbers the remaining tokens, and sent messages show the token as a pill that highlights or jumps to the source. The provider projection labels each snapshot with its `ref` token. This supersedes the earlier rule that the editable text carries no citation content.

## File comments live with their chips

Owner decision, 2026-11-28, file comment chips in the composer, source: owner chat:

> ilk eklendiğinde 2 side gözükmeli. Çünkü bunu referans olarak başka yere çekebilirim konuşma içerisinde. silincede silinmesi gerekiyor kesince kesmeli tekrar kopyalayıp yapıştırırsam gözükmeli

Recorded decision: a file comment shows its row above the draft and its chip in the text at the same time. A user edit (Backspace, Delete, cut, undo) that removes a file comment's last chip removes the comment; a comment that had no chip before the edit stays. Removal only marks the comment `dropped` in the open editor, so `[quoteN]` numbers never move while editing and an undo or redo that brings a token back revives its own comment. `serializeCitationDraft` leaves dropped comments out and renumbers the rest whenever the draft is saved or sent. Copy and cut put the tokens and their snapshots on the clipboard (`application/x-bycoda-citations`), and paste appends them as new citations with fresh ids, spaced from a neighbouring word. Message quotes keep the earlier rule: deleting their token keeps the quote, and copy/cut leave them on the native clipboard. Programmatic draft replacement never removes a citation. Known limit: removing a message quote from its row renumbers the open text, and undo does not reverse that.

## Terminal results are blocks, not raw text

Owner decision, 2026-12-01, code-run results in the chat, source: owner chat, with a screenshot of the raw JSON in the composer:

> bu çıktıda chatte bu şekilde gözüküyor bunun yerine blok olarak gözükmesi gerekiyor skill gibi yada resim dosya gibi ... kullanıcı terminal çıktısına tıklarsa dialog açıp detayını gösterelim tekrar ve copy de koyalım.

Recorded decision: the result of a chat code block is a citation (`TerminalCitation`), so it uses the same draft, queue, send and clipboard paths as quotes. It follows the file comment rules above (`isChipCitation`): a row and a chip in the draft, and a user edit that removes its last chip removes it. A sent message shows it once, as a chip where the text names it and otherwise as a block. Every form opens the read-only `CodeRunResultDialog` with Copy. `projectChatCitationsForProvider` sends the command, folder, shell, exit code and bounded output as data. A malformed result stays ordinary text.

## Delivery notice as a dismissible pane card

Owner decision, 2026-11-18, queued-message delivery status, source: owner chat:

> durum bildirimini burdan kaldır chatin üst ortasında kart şeklinde gelsin … alert ile gösterelim warn error şeklinde kapatılabilir olsunlar … tıklayıp geri açabilelim

Recorded decision: the delivery status notice no longer renders in the queue card or the composer notices. `DeliveryProgressNotice` renders one shared `Alert` (warning or danger, dismissible) as an in-flow banner at the top centre of the chat pane body in `SessionPane` (issue #283: an absolute overlay covered the transcript and collided with Find; the transcript and its Find bar now sit below the banner), so local and remote panes share it. The queue card header keeps only short state labels plus an icon button that re-opens a dismissed card. Dismissal lives in `deliveryNoticeDismissal.ts` per notice (a waiting notice per message, so automatic retries do not re-show it), and a delivery review request re-opens it. This is a deliberate in-pane exception to the Alert note that floating notices are Toast.

## Subagent notices do not wait for sibling subagents

Owner decision, 2026-11-29, queued head while delegated subagents run, source: owner chat, after comparing reference tools that wake the parent on every child result or question:

> tamam dediğine göre yapalım

Recorded decision: after the parent's turn, only an owner's queued head waits for the session's delegated subagents. A head authored by a subagent (its completion or its message) is sent at once, also while siblings still run (`queuedHeadWaitsForSubagents`, used by `autoSendMode`). Queue order is unchanged: a notice behind an owner's message waits with it. The Host batches notices that arrive during a parent turn into one row, and a completion notice states how many of the group's background runs have finished.

## Steering is a queued row the Host sends when the turn is ready

Owner decision, 2026-11-30, steering and queue intake, source: owner chat (translated):

> Look at the steer and queue intake logic too ... these should work the same way as well

Recorded decision: every accepted steer is a durable Host queue row with a Host-only "steer when ready" mark for that run (`steerWhenReady` on the queue, written only by the Host, read-only on the wire). The Host sends marked rows in queue order, one at a time and at most once, when the turn can take them (for Claude never before its first `command_lifecycle` record). If the turn ends first, or the provider certainly did not take the message, the row runs next from the queue, in its place; an uncertain delivery is held and never sent again. The Host never refuses a steer for readiness and never hands the message back to the client: the old undelivered draft and its refusal are gone. If the turn ended or is ending normally when the steer reaches the Host, or another turn replaced it, an owner's steer is queued as an ordinary row with the same id and never written into another turn; in a conversation that was stopped or interrupted it is refused. A steer's receipt never says it was delivered. Stop leaves the rows queued; removing a waiting row cancels its steer, while editing keeps the mark (promotion waits during the edit and the edited text steers).

Refinement, 2026-11-30 (review of the first version): only a steer that an owner's client sends through the command service may run next from the queue (the engine's `command(…, { ownerClient })` option, set only there; a command's own fields can never choose it). Every other steer (delegation, the assistant's manual and Work messages, conflict coordination) is run-only: a durable Host-only mark (`steerRunOnly`) says its row is removed for good when it certainly was not written (the run ended, Stop, the readiness limit, a provider refusal, a restart) and held as `deliveryUnknown`, never sent again, when it may have been. `commandDelivery` for such a steer answers `delivered`, `unknown`, or `not_delivered` once it can no longer be written; at its deadline or on abort it withdraws an unclaimed row atomically and answers `not_delivered`, a claimed one is `unknown`. Delegation waits for that answer: "steered" only when delivered, otherwise `auto` waits or queues to the parent and `steer` fails as not offered. A read error never makes a claimed steer run again: only a session that does not exist counts as "not written".

## A steer never stops or restarts running work

Owner decision, 2026-11-30, steering a running command, source: owner chat (translated from Turkish):

> Say a job is running, a command is executing. If I steer a message, the earlier job is cut off completely and the new message is handled. But shouldn't the earlier job keep going?

Recorded decision: Steer never stops, cancels or kills running work, and the earlier turn finishes. This replaces the earlier rule that the queued row's Steer for another model, provider or settings stopped the turn and restarted it with the row's own model (nothing in the app stops a turn on Steer now). Steer on such a row leaves the turn alone: the row keeps its place and its own model and runs next from the queue, and the row says "Steer waits for the turn". Claude steers are written with `priority: "next"` (never `"now"`, which cancels in-flight tools) and, before the write, move foreground subagents of the turn to the background (control request `background_tasks`, bounded wait, Stop cancels the wait) so the steer is read at the next step. Codex steers wait for `turn/start` to report the turn id (`steerReady`). When Claude Code drops a steer unread (`cancelled`, `discarded` or `refused` before it started, not caused by Stop), the turn still ends and the owner gets a notice; the message is not written again by itself. Not decided here: showing an unread Claude steer as "waiting to be read", and sending a dropped steer again automatically.

## Questions advance in the composer

Owner decision, 2026-12-15, from chat:

> düzelt o zaman hepsi composer üzerinden sırasıyla gösterilsin

Refinement, 2026-12-17, from chat:

> soru geldi aslında direk composer da gözüktü seçim yapıp yazı yapıp gönderdim ama resimdeki gibi oldu ve gönderilmedi hem transcriptte soru gözüküyor şimdi hem composer da cevaplarım gözüküyor. nedne bunu düzeltmemiz gerekiyor.

Show one question at a time in the composer, including question lists printed at the end of a reply. Keep the original stored transcript intact. Finishing a printed question set submits the combined answers directly as a chat message (leaving any stashed composer draft intact) instead of dumping them into the composer draft; only a provider request sends a Host question answer, and Dismiss closes the dock locally without sending. Once answered, display projection (`withoutQuestionEcho`) pairs the printed questions with the numbered reply so the transcript renders an answered `QuestionAnswerCard` (desktop) / `QuestionAnswerEcho` (mobile) instead of duplicating the raw option list above the reply.

## The open question is the last item of the chat (superseded)

Owner decision, 2026-11-30, question card, source: owner chat (translated: questions are built into the composer; if they were in the chat instead, no second scroll would be needed; redesign the Next, Cancel and attach parts; the "Waiting for your answer" text seems unnecessary):

> questionlar composer a entegre geliyor bunun yerine chat entegre gelirse 2. scroll a gerek kalmaz. ... ayrıca buranın tasarımınıda düzetelim. next cancel butonları çok kötü attach kısmı çok kötü. Waiting for answer kısmına gerek bile yok sanki.

Recorded decision: a surface with a transcript shows the open question as the last item of the latest turn, in the chat's own scroller and column (`TranscriptQuestionCard`, passed to `AgentTranscript` as `questionCard`). It is never a virtual row, so scrolling it out of view keeps the mounted form; drafts also live in `questionDrafts`. The card has no scroller or height limit of its own, no docked fill and no glass; the composer below stays usable and keeps today's send and Stop rules. A surface with no transcript (an empty or loading chat) keeps the card in the composer. Following the end shows the card's start when it is taller than the window; while the reader works in it, its top edge is the scroll anchor; a reader who scrolled up is never moved, and the jump pill reads "Go to question" while the card is out of view and `questionAwaitsAnswer`. This replaces the docked, glass-filled card and the temporary height limit above the composer. The idle "Waiting for your answer" line is gone (the form's description still announces it).

## The Host prepares the owner's message

Owner decision, 2026-11-30, features lost when the Host became the only runner, source: owner chat (translated: make everything work; whatever is most correct, let us do that, I want nothing short-term):

> çalışır olsun herşey

> en doğrusu neyse onu yapalım kısa vadeli birşey istemiyorum

Recorded decision: the Host, not the app, expands the commands that only change the prompt (`/subagents`, `/epic`, a provider's escaped command) and acts on references (notes, files, crews and members, work items, saved servers), so sends, a new conversation's first message, queued rows, steers and mobile share one path (`host/sessions/owner-message.ts`). It does this only for text the owner wrote: a command from a paired device in the Host's records that nothing marks as agent text, whose queued row, if any, is the owner's, and that does not send an agent's saved draft unchanged (a draft the owner changed is theirs; `ownerClient` alone is not proof), a queued row without an author (`ownerRow`, set only by the drain), or a steer row without an author that is not run-only. Text from agents, automations, notices or quotes never expands and never starts work. References are added after skills expand, so a name inside a note never runs a skill. The Host starts the crew of `/crew` itself; the prompt only tells the agent not to ([The Host starts crews from the owner's message](../../feature-crews/references/decisions.md#the-host-starts-crews-from-the-owners-message)). A crew's request id comes from the conversation and the message or queue row, so one message starts each work once. A crew that cannot start does not stop the accepted message; the agent tells the owner. The stored message keeps the typed text. `/task` and `/automation` start no turn (see the next decision); the pane also refuses there a command without a request or one Plan mode cannot run. Text that the Assistant Room's AI or an agent sends through the app carries `agentText` and never counts as the owner's. Text that Room only puts into the composer becomes the owner's when they send it. The owner's own voice messages have no mark and count as theirs. When a client undoes the removal of a queued row that an agent wrote, the Host restores its author or mark from a saved hash of its content. An answer to a question follows the same rule: the Host saves with the question whether an agent gave it, and its message keeps that mark. Only the owner's answer may start skills in Codex.

Same decision, CI repair and senders outside the pane: the Inbox sends CI logs as `ciContext` next to the short visible text (capability `sessions.ciContext.v1`, at most 24,000 characters). The model reads `ciContext` instead of the text, and the Host stores both. CI logs are not the owner's words, so no command, skill or reference in them runs. The message always starts its own regular turn: the pane refuses it while the conversation is busy, and it never becomes a queue row or a steer. A conversation's pane sends its messages, so a caller that has just opened a conversation uses `submitWhenOpen`, which waits for that pane. A composer never uses it, because it would clear its draft before the send is accepted. `onTurnEnded` reports the result only while the pane stays open.

Owner decision, 2026-12-01, bycoda's own commands:

> Diğer komutlar: `/task`, `/subagents`, `/epic` ve `/automation` menüde görünmeli. Elle yazılınca da modele düz metin olarak gitmek yerine kendi işlemlerini yapmalı.

Recorded decision: the pane creates the task of its own `/task` and opens the proposal of `/automation` (`useAppCommands`). An owner's `/task` that reaches the Host makes one to-do task without a turn (`host/sessions/owner-task.ts`); the task, its chat row and its receipt commit together. A steered `/task` waits as an ordinary row, and a marked one leaves the steers behind it in place. If the model settings changed since an unconfirmed attempt, the message's existing task still settles its row; different words never do. The receipt says `turn: "none"`, and only that mark means that there is no turn to wait for or stop, never a missing `runId`. `/task` refuses cards, attachments, Plan mode and chats without a project. The Host refuses `/automation`, because the owner reviews its proposal and only the desktop app shows it. Only the owner's text counts.

Same decision, the pane's `/task` after a lost reply: just before the send, the app saves its id, time and target without the request's text (`sessionTaskReceipts.ts`), and sends nothing if that fails. For 24 hours from that first send, the same text in the same chat looks for that task first, only on the same Host and project. Once the result is known the record goes, so the same text makes a new task. An existing task is shown as one. If that task is gone, the chat now points to another machine, Host or project, or the record is expired or damaged, only the owner's choice uses a new id. An expired or damaged record keeps no id, stays a question until then, and goes with its chat. A first send's record also goes when its request certainly never left this computer. A Host refusal does not prove that nothing was written.

Same decision, two windows: one Web Lock per request text covers a whole attempt, with no send without it (`sessionTaskLock.ts`). A finished attempt leaves a marker without text for 24 hours, so a send that was already waiting uses that task. "Create new task" counts only while the records it was shown with are unchanged. After two minutes a hung attempt loses the lock; it may not send, save or remove anything after that, and an id it had already sent is used again.

Same decision, a `/task` that created nothing: its text goes back to the composer. If the composer has newer text or its pane has closed, it is kept once with its chat's unsent messages and the reason (`keptTasks.ts`). It is never sent on its own or as plain text. Its Try again follows the rules above, and it leaves the list only once its task is known. The saved record goes after it, so a crash in between cannot lead to a second task.

## A steer leaves the conversation where it is

Owner decision, 2026-12-01, steering and scrolling, source: owner chat:

> Steer edince bütün sohbet silinip yeniden yazılıyormuş gibi yenileniyor. Son mesajım en üste atılıyor ve altı boş kalıyor. Mevcut içerik yerinde kalmalı.

Recorded decision: in the transcript, the turn that started the run and the steers after it (`continuationOf`) are one run (`runStartIndex`). No part of it settles, folds or shows its changed files before the run ends. Only the prompt that starts a run returns the reader to the end and plays the prompt animation; a steer never does. A reader at the end keeps following; a reader who scrolled up is not moved. The space "prompt to top" reserves belongs to the whole run: its last turn reserves only what the turns above it leave (`data-transcript-run`, `syncTranscriptViewport`).

## A waiting steer reads as sent, not queued

Owner decision, 2026-12-02, steering display, source: owner chat (translated from Turkish):

> Instead of writing "Steers when ready" here [in the queue], let's show it in the chat, quietly, as if the message had gone. Below it we write "Steers when ready" in quiet italics; this is nicer because it gets mixed up with the queue.

Recorded decision: a row the Host waits to steer is not listed in the queue card. The transcript shows it after the running turn as a faded message of that run (`steerWaiting`, `continuationOf` the run's prompt) with an italic "Steers when ready" and no message actions; when the Host writes it, the real block with the same id replaces it. This replaces the 2026-11-30 card row with edit, reorder and remove for a waiting steer. A row whose delivery is in doubt, or one the Host releases to the queue, shows in the card as before.

## Handoff works for every chat again

Owner decision, 2026-12-01, handoff, source: owner chat:

> Bunları yeniden çalışır hale getir, gerekiyorsa Host tarafını da yaz. 27. Handoff.

Recorded decision: the Host that owns the source makes the summary (`sessions.contextual.preview`), because a pane holds only part of a long chat. Nothing is created or sent until the owner sends. The unsent card lives in the window and its workspace snapshot. The message takes it as `handoffCard` (capability `sessions.handoffCard.v1`, at most 16,000 characters of summary), and the Host's ordinary handoff puts it in that turn's prompt once. A conversation that already received a summary refuses the same one under a new request id. Cards follow one rule set, `src/features/connections/model/messageCards.ts`: the composer names the cards a message takes, the message owns them, and a copy goes back with a refused message. A managed workspace is never shared with the new chat; another checkout is. The first turn adds a `branchOrigin` row with `kind: "handoff"`, whose session id is the Host's.

## Second opinions work for every chat again

Owner decision, 2026-12-01, second opinion, source: owner chat:

> Bunları yeniden çalışır hale getir, gerekiyorsa Host tarafını da yaz. 28. İkinci görüş.

Recorded decision: the Host that owns the source writes the request (`sessions.contextual.preview`), then a new conversation opens beside the source and its pane sends that text at once, marked with `secondOpinion` (capability `sessions.secondOpinion.v1`). The marked text quotes another reply, so it is never the owner's words: no command, skill or reference in it runs. The reviewer's task comes first. The user's request, the reply, the file names and any CI text follow as one closed JSON block of data. The Host shortens each field before it builds the block and marks the cut, so a long turn is never refused, and a reply of up to 20,000 encoded characters is sent whole. It always starts its own turn and never becomes a steer, a queue row or a composer draft. A message that was certainly not sent is kept in one place only: in a notice with Retry until that notice is dismissed, or saved in its chat with Try again, also when the pane closes first. A message that may have been sent is never sent again. The conversation is titled "Second opinion", and its first row links back (`branchOrigin`, `kind: "secondOpinion"`). As with a handoff, a managed workspace is never shared, so the request tells the reviewer to stop when its checkout does not have the work.

## A new chat from a reply works again

Owner decision, 2026-12-01, branching, source: owner chat:

> Bunları yeniden çalışır hale getir, gerekiyorsa Host tarafını da yaz. 29. Yanıttan yeni sohbet açma.

Recorded decision: the Host that owns the source makes the branch (`commands.dispatch` type `branch`, capability `sessions.branch.v1`, `host/sessions/branch-session.ts`), because a pane holds only part of a long chat. The branch ends at the sent reply, not at the last row of its turn. Only that reply must be unchanged, so an earlier reply can be branched while a later turn runs. The new chat starts from an ordinary `create` and takes only checked blocks and settings, so runs, queues, drafts, questions, approval grants, provider conversations and usage of the source never reach it. Block authors stay, so an agent's text never becomes the owner's. Conversations that other work owns are refused, because a copy would lose their limits. An unmanaged checkout is shared whatever the project policy is, and a missing one is refused, because the history describes its files. A managed workspace is never shared. The app keeps the request id until the outcome is known, also when the reply is clicked again, and checks `commands.status` before it sends that id again; after a refusal it uses a new id.

## A new chat says when it works on other files

Owner decision, 2026-12-01, branching, source: owner chat:

> Bunları yeniden çalışır hale getir, gerekiyorsa Host tarafını da yaz. 29. Yanıttan yeni sohbet açma.

Recorded decision (an engineering choice after a review, not the owner's words): the project's workspace setting chooses where a branch of a managed chat works, also when that is the project folder. This never happens silently: the origin row (`branchOrigin.place`) and the replay name the project folder or a new worktree without uncommitted changes. Handoffs and second opinions compare their folder with the source's and say so in the row and to the model. Work still running in the source is marked as interrupted in the copy. A definite refusal releases the prepared workspace (`host/managed/prepared-workspaces.ts`); an unknown result keeps it for the retry.

## Pasted text keeps its images

Owner decision, 2026-12-01, pasting a message with images, source: owner's 0.7.41 request:

> İçinde görsel olan metin dosyaya dönüşmesin. Metin mesaj kutusunda kalsın, görseller metindeki yerlerinde ve sırasında eklensin. Model de görselleri görebilsin. ... Panoda görselin kendisi yoksa ve görsele güvenli şekilde ulaşılamıyorsa görseller sessizce kaybolmasın. Metin yine kutuda kalsın, hangi görsellerin eklenemediği açıkça gösterilsin.

Recorded decision: see "Pasted text with images" in `attachments.md`. Image addresses in copied text stay literal. Text without images still becomes a file when it is long.

On 2026-12-02 the owner said, “bir yazımı not defterine kaydedip tekrar chat e yazamıyorum.” Copy now retains explicitly copied attachment bytes in the current app profile and leaves opaque references in plain text. Paste can resolve those references through the profile store. External app IDs, paths and web addresses grant no file access.

## Long answers to questions

Owner decision, 2026-12-01, answering questions, source: owner's 0.7.41 request:

> Uzun cevaplar sorunsuz gönderilmeli

Recorded decision: one answer reply carries at most `MAX_QUESTION_REPLY_CHARS` (100,000) characters across ids, custom answers and notes. The card holds Send and says so; the Host refuses the same reply with `QUESTION_REPLY_TOO_LONG`.

## Inbox items and notes are context, not typed text

Owner decision, 2026-12-01, notes and cards, source: owner chat:

> Notlar ve kartlar: Sohbete eklenen notun içeriği modele gitmeli. Not ve inbox kartları görünmeli, inbox'tan iş başlatılabilmeli.

Recorded decision: an inbox item is a message card (`inboxCard`, capability `sessions.inboxCard.v1`), and `text` is only what the owner typed. The Host adds notes and items after commands, skills and references. A message with a card is never steered. An inbox discussion keeps its item on the session (`inboxAsk`), so follow-ups and steers get it too.

`skillText` has the owner's own words in the current message; `""` means none. The final provider input is checked against it in one place, `harness/core/ownerText.ts`, so a new kind of added text is covered too. Everything else, including old owner messages in a replay, must not start anything. Codex gets a block for each outside `$name` and a space in outside links. If outside text has an `@` mention, Claude gets the owner's words again as the last block. Code in the text stays exact. This follows the Codex and Claude versions that were read; other providers' mentions are not changed. Callers that leave out `skillText` get no protection. Only a command that `providerCommand` knows for certain may leave out a discussion's rules.

A task, epic or automation run counts only the words a paired device saved for it, as the Host recorded them (also for a crew or member that a message names), or the form text of a task or epic with the origin `board` or `mobile`, and only if they are exactly in the final prompt (`host/sessions/saved-words.ts`). A reviewer's finding, check output, event or agent's text in the same prompt starts nothing. A skill's body is not typed either, so a name or file in it starts nothing by itself (Codex skill, Claude attachment). A retried task turn is the Host's text and starts nothing. Known limit: an answer's `skillText` has all its saved custom text and notes, and Codex may join several answers, so a name the owner typed in one of them counts for all of them.

## Details of mentioned work items

Owner decision, 2026-12-01, work item mentions:

> İş kaydı anmaları: Şu an yalnızca adı gidiyor, ayrıntıları da otomatik eklenmeli. Önce kısa bir tasarım çıkar, sonra uygula.

Recorded decision: the Host reads the details of up to 5 items when it sends the message, outside database transactions, and adds them only to the text for the model. They are other people's text: reference data, added after typed text expands, never in `skillText`, and nothing in them runs. Only names the owner typed count. GitHub uses the Host's `gh`; the main app window reads the others with its own sign-ins. Code host items must be in the project's own repository, hidden Jira projects and locked projects stay closed, and sign-ins never leave the app. A failed or late read (about 4 seconds) never blocks the message, and Stop ends the wait before any crew starts. A handoff budget counts the text of that one read. A missing item keeps its name, and its link only if it is already known under the same access rules; an address is never guessed.

Engineering choice after a review, 2026-12-01 (not the owner's words): earlier context after a provider switch goes out at most once. The run saves that it holds the context, then, just before the provider call, that it may be sent. If it was certainly not sent, it waits again, also after a crash. A newer handoff takes its text along. If it may have been sent, it is never sent again, and the chat says so. After a rewind, only the replay has the transcript, unless the client sends its own context.

## Side questions run on the Host

Owner decision, 2026-12-01, side questions, source: owner chat:

> Bunları yeniden çalışır hale getir, gerekiyorsa Host tarafını da yaz. 30. Yan soru.

Recorded decision: the chat's Host stores side threads in their own table (`side_threads`), not in the chat's blocks, and runs each answer as a text prompt with the provider's read-only limits, built from the chat's history (capability `sessions.sideThreads.v1`). It never uses the chat's turn, queue, provider session or `busy` state. Each answer uses the chat's current provider and account, and no provider thread is resumed. A saved "running" thread without a live run reads as interrupted. A repeated request id runs once, and a deleted thread leaves a marker, so a late request cannot bring it back. A provider that bycoda cannot limit to reading is refused. That includes Cursor, whose Ask mode is a provider setting and not a limit, and Grok, whose `dontAsk` mode still runs tools the owner's rules allow. Claude gets only Read, Grep and Glob. Pi and OMP are checked for their read-only limits before they start, and an outdated CLI is refused. Old threads in blocks are neither shown nor deleted.

A question that is stopped, deleted or left by its last pane before it was sent is never sent. Stop and a closed pane keep its text. Once accepted, it continues without a pane or connection. One guard (`host/side-chat/run-guard.ts`) ends desktop and phone questions at shutdown, when their chat is deleted and when its worktree is removed. A phone question has no request id, so an equal request joins the running answer, or gets a successful one again for two minutes.

## Messages that return to the composer

Recorded decision, 2026-12-01 (from the release review, not an owner quote): a returned message comes first, and the unsent draft follows after an empty line, with its files and citations (`joinReturnedMessage`). If the draft has text, files or citations, no leading command or skill name in the returned text may act on it. The first character of each becomes inline code (`` `!`ls ``, `` `$`review ``), and the composer says so. A `\` is not enough: Codex still reads `\$name`, and nothing removes the `\` before the model gets the text. With an empty draft, the returned commands still work. Crew and file mentions still apply to the whole message.

## Unsent messages: one row, saved first

Recorded decision, 2026-12-01 (the coordinator's choice, not an owner quote): an unsent message has one Host row. While an unlocked row exists, its request was never dispatched, unless the Host refused it. Try again saves its id first. The outbox takes the message and the row is cleared before dispatch. A refusal is saved before its request is settled. Text goes back to the composer or the queue only while its row is locked, and the row is removed after that save is confirmed. An unclear result stays locked until the owner chooses **Use this copy**. After a restart only the owner may resend: the automatic check never sends a saved message. A saved `!command` is never run or sent by Try again. It goes back to the composer, and the owner sends it from there.

## Sending a message: no banner, no draft controls, and the box stays

Owner decision, 2026-12-01, source: owner screenshots (translated):

> When I search skills, the best match must be at the top, when there is a single skill that matches.
> When I send a message, things like this appear at the very top; fix that. … It can be shown directly here [the Send button]. These draft parts aren't needed at all. … How does the area where we write messages disappear? Look into that too and fix it.

Recorded decision: in every skill picker the best match leads (`rankSkills`). A skill whose name or command matches comes before a group that only has it as a member. At an equal match a group leads, except that a command typed in full is always first. This replaces "matching groups lead".

Progress of a send is on the Send button (`sendingLabel`), never above the transcript; failures and what needs the owner keep their notices. `dockComposer` never depends on a block: a steer the Host writes has `draft` and `followUpDelivery`, is no saved draft (`sessionDraftBlock`), and shows as a normal bubble while it is pending. The owner's saved draft is in the composer on every chat (`useSavedDraftProjection`) and has no Send button in the transcript. A draft an agent or an app request wrote keeps Send and Remove, because in the composer its text would become the owner's. A message sent from the pane always brings the transcript to its newest turn.

A turn removes only the draft that its message names (`draftBlockId`); other drafts stay and are no part of what a provider reads. With a draft, the message's file list replaces the draft's files, also an empty one; without a list the Host keeps them (Send draft on a card, and phones). The box marks a draft's files as the Host's, so they are sent as references. The box is tied to a draft only while it holds it: emptying the box ends that (`draftCache`), and a refused Send restores it. Everything else (a command, a message with a card, a steer or queued message, anything typed after clearing) is an ordinary message and never touches the draft, and neither do a rewind, its undo or `/clear`. A draft the box does not hold is shown in the chat with Put in message box and Remove draft. A draft the Host sent only in part (`remoteContent`) is loaded whole before it goes into the box, and one the Host has not confirmed stays out of it.

2026-12-25, owner: "birde böyle sarı loading geliyor neden? aşağıda da loading var zaten". A refusal that ends by itself (`sendWaiting`: loading, a retried queue read) is no warning: Send explains it, and one muted line appears only after an early Enter. The warning tone is for what the owner must act on. A branch or workspace name that is still being read holds its place without a spinner or text.
