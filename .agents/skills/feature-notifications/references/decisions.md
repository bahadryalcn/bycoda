# Notification decisions

## Routine notice placement and history

Owner decision, 2026-11-17: "bunlar sağ üstte açılsada sadece uyarı ve hatalar ortaya gelse" and "daha sonra takip edeiblecieğimzi biyere" (routine notices at top right, only warnings and errors at center, with somewhere to revisit them).

Shared toasts default to top-end for information, success and progress, top-center
for warning and danger. Explicit placements and decision-request slots retain their
contracts. Plain-text toast summaries join the existing capped device-local
notification history; expiry and dismissal do not remove them. Provider update
completion is announced even after its launch notice closes. Children, action
payloads and secrets are never scraped into history.

## Application-owned approval presentation

Owner decision, 2026-11-07: "I do not want native approvals; if permission is needed they should be requested from inside the app, even from the chat" (translated)

Native code retains exact source, operation and reply authority. Required approvals appear in the source chat when visible, otherwise in the shared application confirmation. No platform-dialog fallback; unavailable or revoked presentation cannot grant consent. Full access reuses only existing execution permission and does not expand separate publication, credential, clipboard/input, persistent-access, privacy or delegation authority.

## Notification history is the common log

Owner decision, 2026-11-10: "Ortak bi yapımız olması gerektiğini düşünüyorum" ("I think we should have one common structure"), and, asked whether finished and failed events should be listed in the panel: "tamam bunları ... yap" ("okay, do these") (translated)

The Notifications sheet history (capped, `bycoda.notifications.history.v1`) is the common log of what the app announced, not only approvals and questions. It replaces the earlier rule that history is not a ledger of every notification. Kinds: approval, question, finished, failed, reminder, assistant, background, account, owner (see "Owner requests are listed and logged"). An entry opens a conversation or a `background:*` target. An event is logged when its event-kind setting allows it, even when the banner was suppressed (focused window, banners off); a muted project is not logged and a locked group is logged with masked text. It remains capped, local to this device and is not a resolved state.

## One list with a new-arrivals badge

Owner decision, 2026-11-11: "tek bir liste olsun pending ler en üstte gözüksün kendi kartı altında" ("make it one list; pending ones appear at the top inside their own card") and "sağ alttaki ikon ve badge filan hiç birşey yok" ("the bottom-right icon has no badge at all") (translated)

The sheet has no Pending/Recent tabs: pending requests sit in one card at the top, the log follows, and a request that is still pending is listed only in that card. The bell badge counts pending requests plus log entries newer than the device-local "last looked" time (`bycoda.notifications.seenAt.v1`), which opening or closing the sheet advances. This replaces "not an unread state" above with a single time marker; there is still no per-entry read flag, and the marker never resolves or dismisses a request.

## Owner requests are listed and logged

Owner decision, 2026-11-15: "bunları düzeltelim lütfen hepsini" ("let's fix all of these, please") (translated), about application approvals and secret inputs that lived only in memory and appeared in neither the sheet nor the log.

While live, each owner approval or secret request is a row in the pending card with its title and time left, and counts toward the bell badge. A click opens where it is answered: its conversation when it has a session, otherwise the shared confirmation that is already open. Only the title is ever shown or stored; the message and secret values never are. When it is answered, denied or expires it is logged once with kind `owner` and its outcome (approved, denied, expired). A secret input exposes no outcome event, so its log entry says expired after the deadline and closed before it. The entry is not openable.

## Finished means the delegated work ended too

Owner decision, 2026-12-25: "bunu düzeltelim lütfen" ("let's fix this, please") (translated), about finished notifications that arrived while the conversation's subagent sessions still ran.

A turn that ends while its delegated children run is not finished, on the desktop and in phone pushes. One finished notification follows when the last child is done; stopping the conversation meanwhile sends none. The owner also asked for the project or conversation name in phone pushes. The published privacy policy says pushes carry no conversation content, so names stay out until the policy changes in every copy.

The Host's session list decides whether children still run (`useAttentionNotifications.ts`): a computer that only follows the conversation does not hold its children, and held copies go stale while the parent is off screen. The list never contains the children; the idle parent's row says it with `waiting`. A transcript that ends before its row does is therefore not announced until the row is idle too.

## No phone push while the owner is at a computer

Owner decision, 2026-12-29: "bir pc de macte vs aktifsem telefona gelmemeli ... uygulama arka planda olabilir" ("if I am active on a PC, Mac etc. it must not come to the phone ... the app may be in the background") (translated).

Keyboard, mouse or voice input in any app within two minutes, on an unlocked computer whose desktop app is open, keeps finished, input, failure, approval and reminder events off the phone (`host/desktop/owner-at-computer.ts`). The app tells every other connected Host (`assistant.ownerActive`), never passing on another computer's report. The account copy follows the same rule. With the app closed the phone still gets the event. Approvals and questions followed by the Assistant are sent once the owner leaves, if they still wait. Other Assistant reports keep their own phone settings, and external MCP consent and sign-in requests, which expire in minutes, always reach the phone.

## One failure is announced once, across restarts

Owner report, 2026-12-28: "sürekli notifikasyon sesi geliyor ama neden anlamıyorum" ("notification sounds keep coming and I do not understand why") (translated).

A failed conversation stays failed, so announced issues are kept on disk (`model/announcedIssues.ts`), not only in memory. A failure that happened while the app was closed is still announced at the next start.

## Every running conversation counts, and each event is announced once

Owner request, 2026-12-28: "aynı çalışanları filan görmüyorum" ("I do not see the same running ones") (translated), about conversations started from another computer.

Working, waiting and finished come from the Host's session list, not from open tabs, so a conversation started on any computer shows and announces the same way everywhere. Several windows can see one event: the first to claim it in the shared record (`model/announcedRecord.ts`, under a Web Lock; its header holds the steps and what counts as evidence) announces it. A result is identified by the Host session id with the run or the turn's end, an issue by its turn and error, a question or approval by its run, text and request id. A missing row is never an answer. Activity from before this start, by the clock of the conversation's Host, is history and is never announced as new.

## Project and conversation names in phone pushes

Owner decision, 2026-12-25: "mobil bildirimlerde de sadece bitti diyor ... en azından oturum bilgisi verebilirdik yada proje" ("phone notifications only say finished ... we could at least give the session or the project") (translated), confirmed the same day together with the privacy policy change.

Finished, input and failure pushes carry the project name and the conversation title. A project in a locked group, or one whose lock state cannot be read because no desktop app is connected, keeps the phone's own text. The privacy policy, the phone's legal text and the website state this; change all of them together.
