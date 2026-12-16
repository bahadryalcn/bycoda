# Search and recovered sessions

Search opens in its existing dialog and can be expanded explicitly into the
workspace. Query, result type and conversation filters retain their existing
workspace context. All combines different scopes: files/content use the current
execution directory, conversations use their existing search scope, and projects
come from the supplied recent-project list. Read the scope description before
opening a result. The compact dialog grows below the search field as results
arrive. In All, exact names, prefixes and literal name matches lead, followed
by message and file content matches, then approximate names. Each section
stays together. Session titles and project names match `BEKİR` with `bekir`.

Find in conversation reads earlier saved pages when you enter a search term.
A `+` after the count means history is still incomplete. Use Enter or F3 for the
next occurrence and Shift+Enter or Shift+F3 for the previous one. The arrows wrap
once the search covers the conversation. Closing Find stops further page requests.

All excludes archived conversations from both title and message results. Use the
archive filter in Conversations to include them.

Ctrl+P opens Go to File with the current project name above the search field and
one close button. If you press Enter while Go to File is still searching, it opens
the first match for that query when ready. Typing again cancels the pending selection.
Its file index includes workspace packages, nested Git repositories
and initialized submodules inside the current directory. Each repository keeps its
own ignore rules; ignored dependencies and files outside that directory are excluded.
Results keep their paths relative to the current directory, so equal filenames in
different packages remain distinct. Local and connected-machine projects use this scope.

Result groups retain their category order. Shown counts describe loaded results;
display limits and native search limits are separate. Application-wide indexing
may still be in progress when a query has no indexed match yet. Narrow the result
type or retry a failed source without treating the list as a complete inventory.

Keep typing in the search field and use arrows to move between results; Enter
opens the active destination. As asynchronous sources arrive, selection follows
the result identity rather than its old position. Query/scope changes choose a
new starting result deliberately. Selected rows expose their full identity so
long names and paths can be checked before opening.

If the app's interface process crashes on Windows, bycoda restarts by itself. When
a restart would stop terminals, desktop agents or a Host owned by the app, it asks
first and offers again later if you decline. Repeated crashes stop the automatic
restart and offer to quit instead of looping.

Only work that was interrupted enters recovery: a chat that was running when the
app closed or crashed. Open chats that were idle or finished are not recovered
work, and neither are remote chats, which keep running on their Host. Entries
whose conversation is confirmed Done or Idle are resolved automatically (the
list reference only; history is never touched), so the Recovered work count is
the interrupted work that still needs a look. Unknown, unavailable and unverified
entries stay listed. After launch the dialog opens by itself only when such work
remains.

At launch a saved remote tab opens with its own Host's connection state and
loads its conversation there. The local session list is independent of this
restore.

Stopping a turn yourself is not an interruption. Older conversations may store
"Stopped by you." with the same internal notice kind as a crash; those notices
do not produce an Interrupted badge or qualify for automatic continuation.
The stop stays in conversation history. App/Host interruption notices still
show Interrupted until the conversation continues.

Continuing an interrupted turn, automatically or with **Continue**, sends a
prompt that asks the agent to check whether a cut-off command already took
effect or is still running before repeating anything that changes state. The
conversation shows it as one compact "restarted and resumed this turn" row
instead of a chat message; select the row to read the prompt that was sent.
Resuming after a usage limit shows as "Resumed this turn".

With **Automatically continue interrupted turns** on, the next launch continues
each turn that the transcript shows was cut off, once. A chat you leave
interrupted after that launch keeps its **Continue** button and is not sent on a
later launch.

While the chat history loads or an interruption still needs a decision, queued
messages stay in place. Use **Continue** to resume the interrupted turn or
the queue's **Send next** action to choose the queued message yourself.

Deleting a conversation also prevents delayed saves and old startup layouts from
bringing that conversation back. Confirmed deleted conversations are excluded from
startup recovery. If deletion status cannot be read, restore offers a retry rather
than recreating a conversation from an old layout. A stale running reference does
not change a turn you explicitly stopped into Interrupted.
Older histories containing an owner Stop immediately followed by the app's quit
warning are also treated as stopped. Both history notes remain readable; real Host
interruptions and interruptions after newer work retain their warning.

The dialog is one compact list. A File drafts tab appears only when there are
file copies to show; with conversations alone there is no tab strip. The Needs attention / All filter appears only while it separates
something, the search field only for a longer list, and the list menu only for
more than one entry.

Opening a recovered entry adds or focuses a conversation tab; it does not restart
agent work. Removal clears recovery references while preserving history and
running work. Restore concerns eligible chat panes and retains unrelated new
work; saved editor and terminal panes are not recreated.

Closing a new local chat that still holds unsent text or attachments keeps it in
the project's conversation list. The unsent input becomes the chat's saved draft;
open the chat to send it, **Edit** it to return its text and files to the composer,
or remove the draft to discard the chat. A new chat
closed without any input is still discarded.

Open all and restore target the eligible population, including records hidden by
search/status filters. Selected actions target selected entries currently shown;
hidden selections remain stored and are counted separately. Project aliases can
be used to find entries.

Checking status, a failed verification read and a confirmed unavailable record
are separate states. Retry failed reads deliberately. Partial opens keep
successful tabs open and remaining failures actionable. If tabs open but saving
the recovery update fails, the save failure is reported separately; retry must
not blindly open another copy. Failed saves when closing the panel also remain
visible at the recovery entry point.

Startup status checks also apply when saved sessions finish loading after
the workspace appears. Recovery removals recheck project locks when the queued
action runs. Recovery updates save in order; if a removal cannot be saved, its
entries return without replacing newer recovered work or undoing later choices.
Retry preserves each failed journal acknowledgment until its own save succeeds.
