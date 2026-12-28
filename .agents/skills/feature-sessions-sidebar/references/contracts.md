# Sessions sidebar contracts

Read only the section needed for the change. Source owners remain in [the surface map](surfaces.md).

## Identity and lifecycle

- Project identity, selected session and execution workspace are distinct. Use the existing remote navigation routing for remote records; never fabricate IDs.
- A session link (Started by, message author, copied reference) to a paired computer opens a tab bound to that Host session under its `remote://` project (`useLocalSessionReferences.ts`). A bare Host path makes a second, unreachable row.

- Archive, delete, stop, close and dismiss recovery are different operations. Recheck locks/permissions and use existing confirmation and recovery owners.

- Keep pin/order/filter/search/paging persistence and sibling update behavior. A filtered subset is not the entire collection for bulk operations or counts.

- Activity lists working, waiting, retrying, input, failed and unseen completed sessions across projects in turn-start order, with a badge per row and counts in the header. Last Sessions retains the complete list. Route rows by session and project identity, including the remote machine.

- Preserve title drafts, focus, drag targets and native tree/menu semantics.

- Pending/error row actions retain their initiating control and recovery path. Reading the list does not transfer execution or operation authority.

- Confirmed conversation deletion clears progress on clean success without a separate success banner. Preserve failures, skipped records and cleanup warnings.

## Row presentation

- Compact uses one line, Standard adds branch and computer context, and Detailed adds working time and right-aligned provider marks on a third line even for local projects. Keep project identity in the scoped list's header. Keep status at the upper right and actions in shared ActionHost slots beside the title. Resting rows show status labels; hover and focus keep the symbols and Working timer. Keep pin actions outside the selection button and route them through existing local and remote pin owners.
- Last Sessions combines seven days across allowed projects and uses project colors with ActionHost interaction states. Global New first requires an explicit visible project choice; cancellation creates nothing. Recheck the project's visibility, lock, defaults and checkout. Global selection keeps the list open and routes by exact project/session identity. Explorer and Git follow its execution checkout.

- Provider history comes from submitted turn provenance. Host list summaries preserve ordered stages, including returns, and completed working time. Stack provider avatars as passive marks and put the last provider in color at the front. One tooltip starts with the full title and shows provider names. Mobile uses the existing long-press options and Details sheet.

- Inline rename occupies the existing card title slot, retaining project/status and footer context. Regenerate title follows Rename in the single-row menu; keep pending/error/retry on that row and prevent duplicate generation.

- Keep Draft presentation on shared warning roles, and running/Working presentation on existing shared status controls. Narrow rows may hide text without hiding accessible state, elapsed time or its activity mark.

- Session detail hints cancel both pending and open previews when an ancestor scrolls, the window resizes or loses focus; unrelated pane scrolling does not dismiss them. Show the full locale-formatted activity date/time using `lastActivityAt`, with `updatedAt` as the legacy fallback. Dismissal must not restore focus to a row that moved out of view.

## Titles and drafts

- Title regeneration uses `src/features/sessions/model/regenerateSessionTitle.ts` and Chat's `titlePreferences.ts`; preserve original owner, command receipt, concurrent title checks and existing locks. It never submits a conversation turn.

- Unsent text or attachments use the existing composer-draft subscription, including disk-restored drafts. Do not mark the session currently being typed in as an inactive draft; retain existing saved-draft/status precedence.

- Another machine's rows (remote lists and linked-copy rows) mark Draft from the Host summary's `unsentDraft`. The Host sets it from its own `composer_drafts` rows (`host/drafts/composer-drafts.ts`) and from `drafts.presence.report` snapshots of any paired device; each desktop also reports the Host session ids behind its tabs of other machines' conversations to those Hosts (`drafts.presence.list.v1`). Only ids travel; the text never leaves its machine. `unsentDraft` is separate from `draft` (a saved draft turn), which still hides rows and blocks settling.

- Host-run session summaries carry `lastActivityAt` from the end of the last sent turn (its user block's start plus duration) or run activity, capped at `updatedAt`; metadata saves never advance it. It is excluded from the list-visible change key, so streaming saves do not rebuild project lists. Stored summaries gain it when next saved.

- Linked-copy rows take Working and input state from their machine's fresh list (`copySessions` busy/needsInput), never from this computer's busy set alone, and the header working count includes them.
- A remote shell without a tab or other owning surface is dropped once it loses its Host session binding, even while marked busy (`useIdleSessionDetach.ts`): nothing updates it, and its stale row would repeat the conversation in Activity.

- A project on several computers has one list that depends only on the set of unlocked copies, never on the selected row. Rows are keyed by owner and id (`sessionOwnerKey`; the same id on two computers is two rows). A locked copy (password or group lock, one `isCopyLocked` check whose lock snapshot is an input of the memo) adds no rows, counts, search hits, keyboard ids, bulk targets or lifecycle reads. The Settled shelf follows the owner Host's marks (`settledStateOf`): a Host not read yet is "unknown" and holds back only its idle rows, never running, input, unread, pinned or draft ones.
- The other copies' rows use the global row menu and act on their owner Host; only the open copy's rows are selectable and bulk-deletable. The shelf's Archive all and Delete all plan one batch per owner (`settledShelfActions.ts`), skip running and unreachable rows without counting them, and report one owner's failure without undoing another's. Remembered marks may draw the shelf but never reach a bulk action: its owner must have answered in this run (`lifecycleReported`).
- The rail snapshot starts from each project's cached list (`useRemoteRailSessions`) and each Host's last settled marks are kept on this desktop (`lifecycleMarksCache.ts`). An open copy that is loading, failing or offline shows a notice row above the other copies' rows instead of replacing the list.
- `projects.sessionLayout.v1` gates `projects.sessionLayout.read` and `projects.sessionLayout.apply`. Each canonical project has a revision, ordered folders with display fields and member ids, and loose and pinned order. The Host applies field edits, assignments and relative moves in one transaction with the operation receipt. Reads can check that receipt. Collapsed flags stay on each device.
- The first desktop on the Host supplies the base even if a remote desktop connected first. Each desktop keeps its legacy row until confirmed and imports each source once per target. Merge by id, then by trimmed case-insensitive name. Base placement and presentation win, additional members and order append. An unmatched folder survives even if its sessions moved. Linked sources send each Host its own members and their ancestors.
- Linked unlocked copies form one display list in stable Host identity order. Exact folder ids match first. Equal names match once per sibling under the same resolved parent across copies. Each matched pair shares the first folder's appearance and position. Additional members append and nested parent ids follow the merged header. Edits translate the displayed id back to each owning Host.
- Each device remembers how folders and pinned sessions from different Hosts interleave. After merging, each Host's current order fills its own slots, so a remote reorder remains visible. There is no cross-machine transaction. Offline reads retain confirmed data, failed edits restore that data and report the failure. A Host without layout support keeps its previous desktop-local arrangement. The released directory still carries the legacy `sessionLayout` shape.

## Activity and snapshots

- A waiting question or approval reaches Activity from the Host's session list, never only from a transcript. Host summaries carry `inputKind` while `needsInput` is true, and both follow `sessionNeedsInput`: an answer on its way clears them on every device. For an open tab, a list newer than its transcript decides what the row shows (`withListedInput`, display only). Chats without a project and this computer's own Host are always listed.
- Keep interrupted warnings in local/global/recent lists through partial history loading until continuation. Order/time filters use `lastActivityAt`, falling back to `updatedAt` for old summaries. Quit/recovery preserves activity while `updatedAt` still advances for Host synchronization and conflict checks.

- Last Sessions reads seven-day history from the Host session index in bounded revision-fenced pages. Keep the previous complete result during refresh, retry a changed snapshot, and recheck Host ownership before publishing the assembled list. Metadata-only updates keep the active history stream.

- Owner Stop is not interruption: `Stopped by you.` notices retain their transcript bytes but do not set the list interruption flag. Keep the TypeScript classifier and the Host summary projection consistent.

## Footer state

- Keep update/footer state tied to the displayed version and confirmed package status. Dismissing an old notice must not clear a newer marker.

- Repository and update notices may coexist. Repository dismissal is app-version scoped; the next version reveals it again and an available-update action remains usable. Reading release notes does not dismiss the installed-update notice; only explicit dismissal removes the displayed version's marker.
