# Integrations and messages

Inbox keeps the issue list steady while read/unread history is checked in the
background or synchronized from another window. The initial history load uses a
delayed, quiet loading indicator; storage failures remain visible with **Retry**.

## Connection setup

In **Settings > Devices & sharing > Access**, use **Allow my phones to connect**, **Share a link** or **Reconnect automatically**. Settings search opens this tab for all three controls. Renaming a machine saves its name without reconnecting; changing its address saves and reconnects. Address read or check failures offer **Retry**, keeping the last loaded addresses visible. Unsupported older desktops retain their saved alternate address.

Sharing keeps a separate in-memory draft for each computer. A failed ngrok token save keeps the typed token for retry; an acknowledged save clears only that submitted token. Switching computers closes an open pairing view. Tokens are never saved in browser storage.

## Services

**Settings > Services** has one tab per enabled service. Hover over a tab or focus it to check the connection and account. Select it to connect, edit or retry. Switching tabs keeps your drafts. Settings search opens the matching tab.

## Integration setup

Email and Slack accounts marked **Configured** have stored credentials. This label does not verify current provider access. **Save and test connection** reports its own successful connection result. Account drafts survive switching between Edit and Add within the open Settings page; Cancel discards that form. Account actions lock while a save is pending. Drafts and secrets remain in memory only.

Jira token entry offers the shared show/hide control. When searching Jira projects, boards or Linear teams, **Select all shown** and **Clear shown selection** affect only matching rows; hidden selections stay selected.

## GitHub issues and pull requests

Open **Inbox**, select **GitHub**, then choose **Issues** or **Pull requests** above
the search field. Each list keeps its own selected item and scroll position while
the window stays open. Use **List view** to choose **Compact** for single-line
titles or **Comfortable** for longer titles and visible labels. Turn off
**Side by side** in the same menu to use the full width for the list. Select a
row to open its details and use **Back** to return.

## Reopening work-item lists

GitHub, Jira, Linear, GitLab and Azure DevOps can reopen the last successful
list for the selected projects and filters while checking for changes. Desktop
stores encrypted summaries for up to seven days (24 lists, 12 MiB total).
The system credential store protects the key. Set `BYCODA_INBOX_CACHE=off`
before starting bycoda to disable this disk cache. Details and discussions
reuse recent reads in memory. On a phone, recent results stay in memory and
are scoped to the paired computer.

## Inbox attachments

GitHub issue and pull request comments show formatting as you edit. Select
**Markdown** to edit the source, then select it again to return to formatted text.
Jira, GitLab, Azure DevOps and Linear offer a separate **Preview**. Switching views
keeps the draft, editor history and attached images. Only
**Comment** or Ctrl/Cmd+Enter publishes the comment.
Jira keeps its image attachment controls. The other providers keep their existing
text and reply formats; the local preview does not upload attachments.
Azure DevOps work item comments publish as Markdown to match the local preview.

Jira, GitHub, GitLab, Azure DevOps and Linear descriptions and comments use the same
attachment preview. Images appear inline and open in the zoomable image viewer;
videos play inline. PDFs open in a dialog. Other files and failed previews open a
dialog with an explicit **Open in browser** action; failed downloads also offer
**Retry**. Provider permissions and the existing preview size limit still apply.
Retry discards only the failed attachment's cached bytes and requests a fresh copy.
PDF and unsupported-file dialogs also provide Retry beside Open in browser.

Jira issue details include the issue's full attachment collection, including files
mentioned only by filename in the description. Azure DevOps work item details include
attached-file relations. GitLab upload links resolve against the current project.

An Inbox row preview opens after the pointer stays on the row for 450 ms. Keyboard
focus opens the preview immediately.

In Jira Inbox, select the current status in an issue’s detail to change it from the
list or board. The available actions follow the issue’s Jira workflow.

Jira Inbox shares filters across the list, **Kanban** and **Backlog & sprints**.
Assignment matches any selected person, **Assigned to me** or **Unassigned**.
**Workflow status** matches exact Jira statuses. **Status category** selects open
or closed issues. **Updated** filters loaded issues by update time. **Projects**
sets the Jira project scope for Inbox. Jira applies assignment and workflow before
paging. Click the filter count to inspect your choices or use **Reset filters** to clear them.
Inbox discovers assignees and workflow statuses from loaded issues in visible projects.
Selections that are temporarily absent from discovery remain selected when other
scope choices change. A provider still loading does not show an empty collection
because a different provider finished first. Jira boards keep **Load more issues**
available when a short or empty page still has a continuation cursor.
The filter panel groups assignment shortcuts and Open/Closed choices side by side.
Assignee options show people's names; the closed picker shows selected names.

Each service supplies work items or conversations you can reply to:

| Service                                    | Supplies   | How you connect                                                                                            |
| ------------------------------------------ | ---------- | ---------------------------------------------------------------------------------------------------------- |
| GitHub, GitLab, Azure DevOps, Jira, Linear | Work items | Token or CLI, as before                                                                                    |
| Email (several accounts)                   | Mail tab   | Enter your address, then sign in with Google or Microsoft, or use your provider's password or app password |
| Slack                                      | Slack tab  | Sign in with Slack in your browser; a bot token is the fallback                                            |

Every messaging service is off until you turn it on in **Settings → Experimentals**.
Each connected service gets its own Inbox tab. Discord connects with a bot token.
Microsoft Teams connects with a work or school account.

## Social Media

Open **Social Media** to manage content, audience, outreach and messages on the
selected computer. Lists and segments have edit and delete actions. Deleting a
collection keeps its people; a collection used by a capture rule or unfinished
sequence must first be removed from that work. The automatic Commenters list is
managed by its rule.

Use **AI chat** for a conversation dedicated to the selected Social workspace.
Close and reopen the panel without losing its draft. Select a project before
opening a conversation on a remote computer. **Open live view** inside the panel
opens an account's browser for owner interaction. Existing account permissions,
sending approvals and stop controls still apply.

Account connection status and operation availability are separate. After signing
in, use **Check connection**; capabilities that remain unavailable explain their
own state. A browser login does not enable operations the platform does not support.

Account settings use one aligned column. Open an account for connection details,
access, autonomy, working hours and browser settings. Expand an operation group to
see its supported actions; a shared connection reason appears once for the group.
Empty lists keep their next action beside the explanation.

## Jira working folders

Expand **Project overrides** to change individual project and board folders. The project and board checklists below control which items appear in Inbox.

In the Jira integration, **Default bycoda project** chooses the working folder for
issues. Set a global default, then optional defaults for individual Jira projects
and boards. A board default takes precedence when opening an issue from that board;
otherwise the Jira project default takes precedence over the global default.
Without a default, Inbox keeps its current folder selection behavior.

Change **Agent working folder** in an issue to save an explicit choice for that
issue. It survives reopening and takes precedence over every default. These choices
use the same local settings storage as Jira scope preferences and do not change Jira
access or agent permissions.

To include screenshots in an agent's Jira comment, save the images in the
session's working folder and ask the agent to post them with its comment. The
desktop approval lists the Jira issue and file paths. Up to four PNG, JPEG, GIF or
WebP images can be attached per comment, with a combined limit of 10 MiB.

## Email

Open **Settings > Services > Email** and choose **Add account** for each mailbox.
Enter your email address and continue. Bycoda recognizes common Gmail, Outlook,
Hotmail, Yahoo and iCloud addresses locally. For other domains it can look up
settings in the Thunderbird provider directory. Check the suggested servers
before entering a password. Use manual setup if the lookup fails or your
organization uses different servers. For a company domain hosted by Google or
Microsoft, select the matching provider. Each connected mailbox can be edited
or disconnected from its own row.
bycoda reads your inbox without marking anything as read and sends through your
SMTP server.

- **Gmail**: choose **Sign in with Google**, select the mailbox in the Google account
  picker and finish signing in in your default browser. Check the returned mailbox
  address before saving. If Google says the browser or app may be insecure, cancel
  the pending sign-in. Use an up-to-date, [supported browser](https://support.google.com/accounts/answer/7675428)
  with JavaScript enabled and a regular profile without automation or interfering
  extensions. Restart sign-in from bycoda. A Workspace administrator may restrict access.
  If your account permits app passwords, **Use an app password instead** is available
  under the sign-in button and **Advanced**. It requires two-step verification.
- **Outlook / Hotmail** also supports Microsoft 365 mailboxes. Enter the mailbox address
  and choose **Sign in with Microsoft**. Enter the code from bycoda in the browser and
  confirm the same account. Save and test the connection. If the build has no Microsoft
  app ID, enter a registered public client ID under **Advanced**. Work accounts may
  require administrator approval. IMAP access and SMTP submission can be restricted
  separately, even after successful sign-in.
- **Yahoo, iCloud and other servers**: enter the password, or an app password when
  2-step verification is on.

### Refresh and local copies

Mail and Slack reuse recent lists and conversations for up to a minute. Refresh
checks immediately. Mail checks for changes while open, using IMAP IDLE when
available and periodic checks otherwise. A refresh never resends a message.

Mail and Slack can show an encrypted desktop copy of the list and recently opened messages
while reconnecting. Copies expire after 14 days and are limited to 16 MiB per
account. Mail can also reuse headers when the IMAP mailbox identity still matches.
Attachment bytes and inline images are excluded. If the system credential
store is unavailable, caching stays in memory. Disconnecting an account removes its
copies. Set `BYCODA_MESSAGING_SNAPSHOTS=off` before starting bycoda to disable
disk caching.

## Slack

Choose **Sign in with Slack**, approve access in the browser and the workspace is
saved. bycoda then reads the channels and direct messages your Slack account can see
and replies as you. To connect a bot instead, open **Advanced** and turn on **Use a bot
token instead**; a bot sees only the channels it was invited to and replies as the bot.

In Inbox > Slack, choose a workspace or view them together. Search channels
and direct messages, then open a conversation to read its history. Previews
refresh in batches and may lag behind an open conversation. A reply posts to
the selected channel or direct message.

## Reading and replying from a paired phone

Keep the updated desktop app open, connect the account there and unlock protected
groups. On the paired phone choose **Inbox > Messages**, select Mail or Slack,
then choose an account and conversation. Older messages load on demand. Replies
are plain text. If delivery is uncertain, check the reply status before retrying.
The phone keeps recent results in memory. A fresh read or reply needs the computer
online. Attachment names and sizes are available without downloading files.

## Discord (experimental)

Discord connects with a bot token only, because Discord does not let apps read a
user's own messages. Discord shows the channels you list; enable the bot's Message
Content intent so message text is visible. Replies post as the bot and never mention
anyone automatically.

## Microsoft Teams (experimental)

Microsoft sign-in shows a code. Open the sign-in page, enter the code and approve.
It needs a Microsoft app registration; if the card says one is missing, add the client
ID under advanced options. Some work accounts need an administrator to approve access.

## Browser sign-in setup (owner)

Browser sign-in needs an app registration for each provider. A build includes
them from the environment variables below. The app also reads these variables
at startup. A user can instead enter their own client ID under the card's advanced
options.

| Variable                      | Used for                                              |
| ----------------------------- | ----------------------------------------------------- |
| `BYCODA_GOOGLE_CLIENT_ID`     | Gmail sign-in                                         |
| `BYCODA_GOOGLE_CLIENT_SECRET` | Gmail sign-in (Google issues one for desktop clients) |
| `BYCODA_SLACK_CLIENT_ID`      | Slack sign-in                                         |
| `BYCODA_MICROSOFT_CLIENT_ID`  | Microsoft sign-in                                     |

**Microsoft.** Register a public client in Microsoft Entra for organizational
and personal Microsoft accounts. Allow public client flows for device sign-in.
Use the common tenant and [delegated Exchange permissions](https://learn.microsoft.com/en-us/exchange/client-developer/legacy-protocols/how-to-authenticate-an-imap-pop-smtp-application-by-using-oauth)
for `IMAP.AccessAsUser.All` and `SMTP.Send`, with `offline_access` for renewal.
Use the application (client) ID. No client secret is needed.

**Google.** In Google Cloud, create an OAuth client of type **Desktop app** and add
the Gmail API. While the consent screen is in **Testing**, only listed test users (up
to 100) can sign in and their refresh tokens expire after 7 days, so they must sign in
again weekly. In [Branding](https://support.google.com/cloud/answer/15549049),
use a monitored support account or a Google Group you manage and update developer
contact details separately. Changing the support address does not transfer project
ownership or verify the app. Public Gmail IMAP/SMTP access requires
[restricted scope verification](https://developers.google.com/workspace/gmail/imap/xoauth2-protocol)
for `https://mail.google.com/`. Check security assessment requirements with Google.

**Slack.** Create a Slack app, turn on **PKCE** under OAuth & Permissions, add the
redirect URL `https://bycoda.codes/oauth/slack/` (a static page that forwards the sign-in code to `http://localhost:47213/callback` on your device) and add these **user token** scopes:
`channels:read`, `channels:history`, `groups:read`, `groups:history`, `im:read`,
`im:history`, `mpim:read`, `mpim:history`, `users:read`, `chat:write`. Distribute the
app so other workspaces can install it.

## Reading and replying

Open Inbox > **Mail** or **Slack** to read recent conversations. In **Mail**,
choose **All mail accounts** or a single mailbox above the list. Each scope keeps
its own search and selected conversation. Mail rows show participants above the
subject and preview. In the combined list, check the mailbox below the preview
before opening a message. Replies use that mailbox.

Mail displays formatted content when the message includes it. Embedded images can
appear in the body. Remote images stay blocked. When the plain version contains
different text, open **Plain text** to read it.

Choose **New message** and pick a sending account, or open a conversation to reply
from its mailbox. Check **From** above the reply before sending. Use **Cc · Bcc**
to add copy recipients. The new-message editor has a larger writing area with headings,
quotes, underline, strikethrough, undo and redo. Use the editor to format text,
add links, attach files or insert images in the body. You can add up to 10 files
or inline images with a combined limit of 10 MiB. Send with **Send** or Ctrl/Cmd+Enter.
Drafts stay available while
you switch conversations. Messages refresh while the view is open. Use the refresh
button any time.

Credentials stay on this computer. Remove an account from its card to disconnect it
and delete its stored credentials.

Use **Copy link** in an Inbox conversation header and paste it into chat. Select the
link to read the conversation in an editor tab beside chat. That link uses the exact
connected account and is valid on the desktop that has the account. Copy a fresh link
after changing the connection. A provider website link opens a branded tab with the
original address and a browser action when Bycoda has no reader for that address.

## Use mail in a session

Choose a conversation with [a mail mention](chat-artifacts-and-connected-files.md#reference-email-in-chat).
Local owner sessions can use `sessionMail.search` and `sessionMail.read`. Each call asks for
approval unless the session has Full access. The Email experiment must be
enabled and the desktop unlocked. Search checks up to 100 recent threads per connected mailbox and
returns up to 12 matches. Reading a thread does not mark it as read. Mail tools
cannot send, delete or modify messages. Attachments and HTML stay out of the
session context.

## Mention work items in chat

Connected tracker items can be referenced in drafts with `@alias:ref`. Jira accepts
`jira`, `jr`, `j`; GitHub `github`, `gh`; Linear `linear`, `lin`, `ln`; GitLab
`gitlab`, `gl`; Azure DevOps `ado`, `azure`, `az`. Examples: `@jira:PROJ-123`,
`@gh:142`, `@github:owner/repo#142`, `@linear:ENG-42`, `@gl:group/proj!57`,
`@ado:12`. Sending includes available item context without changing the draft token;
an unavailable lookup does not prevent sending. See [chat references](chat-artifacts-and-connected-files.md#reference-tracker-work-items)
for reference limits and sent-message behavior.

For a project on a connected machine, GitHub suggestions and references such as
`#123` use that machine’s registered repository and GitHub CLI sign-in.

Jira key prefixes and numeric queries use Jira Cloud's issue picker, then load up to
20 existing issues in picker order. Exact keys also retain their direct lookup;
ordinary text searches use Jira text search. Hidden Jira projects remain excluded.
