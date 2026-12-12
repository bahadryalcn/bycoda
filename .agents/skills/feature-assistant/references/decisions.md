# Assistant decision provenance

Historical owner statements explain design intent; they do not authorize operations or override current owner instructions. Revalidate implementation before using a statement as a current-state claim.

## Voice-first Room and consolidated access

Owner decision, 2026-11-13: "sohbet ekranları çok kıymetli değil bu zaten sesli asistan" and "Ayarlarda filan gereksiz tekrar lı izinler var bunlarıda tek yerde toplayalım herşeye izin verdiyse herşeydir". The Room prioritizes current work and owner decisions; typed conversation remains available. Access settings consolidate supported grants under one explicit choice, with individual controls disclosed for custom configurations. Existing grants are not silently upgraded; Full access must reflect all participating grants rather than only job execution.

## One full access choice

Owner decision, 2026-12-12. "tek yetki olur full otonom full access birşey olur. isterse aralarından kaldırabilsin. Tek yerden yöbetebilelim." Desktop Room settings own the explicit Full access choice and individual exceptions. Setup, AI profile suggestions and the phone must preserve that choice. This supersedes the separate Full autonomy preset.

## Messaging conversation layout

Owner decision, 2026-11-05, confirming the 2026-11-04 Emir chat direction. Recorded decision: the personal assistant chat, social direct messages and any person-to-person or person-to-assistant thread use the messaging layout. The owner's messages sit on the right and the other party on the left, in bounded-width bubbles one quiet step above the canvas. Day separators, a small time under each bubble and a compact composer at the bottom are used. Enter sends and Shift+Enter breaks a line. Voice and send are separate controls that never overlap.

## Model pool

Owner decision, 2026-11-10 (translated): workers must use only the selected models, in priority order, with editable order, effort and account, and priorities may follow remaining limits, so subscriptions are managed safely. When a model hits its limit, new tasks move to the next model; a running session never switches model and resumes after the reset; if the whole pool is limited, work waits and the owner is notified.

## Application operation approval

Owner decision, 2026-11-23 (translated): "Those 54 operations should also run without approval when Full Access is selected." Saving Full access in Assistant settings grants the registered management operations to the selected Host and native principal. Work and ask restores per-operation review. Computer Use alone cannot grant application authority.

## Assistant folders

Owner decision, 2026-11-11 (translated): "This setting should not even be needed; I already gave every permission." A whole drive and the home folder may be Assistant folders. System folders and credential folders stay refused, both as a chosen folder and for every path the folder tools touch inside one.

## Availability states

Owner decision, 2026-11-11 (translated): "Availability somehow becomes unknown, but that cannot happen: I am either at the PC, busy, away or offline. There is no other possibility." Availability has no unknown state. A computer that cannot be read counts as away, a failed read keeps the last good reading for five minutes, and the desktop shows offline only when it has no status from the Host.

Owner decision, 2026-11-13 (translated): "I am at the computer actively using bycoda but it shows Away; let's fix these and make it better." The availability menu checks the owner's own choice, not the automatic reading; activity in a focused bycoda window or choosing Here rereads an idle or away computer within seconds; a failed desktop read is logged.

## Host-wide model routing

Owner decision, 2026-11-12: "The assistant's models come from routing roles assistant.worker|planning|chief|reply." Model order, limits and accounts live in Settings > Models. Read-only pool operations expose the main order. Execution permissions and run deadlines remain on the profile. The 2026-11-10 priority, frozen running-session identity and wait-with-one-notice decisions still apply. Local voice replies follow voice.reply; cloud realtime models remain fixed.

## Work the assistant starts is followed

Owner decisions D1–D3, 2026-11-28 (translated from "hepsini düzeltmeye başla", approving the recommended options; the owner had asked "sessionların bitme durumlarını haber alamıyor mu bu sesli asistan? Gerçek bir insan gibi 7/24 çalışacak takip edecek demiştik"):

- D1: a session, job or project the assistant starts is tracked automatically (`requestedBy: "assistant"`, `notify: "done-and-attention"`); the owner can stop following with `sessions.unfollow`.
- D2: a followed item that waits on the owner pushes even when the owner is away and during quiet hours; a finished item respects quiet hours.
- D3: followed work is narrated in a live call even when `voiceNarration` is off; other narration keeps that switch.

## Full autonomy work preset

Owner decision D6, 2026-11-28 (translated from "hepsini düzeltmeye başla", approving the recommended option): add a "Full autonomy" work preset the owner can pick. It is never the code default. It sets confirmJobs off, planApproval "never" and removes the default spend exclusion; deleting, pushing, publishing, merging, credential changes, installs and sending keep their approvals. Picking it in settings grants "everything" with the remaining exclusions through the normal consent Save; leaving it restores the default exclusions. At permission level "projects" only `notebook.create` is allowed (the notebook is Host-global, so update and delete stay owner decisions).

## Room messages to Host chats

Owner decision, 2026-12-01: "Host'ta başlamış sohbetlere Room üzerinden mesaj gönderilebilmeli." Room and agent requests share `app/workspace/control/appRequest.ts`. The Host command id comes from the chat and request ids. The Host record is the result; unknown stays unknown. Room authority covers only this computer. `appRequest` marks requests: the Host refuses new ones in a chat that other work owns. Locks are checked before each effect. Text Room only puts into the composer is the owner's once sent. Known limit: `sessions.message` keeps its own owner check.
