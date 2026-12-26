# Conversation tools decision provenance

Historical owner statements explain design intent; they do not authorize operations or override current owner instructions. Revalidate implementation before using a statement as a current-state claim.

## Browser profile access

Owner request, 2026-11-25:

> profil import filanda ekliyelim hangi profili kullanabileceklerini seçsin kullanıcılar. hatta şunu kullan diye söylersede onu kullansın.

Imported browser state belongs to the local Host and seeds separate browser
contexts. Agent use requires an explicit per-profile grant and may select the
profile by name or ID.

Owner request, 2026-11-25:

> varsayılan profil yapalım birde geliştirme profili olsun geliştirme profilide izole de olabilsin var olan profilde olabilsin.

Regular URLs use the default selection. Loopback URLs use the development
selection. Both are independent of agent grants and may use a clean context.
Claude in Chrome uses the provider's own connection and site approvals.

## Browser observation and control

Owner request, 2026-11-24:

> aynı pc deyse yerel önizleme yapalım bizde?

Implementation decision: manual loopback previews on the desktop's own
computer open directly in a separate native view. Remote URLs retain their
selected Host, and explicitly shared browsing retains the existing browser
scope and control.

Owner defect report, 2026-11-06, showing `Claim browser control before using it.` on `browser.frame`:

> while using the bycoda integrated browser it keeps getting this error [image1]; let's improve it properly so it stops (translated)

Implementation decision: authenticated conversation-scoped frame capture is observation,
independent of the short control lease. It never claims, renews or takes over control.
Project/conversation matching remains required; browser mutations and annotations retain
active lease checks. Optional `leaseId` accepts existing capture clients without granting control.

Owner request, 2026-11-10, original Turkish:

> I can't manage the Host browser comfortably, I should be able to use it like a browser but it isn't so. (translated; comparison omitted)

Implementation decision: live viewing long-polls `browser.frame` with the last frame
sequence and is served from Chromium's screencast outside the one-operation gate; it
remains observation and never claims or renews control. The visible controlling panel
renews its own lease before expiry; hidden or closed panels do not, so control still
expires. Key input is a validated allow-list of named keys and single letter/digit
shortcuts. No new RPC method or transport was added, so older Hosts keep working.

Owner request, 2026-11-23:

> control alma kapatma var ya bunuda kaldıralım kontrol hep olsun.

Implementation decision: the visible desktop Browser panel acquires and renews
available control automatically. It retains the Host lease and waits when
another controller owns the page. The preview handles keyboard and pointer
input directly. Setup appears when the Host reports it is needed.

## Device live view and panel header

Owner request, 2026-11-10, original Turkish:

> In device use the screens arrive piece by piece, it has to be fluid like using a real phone, it literally comes image by image, let's fix these. [...] No need to say Running Android Emulator. [...] put an Android icon at the start, green if active, the other icon if iOS, and remove the texts below. (translated)

Implementation decision: live view of an Android device on a Windows or macOS Host is
H.264 video from the new long-poll `devices.stream` read, decoded in the panel with
WebCodecs; it is viewing only and uses the same authority as `devices.capture`. Still
captures remain the fallback (iOS simulators, older Hosts, no WebCodecs, any stream
failure). The Devices header shows only the picker and refresh: the platform icon is
green while the device runs, and the permission, readiness and activity badges are not
shown in this panel; Setup and access reports the device host state instead.

## Automatic desktop device control

Owner request, 2026-11-23.

> control alma kapatma var ya bunuda kaldıralım kontrol hep olsun. gereksiz bir buton ve akış bu.

The visible desktop Devices panel acquires control of the selected running device through
the existing Host lease. It releases control on hide or target change and waits if another
controller holds the device.

## Android video subscription and live touch

Owner request, 2026-11-23. Add live Android video and touch.

Android video uses a bounded subscription on the authenticated Host connection. Drag sends
live touch through the same lease as other device actions. A gesture can be cancelled without
turning it into a tap. Older Hosts retain cursor reads and release-time gestures. See
[`docs/integrations/devices.md`](../../../../docs/integrations/devices.md) for the transport.

## Cross-provider subagents and advisor

Owner decision, 2026-11-06. Owner message, original Turkish:

> what if, for subagents, it could select the enabled models of connected providers? It could select several, and the main model decides which one to call (translated)

Recorded decision: cross-provider delegation runs through Host `agents.*` tools as child sessions. The owner selects enabled models from any connected provider for subagents, several allowed, and the main model chooses which one to call. The parent link is kept in `modelSettings` until the native session schema gains a column.

## Detached tool views

Owner decision, 2026-11-24 (translated):

> If it already follows, remove this button.

The detached window follows conversation focus automatically. Its selector switches between open tool views until the next focus change.

## Device settings

Owner decision, 2026-11-25. Device settings should be editable in bycoda.

Recorded decision: Settings > Tools > Devices adds **Use devices** (desktop preference
that hides the Devices tool), **Agents can use devices** (the local Host's `agentDevices`
setting; the Host refuses agent and assistant `devices.*` calls while it is off) and
**Device sources** built on saved bycoda machines. Sources need bycoda Host on the
other computer; direct SSH device hosts without a Host were left out of scope
(reversed 2026-12-09, see "SSH device sources without a Host").

## Headless page checks

Owner request, 2026-11-28, original Turkish:

> bunuda ayrı tool olarak eklesek duruma göre kullansa akıllı bir şekilde

(Add bykit's `page --session` as a separate tool so agents choose it or the shared
browser depending on the situation.)

Recorded decision: `headless.page` and `headless.close` are their own `headless` domain,
outside `browser.*` leases and routing. The choice between them and the shared browser
lives in the tool descriptions, not in the bykit runtime hint. The shared browser's
annotation tools still state that arbitrary scripts and selectors cannot be executed;
that remains true for the annotation tools, but the shared browser itself can run page
scripts since 2026-12-09 (see "Agent page scripts"). `headless.page` does run caller scripts and
selectors, but only in bykit's own isolated headless profile, which holds none of the
owner's cookies or logins.

## Operator approves a closed list for one run

Owner request, 2026-12-01:

> "C. Kapalı görünen özellikler: Bunları yeniden çalışır hale getir, gerekiyorsa Host tarafını da yaz."
> "26. Operator ve Orchestrator seçenekleri."

(Make the features that look turned off work again, and write the Host part if needed. Operator
and Orchestrator options.)

Recorded decision: Operator adds no tools and no access mode, and never gives more than the owner
gave for that run. The Host keeps the approval in memory for one run, never in a message. It
covers only the actions in `host/operator/operator-approval.ts`, and a new action keeps its
approval. Drafts and `workspaces.prepare` are not covered: a draft has no certain origin, and
preparing a workspace may run setup commands. When in doubt, the owner is asked.

- **Caller:** only a request from the process that this run started is covered, so each Operator
  run starts a new one. If the old one cannot be stopped, nothing is sent. Operator is refused
  while background work runs, because the new process would end it. Agents inside the process
  cannot be told apart from the run.
- **End:** Stop, the end of the run, the owner's Turn off and text the owner did not write all end
  it before anything else. Each approved action is checked again when it is carried out.
- **Limit:** an approved message keeps the target's access and folders as its limit, also when its
  work is continued automatically. Text that looks like a command asks.
- **Visible:** the Host refuses Operator from a client that did not register the exact message.
  Registering gives no approval. It is not a field of the message, because older clients refuse
  queue rows with unknown fields.
- **Agent text:** it never compacts or clears a conversation, with or without Operator.

Operator and Orchestrator have separate switches in `host/engine.ts` (`operatorOn`,
`orchestratorOn`). The Host announces each capability only while its switch is on. Both are off,
and each needs its own review.

## Startup guidance (2026-12-02)

Owner request (translated) “Set up everything needed for the most suitable,
lowest-token start so that models solve work the most effective, optimal way.
Look at how the best orchestration tools do it, work out how we can do it better,
and do it.”

Implementation interpretation. Start with ordinary coding tools. Give each
available capability a task trigger, keep action-specific instructions beside
the action, and deliver shared guidance once per session. Use only bounded
examples in the startup payload and discover the current inventory as needed.

## Shared Hub core (2026-12-02)

> heryerde küçük çekirdek en z token ve aynı olsun. araçları da listeleyip arayıp kullanması için bycoda hub tooları verelim. akıllı arama yaptırabilelim yani

> başlangıç token ı önemli çünkü

Implementation interpretation. Publish one search, describe and call contract
across providers. Rank matches in the authenticated catalog, include usable
schemas when they fit, and keep startup text to decisions that precede discovery.

## Live tool output (2026-12-03)

> Live tool output is not persisted; the final output is written once.

Implementation interpretation. An output-only update of a running tool call
(`isToolOutputOnlyUpdate`: new output in `detail` or in the preview's `output`, every
other field, preview fields included, equal by value to the call's state)
updates the Host's in-memory session and its readers and
wakes session streams once per flush window, but writes no event row, no block and
no checkpoint. The next persisted event of the session, the tool's final update or
shutdown carries the latest output. The store never lets a session's memory run
more than `UNWRITTEN_REVISION_LIMIT` revisions ahead of SQLite: the save past it
writes first and is refused when that write fails. Crash recovery skips
`RECOVERY_REVISION_GAP` revisions and restamps every block, so a reader that saw
lost revisions reloads. A crash mid-command may lose unwritten live output.

## Conversations message and start each other (2026-12-03)

> tamam işte genelde model farkediyor. geri dönmesine gerek yok. Döngü sınırınada gerek kalmz böylece. chatte AI tarafından yazılan mesajlar ayrıca belli olması gerekiyor. Transacriptte anlayabilmemiz lazım yani.

> tıklayınca yazan session a gidebilmemiz gerekiyor. bence onaya gerek yok. [...] benim istememe gerekte yok yeni bir sohbetde uygun görüyorsa açabilir bence sıfır bir session. işi dağıtabilmesi de gerekiyor çünkü.

Implementation interpretation. A coding session sends `sessions.message` and starts a
conversation with `sessions.start` without the owner's approval. The one authority
rule is that the other conversation never runs with more access or folders than the
sender; the Host saves that as the message's limit and checks it again wherever the
message reaches a provider. No result returns to the sender and no loop or rate limit
exists. The transcript names the writing conversation and opens it; the provider is
told in one line that the owner did not write the text. The Assistant Room keeps its
own approval for `sessions.message`, and Operator now covers session folder changes
only.

## Coding sessions reach other projects (2026-12-03)

The owner extended the conversation tools to other visible projects on the same
Host and kept the rule that “the other conversation never runs with more access
or folders than the sender.”
Coding sessions discover projects through the desktop's current privacy-filtered
directory. The destination's project folder comes from that directory and the
sender's limit still applies to runtime mode and extra folders. The Host checks
desktop visibility again before queueing, steering or creating a conversation.
An unavailable directory closes cross-project access. Existing owner review for
messages above the sender's authority identifies the destination project.

## Agent page scripts (2026-12-09)

Owner request, 2026-12-09, original Turkish:

> tamam bunları subagentlar ile yapmaya başla ayrı bir worktree de fable danışmanın olsun. hepsini aynı anda bile yapabilirsin subagentlar ile.

Owner scope answer, 2026-12-09 (translated): both items are included ("İkisi de dahil").

Recorded decision: this changes the 2026-11-28 "Headless page checks" statement that
arbitrary scripts cannot run on the shared browser. `browser.evaluate` runs one
expression in the shared browser's page, but only for an agent conversation (never the
owner RPC, a Room or voice), only while the owner switch **Agents can run page
scripts** is on, and only on a page opened with the isolated profile, whatever its
address, so a script never sees imported cookies or sign-ins. The switch is off by
default and is stored with the browser profile settings; only the owner writes it.
Results are capped at 64 KiB and a script past 15 s disposes the page. Annotation tools
still cannot run scripts or selectors.

## SSH device sources without a Host (2026-12-09)

Same owner request and scope answer as "Agent page scripts" above.

Recorded decision: this reverses the 2026-11-25 "Device settings" note that left direct
SSH device hosts out of scope. A saved SSH server without bycoda Host becomes a device
source: this computer's Host runs the same `DeviceHost` code in a runner on the server
over one ssh session, with strict host-key checking, no prompt and no port forward.
Endpoints come from the desktop and live in the Host's memory only, and only this
computer's desktop manages sources. `machines.list` now serves these machines from the
Host as `sshDevices`, and `devices.*` calls naming one are handled by this Host instead
of being relayed to the desktop. Rooms, voice and device recording stay local.

## Started conversations report once and join a folder (2026-12-24)

Owner request, 2026-12-24, original Turkish:

> claude a sesssionlar açarak taskları yönet bunları oturum listesinde tek bir klasör altında yap diyebilirmiyim mesela

> biz neleri nasıl geliştirip nasıl daha iyi yönetebiliriz güzel bir planlama yap todo list oluştur ve [...] subagentlar ile bu işleri bitirt

Recorded decision: this narrows the 2026-12-03 "Conversations message and start each
other" decision that no result returns to the sender. `sessions.start` may opt in with
`notifyOnCompletion: true` so the Host queues one completion notice to the starter when
the new conversation's first turn ends (finished, failed or stopped). Later turns send
nothing and `sessions.message` still returns no result, so there is still no loop.
`sessions.start` also accepts `title`, `effort` and `folder`. Placing a just-created
conversation in its requested sidebar folder through the desktop relay needs no owner
approval, and placement failure never fails the start. `sessions.wait` adds an
approval-free read for waiting on 1 to 16 sessions under the same visibility rules as
`sessions.read`.

## A started session's result is a system notice (2026-12-26)

Owner request, 2026-12-26, original Turkish:

> benim mesajım gibi queue da gözükmesi filanda can sıkıcı

Recorded decision: this changes how the notice above is delivered, not when it exists. It
uses the subagent notice path (`delegation` author), so the owner's queue hides it and the
transcript shows a compact row that opens the session. It joins the starter's running turn
when it can; notices left waiting share one row, so several results never open a turn each.
A result the starter read through `sessions.wait` or `sessions.read` is not reported again.
Unlike a subagent's result, it survives a Stop of the starter.

## Device and browser screens own the panel (2026-12-25)

Owner request, 2026-12-25, original Turkish:

> gereksiz yazı içerik birşey görmek istemiyorum ekranı ne kadar rahat geniş görebiliyorsak o kadar iyi yazılarla filan yerini daraltmayalım

Recorded decision: no text or row may shrink a device screen or browser page. A shown
device has no header; its picker and refresh live on the rail, which replaces the header
described in "Device live view and panel header" above. Errors and notices float over the
screen, confirmations leave on their own, and a stale picture or lost control is a corner
mark whose words are in its tooltip. A paused or marked picture shows nothing. Browser
pages default to the panel's size and follow it only from the Host's starting size or a
size the panel set itself, so a layout an agent chose is never overwritten. A native local
preview covers this document, so only there messages keep their own row.
