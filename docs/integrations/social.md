# Social Media host integration

Social Media connects thirteen platforms (X, LinkedIn, Facebook, WhatsApp, Telegram, Reddit,
Instagram, YouTube, TikTok, Snapchat, Threads, Bluesky, Pinterest) to one Host-owned workflow: audience discovery,
people and lists, direct messages, comments, email, and publishing. The Host owns the
durable queue, credentials, policy and every external action. The UI, session tools
and host CLI call the same operations through one `social.request` RPC.

Accounts belong to a Host authority. Campaigns, rules and conversations refer to
projects. Credentials are host-only: the vault syncs its encrypted state before
replacement and creates Windows vault keys exclusively after a completed file sync.
Invalid or undecryptable vault state stays intact and blocks mutation. No read failure
creates a blank vault; repair storage or restore the correct key before retrying.

## Screens

The Social workspace has six sections. The bar above them holds the computer and project picker
(`All projects` by default), one status control, `Cmd/Ctrl+K` search and **Ask AI**. The status
control shows the worst state first (Offline, Sending off, AI stopped, Running) and holds the
switches for external sending and AI. How the owner uses each screen is in the
[Social Media guide](../guides/social-media.md).

| Screen   | Purpose                                                                                                                                                                |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Overview | Items that need the owner (approvals, account requests, browser checkpoints, uncertain sends), next posts, setup steps and the activity history.                       |
| Posts    | Calendar (week, month, list) with the editor and post details; Results; Library (media, Google AI, clips, signatures, account sets); [Live](../guides/live-stream.md). |
| Inbox    | Comments, messages and mentions from every account, flat or by post, with replies.                                                                                     |
| People   | People, lists, smart lists, the person panel (handles, interactions, consent record, delete and export) and import.                                                    |
| Rules    | Reply rules, collect rules, message series, repeating posts, feeds and follow-up rules; **What AI may do** holds levels, limits, hours, project access and AI models.  |
| Accounts | Connections and email senders. An account's page holds its posting times, connection and platform tools.                                                               |

The screens use plain words for stored names. Actions, ids and records keep the stored names:

| On screen                         | Stored name                                       |
| --------------------------------- | ------------------------------------------------- |
| Only prepares, Asks me, By itself | autonomy level `suggest`, `approve`, `autonomous` |
| Answer people                     | reply rule, `automations.*`                       |
| Collect people                    | `captureRules.*`                                  |
| Message series                    | `sequences.*`, `enrollments.list`                 |
| Repeating post                    | `programs.*`                                      |
| Follow up a post                  | `boosts.*`                                        |
| Smart list                        | list with `kind: "dynamic"`                       |

When the browser queue cannot refresh, Overview shows the failure with a retry if the last list was empty.

Screen state is retained across navigation. Drafts, forms and per-conversation reply
text are independent. Switching hosts clears that host's private data. A failed refresh
keeps the last data and shows a retry action.

AI activity uses **Completed** when an action finishes, including draft creation.
**Sent** remains the delivery status for successfully sent jobs.

The activity on Overview merges sent jobs and AI actions newest first. It reads jobs 20 at a
time (`workspace.snapshot` section `history`, `offsets.jobs`) and AI actions by `ai.actions.list`
cursor, both with the selected project and the principal's readable accounts. **Load more**
reads the next page of each source that still has rows; entries older than what an unfinished
source has loaded wait, so a later page never lands out of order.

### Social conversation panel

**Ask AI** opens a resizable conversation beside the workspace. Screens can prefill a
sentence, which is never sent by itself and never replaces an unsent message. At narrow widths it
uses a sheet. It renders the existing session transcript and composer, including
model/account options, approvals, send, queue, steer and stop. Repository and worktree
controls are hidden. Closing the panel preserves its conversation and unsent draft.
Each Host/project/folder scope reopens its own conversation. A remote Host requires
a selected project so execution has an explicit remote working folder.

**Open live view** in the panel lets the owner choose a browser account and use its
existing account-bound browser view. Closing that view does not stop the browser.
The conversation uses existing Social tools. Account access, autonomy, external
sending approvals and global stops remain authoritative.

Remote sends carry the initial scope context separately from the visible user
message through `contextReplay`. The Host validates its size, retains it until
provider acceptance and advertises `sessions.contextReplay.v1`. An older Host
keeps the draft and asks for an update before sending. Opening the same conversation
from history moves its mounted pane to that workspace location; it never creates
a second composer or execution owner.

The decision-model suggestion dismisses immediately on **Set up** or **Not now**.
Dismissal belongs to the selected Host; cancelling setup does not bring it back.
A configured decision model suppresses the suggestion as well.

In **Rules > What AI may do**, model selection uses the selected Host's catalog and
provider accounts. The saved selection includes supported model options such as
effort and the chosen provider account. Platform overrides show the effective model
when they inherit the all-accounts choice.

## Account modes and driver selection

Each account has one connection mode per platform: **API** (official developer app
credentials and OAuth) or **Browser** (an isolated, signed-in web profile on the
selected executor host). The account type (personal, Page, channel, organization,
professional, business, bot, public profile, and so on) is part of the saved identity.
A personal browser account never gains API access by changing its label.

Every operation chooses a driver with these rules:

1. A free official API that supports the operation is the default driver.
2. If no free API supports the operation, the browser driver is used, when the account
   has a verified browser connection for that platform.
3. Fallback from API to browser is allowed only before a send is submitted. A send
   whose API result is uncertain is never retried through the browser, and vice versa.
4. Paid API products are never selected automatically.

Collecting people follows the same rule. It uses the API where one exists. Where no
API exists, browser collection is on by default for public data, rate-limited, and can
be turned off per account.

## Capabilities and reason codes

Capability answers are computed per operation from: platform support, configured
connection, verified account identity, project access, sending enablement, the autonomy
level and the approval state. These facts are distinct. A verified connection does not
imply send permission, and an enabled platform does not imply that a specific account
type supports the operation.

Each unavailable capability carries a stable reason code, for example `browser.ready`,
`browser.reconnect`, `browser.no_recipe`, `x.publish.api_required`,
`reddit.media_unsupported`, `reddit.one_subreddit`, `reddit.audience_unsupported`,
`whatsapp.window_closed_template_required`, `meta.window_closed` and
`audience.collect.not_implemented`. The UI maps codes to localized text. Reason codes
never contain page text, field values, cookies or URLs.

## Platform support

The matrices below describe implemented contracts from source and mocked tests. They
are not proof of live platform acceptance. Live verification for each platform is still
required on real accounts. Platform terms, app review, quotas and account eligibility
continue to apply.

### Support matrix

| Platform  | Official API (free where listed)                                                                                                                                                                                                                                                                                                                  | Browser connection                                                                                                                                                                                                                                                                                                                                                                                                                                      | Deferred or not implemented                                                                                                                                                                                                                                                 |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| X         | OAuth posts, text plus up to four JPEG/PNG images or one MP4, replies, delete, mentions and comments on own posts, profile read, metrics, rate-limit pause. DM read and reply with DM scopes. Likes/reposts are adapter functions without an operation row.                                                                                       | Posts, images or one video, mentions and saved-post comments, legacy web DM text, owner profile and follow controls.                                                                                                                                                                                                                                                                                                                                    | Quote posts and polls (no model field, not reachable), encrypted Chat, DM attachments, search-based discovery on the API (product tier dependent).                                                                                                                          |
| Instagram | Professional account: HTTPS or uploaded (needs a public media address) image, feed Reel, Story (eligible Business account), mixed carousel up to four assets, owned-media comments and replies, comment moderation requests, insights and mentions, text inbox replies in the supported window.                                                   | Image, carousel or one video publishing, saved-post comments and replies, recognized existing-thread text replies, profile, post edit and delete, Highlights, new-DM composer, earnings panel, Live Producer.                                                                                                                                                                                                                                           | Cold or new DMs (platform forbidden), DM attachments on the browser path, hashtag discovery. AI queues post, profile, Highlight and DM draft changes with `instagram.management.request` and reads earnings with `instagram.earnings.read`. The owner approves each change. |
| Facebook  | Managed Page text/link, up to four HTTPS photos, video, Reels from an uploaded MP4 with durable verification, Stories, native scheduling, comments (hide, delete, like), Messenger text replies in the response window, insights, earnings estimates, Live. AI queues Page, post, moderation and Live changes with `facebook.management.request`. | Personal or Page actor, text and media publishing, saved-post comments, recognized existing-thread Messenger replies. A browser-connected Page cannot choose Story in the post editor: a button opens the Facebook Story composer and the owner switches to the Page there.                                                                                                                                                                             | Page post edit through the host, Groups, cold Messenger conversations.                                                                                                                                                                                                      |
| LinkedIn  | Member and Page posts with text, images, PDF, MP4, polls and article links. Known-post management, comment actions and scoped analytics.                                                                                                                                                                                                          | Verified member or Page publishing and comments, personal chats, mentions and account setup.                                                                                                                                                                                                                                                                                                                                                            | Native newsletters, Page messaging, InMail and stream start require provider-side workflows.                                                                                                                                                                                |
| YouTube   | Resumable video and Shorts upload, video metadata, thumbnails, playlists, comments and moderation, subscriptions, channel branding, Analytics and eligible earnings, Live and Super Chats. AI queues channel update and video, playlist, comment and Community deletes with `youtube.changes.request`; the owner approves in Review.              | Studio upload, first-page video and Short lookup, owner-confirmed video deletion with a receipt and fresh read, comments and replies, likes and hearts, Community text/image/poll posts, channel profile fields and Earn status.                                                                                                                                                                                                                        | Platform verification and eligibility (Google verifies sensitive Analytics scopes). General DMs unavailable. See the YouTube section for scope, quota and file limits.                                                                                                      |
| TikTok    | Direct Post and inbox upload, Display profile and metrics, and approved Business comments, mentions and reporting.                                                                                                                                                                                                                                | Studio publishing and post management, comments, visible DM previews and sending, profile and privacy, audience, insights, earnings and LIVE setup/replies. AI queues follow, comment like, hide, pin and reply, LIVE reply, profile update, privacy update and post delete with `tiktok.changes.request`; the owner approves in TikTok changes. A comment reply on a non-Business browser account opens the TikTok Studio comments page for the owner. | Stories, public keyword/hashtag search, native scheduling (the Host scheduler publishes), comment delete and mobile-only controls. Browser and Business availability depend on account eligibility.                                                                         |
| Snapchat  | Public Profile API: encrypted Spotlight MP4 upload with exact Spotlight ID tracking until LIVE, health check.                                                                                                                                                                                                                                     | Member chat text replies in existing chats; Public Profile uploader for Spotlight or 24-hour Story video. Current Story acceptance lacks a durable Snap ID and is held for review.                                                                                                                                                                                                                                                                      | Public Story through the API, Marketing API, Creative Kit, metrics, Story interactions, API audience collection.                                                                                                                                                            |
| WhatsApp  | Business Cloud API: signed incoming text, text or one image/video reply within the 24-hour window, delivery receipts. Business-initiated free text is refused before I/O.                                                                                                                                                                         | Personal Web session: bounded visible direct chats, text and one image or video per send. Audience collection from chat senders is not offered (no sender reader is wired).                                                                                                                                                                                                                                                                             | Templates and interactive messages (exported, not reachable from jobs), catalog, Status and Channels, group messages, bulk messaging for personal accounts, auto-reply, quality webhooks.                                                                                   |
| Telegram  | Bot token: bounded text polling, text and one image or video send, webhook parser, bot-sender collection. Channel: administrator bot publishing with receipts.                                                                                                                                                                                    | Personal Web session: direct chats only, stable cursor, text and one image or video per send.                                                                                                                                                                                                                                                                                                                                                           | Polls, inline buttons, edit and pin (functions only, no host path), webhook route, moderation, MTProto, stories, channel settings.                                                                                                                                          |
| Reddit    | Script or web app OAuth, text and link posts to one subreddit per item, subreddit rules and required flair, comments and replies, inbox polling, private message start and reply, keyword search, own-post commenters, delete.                                                                                                                    | Member web session: text and link posts to one subreddit (flair when required), comments, replies, inbox poll of comment replies and username mentions. Chat and private messages are not offered.                                                                                                                                                                                                                                                      | Image, video and gallery posts; edit; account commenters; moderation and chat; upvote and save.                                                                                                                                                                             |
| Threads   | Posts with text, images, videos and carousels (HTTPS, or uploaded with a public media address), first comment, repost and insights.                                                                                                                                                                                                               | None.                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Reading or answering comments and messages, search.                                                                                                                                                                                                                         |
| Bluesky   | App password session: posts with links, mentions and tags or a link card, images or one video, first comment, repost and like, reply and repost counts.                                                                                                                                                                                           | None.                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Reading or answering comments and messages, search.                                                                                                                                                                                                                         |
| Pinterest | Pins with one image or video on the account's own boards, and Pin analytics.                                                                                                                                                                                                                                                                      | None.                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Comments, repost, messages, search.                                                                                                                                                                                                                                         |

See [current Snapchat coverage](#snapchat) for the updated Snapchat operation list.

Live streaming can go live on YouTube, Facebook, Instagram, TikTok, LinkedIn and X (Snapchat has no ingest). The AI `liveStream.goLive` tool needs exact owner approval. X and LinkedIn website actions (profile, earnings, newsletters) are owner handoffs.

Which operations are free depends on each platform's current pricing, which this document
does not verify. The rule is fixed in the Host: the free official API is the default driver,
and paid products are never selected automatically.

### Platform connection setup

Configure platform app values only in the host service environment or the existing
credential store. Never place them in frontend storage, project files, prompts or
provider environments. For each platform `PLATFORM` (`X`, `INSTAGRAM`, `FACEBOOK`,
`LINKEDIN`, `YOUTUBE`, `TIKTOK`, `SNAPCHAT`, `REDDIT`, `THREADS`, `PINTEREST`; Bluesky uses
no app values):

- `BYCODA_SOCIAL_PLATFORM_CLIENT_ID`
- `BYCODA_SOCIAL_PLATFORM_CLIENT_SECRET` (required for Meta, LinkedIn and Google; optional for a public X PKCE client)
- `BYCODA_SOCIAL_PLATFORM_REDIRECT_URI`, pointing to `/social/oauth/<platform>/callback` on this host
- `BYCODA_SOCIAL_PLATFORM_APPROVED=1`, only after the app's real product access and review are confirmed

Public callbacks must use HTTPS. Loopback HTTP is accepted for local development only
where the platform app allows it. The default Graph API version is `v25.0`
(`BYCODA_SOCIAL_GRAPH_VERSION`). LinkedIn defaults to `202609`
(`BYCODA_SOCIAL_LINKEDIN_VERSION`). Select the operations whose permissions should be
requested before OAuth. Choose the identity returned by the platform; requested scopes
are not assumed granted. Reconnecting to add scopes never grants project send
permission or turns on external sending.

Access and refresh tokens stay in a host-only vault. Its key is protected by Windows
DPAPI (CurrentUser), macOS Keychain or Linux Secret Service. There is no plaintext
fallback. A locked or missing key preserves existing credentials and fails the
operation. Renewal runs for X, YouTube, TikTok, Snapchat, LinkedIn and Reddit with a valid refresh token,
without changing scopes. Instagram Login exchanges its short-lived token for a
long-lived token and renews it near expiry. Facebook renews its Page token near expiry
with `fb_exchange_token` and keeps it only while `/me` is still the connected Page (see
Open questions). Expired, revoked or scope-changed connections require reconnection.

#### Threads

Set `BYCODA_SOCIAL_THREADS_CLIENT_ID`, `_CLIENT_SECRET`, `_REDIRECT_URI` and `_APPROVED=1`;
the callback is `/social/oauth/threads/callback`. Scopes: `threads_basic`,
`threads_content_publish`, `threads_manage_replies` (first comment) and
`threads_manage_insights`. There is no refresh token: the Host renews the unexpired 60-day
token. Posts hold 500 characters and up to 20 images or videos, which Threads downloads from
public HTTPS addresses; uploaded files need [a public media address](#uploaded-media-for-instagram-and-threads).
Threads allows 250 posts in 24 hours.

#### Uploaded media for Instagram and Threads

Set `BYCODA_SOCIAL_PUBLIC_MEDIA_BASE_URL` to the HTTPS origin (no path, query or fragment)
that already reaches this Host's HTTP server; bycoda does not create the tunnel. Official API
connections can then publish uploaded files:

- The Host reports this as `SocialSnapshot.publicMediaUploads`. Without it, these posts need
  public media addresses.
- A signed `/social/media/<uploadId>` address with an eight-day expiry is built at dispatch,
  again for each attempt, and is never stored on the post.
- Uploaded videos must be MP4 (WebM is refused when the post is saved) and at most 64 MiB.

#### Bluesky

The owner enters the full handle and an app password (the account password is refused), with an
optional server address. The Host checks that address as a public one, stores the session in the
vault and renews it. Posts hold 300 characters, with up to four JPEG or PNG images of 2 MB or one
MP4; videos need a confirmed email address on the account.

#### Pinterest

Set `BYCODA_SOCIAL_PINTEREST_CLIENT_ID`, `_CLIENT_SECRET`, `_REDIRECT_URI` and `_APPROVED=1`;
the callback is `/social/oauth/pinterest/callback`. Scopes: `user_accounts:read`, `boards:read`,
`boards:write`, `pins:read`, `pins:write`. The Host refreshes with Pinterest's rotating refresh
token. Every Pin names a board (`pinterest.boards.list`) and carries one uploaded JPEG or PNG
image or MP4 video, with up to 800 characters of description and a 100-character title. A
Pinterest app with Trial access cannot create public Pins.

#### X

New X accounts default to Browser. The owner selects Pay per use or Enterprise
in **X API billing** before the Host makes X API requests, including on existing
OAuth accounts. Published prices include $0.015 per standard post and $0.20 per
post with a URL. Reads can charge per returned item. [X pricing](https://docs.x.com/x-api/getting-started/pricing)

API campaigns support polls, Community posts and text threads. Quote posting
requires Enterprise. Thread dispatch records confirmed post IDs and holds
partial or uncertain outcomes for review. The owner can open X for new formats
when using Browser. [X post API](https://docs.x.com/x-api/posts/create-post)

The X actions panel supports individually confirmed API engagement,
relationships, lists and post deletion. Profile edits, encrypted Chat,
creator earnings and Live Studio have owner browser handoffs.
Hosting Spaces works only in the X app on phones. [X Spaces](https://help.x.com/en/using-x/spaces)

X prohibits scripting its website. Save the exact ingest server URL and stream
key from the same Live Studio source on the executor Host. Older key-only entries
need the server URL before they can be used in **Live streaming**. Both values stay in
the Host credential store. Finish starting or ending the public broadcast in X.
[X Producer setup](https://help.x.com/en/using-x/how-to-use-live-producer)
[X automation rules](https://help.x.com/en/rules-and-policies/x-automation)

Chat tools `x.handoff`, `x.insights`, `x.spaces` and `x.lists` return a browser
destination or a permitted readout. Enterprise API insights sample up to 100
owned posts over seven days and report coverage. Legacy X DMs support one-to-one starts
and replies with one supported attachment. Encrypted Chat requires a separate
API and provider enrollment. Creator Studio shows Subscriptions and Original
Content Rewards, the successor to Creator Revenue Sharing. X excludes posts
created or published through automated means from Original Content Rewards.
[X Creator Rewards](https://help.x.com/en/using-x/original-content-rewards)

- Browser mode uses the owner's own X web session and automates x.com. It is unofficial,
  can break when the site changes, and X may restrict accounts it considers automated.
  The owner accepts that risk per connection.
- Browser post deletion is a single reviewed owner action. The Host checks the bound
  identity and the exact post author before using X's delete controls, then requires an
  acknowledgement and reloads the same post to confirm the unavailable state.
- The host launches system Microsoft Edge or Google Chrome (`BYCODA_SOCIAL_BROWSER`
  selects another Chromium executable) with a dedicated profile under
  `social/x-browser/<accountId>`. **Sign in to X in the browser** opens a plain window on
  the executor host. The owner logs in, including with Google, and closes the window.
  bycoda never receives the password. Login completes only when the `auth_token` and
  `twid` cookies exist. The `twid` user ID becomes the account identity. Reconnecting
  with a different X account is rejected. Cookies stay in the profile; the vault stores
  only a marker. Disconnecting deletes the profile.
- Sends verify the logged-in user ID, type the text, attach images or one video and
  click Post. The post ID comes from the `CreateTweet`/`CreateNoteTweet` response. If no
  response confirms the outcome after the click, the job goes to review. Operations on
  one profile are serialized and sends are spaced at least 30 seconds apart.
  `BYCODA_SOCIAL_BROWSER_HEADED=1` shows the window for debugging.
- Browser replies check the exact X post URL before editing and before clicking Reply.
  The response must name the intended parent and a new reply ID. A missing or
  mismatched parent after the click sends the job to review.
- X's shared sign-in and signup route is recognized before browser posts, replies
  and messages. Verification on that route takes precedence over reconnect.
- Legacy browser DM sends require an exact numeric recipient, an observed conversation
  with that recipient and a matching delivery acknowledgement. Missing evidence goes to
  review. Automated encrypted X Chat sends and browser DM attachments are unavailable. X redirects
  `/messages` and `/messages/compose` to `/i/chat`, where a key-recovery passcode prompt is
  reported as `chat_setup_required` (otherwise `encrypted_chat_unsupported`) and a DM send
  fails fast as unsupported before any submit marker or pacing slot.
- The **Direct messages** shortcut for a connected X browser account first verifies
  the saved profile's authenticated account ID. It opens `/i/chat` in that dedicated
  profile for owner interaction. The workflow outcome remains unverified. Chat PINs
  and composition stay in X.
- A missing mentions response counts as empty only when the authenticated page shows the
  mentions tab and its empty-state container (any UI language). Redirects into `/i/chat` report unsupported
  encrypted Chat, not an empty inbox.

#### Instagram, Facebook and Meta

**Instagram Login and browser coverage.** Use the Instagram API first for
connected professional accounts. Select the permissions for each operation
when connecting or reconnecting. App Review, account eligibility and actual
permission grants still determine availability.

- The post editor supports HTTPS or [uploaded](#uploaded-media-for-instagram-and-threads) images,
  feed Reels, carousels of up to 20 items and
  single-item Stories for eligible Business accounts. The Host schedules each
  publication and persists container and submission state. Available metadata
  depends on format and includes image alt text, tagging, collaborators, location
  and AI disclosure. [Meta publishing reference](https://developers.facebook.com/documentation/instagram-platform/content-publishing/)
- Inbox supports replies on owned media, owner-reviewed hide, unhide and delete,
  and private replies on eligible comments. Existing API DMs support text or a
  separate HTTPS image or video attachment. Instagram enforces messaging
  windows and private reply eligibility. [Meta moderation reference](https://developers.facebook.com/documentation/instagram-platform/comment-moderation)
- Signed webhook mention history records IDs received by this Host. Browser
  mentions sample the visible notifications. Signed Live comments show in Inbox.
  Available insights cover the account, owned media and eligible audience
  breakdowns. A refused metric is reported separately from numeric values.
  [Meta webhooks](https://developers.facebook.com/docs/graph-api/webhooks/getting-started/webhooks-for-instagram/) · [Meta insights](https://developers.facebook.com/documentation/instagram-platform/insights)
- The verified browser connection supports owner-confirmed caption edits and
  deletion, comment likes, follow and unfollow, a partial follower sample and
  profile editing where the controls are present. The Host checks the exact post and parent before
  submitting a public reply. It confirms post deletion after a fresh receipt and
  an unavailable screen on the same permalink. New browser text DMs verify
  the recipient and use the existing approved sending queue. Native API deletion
  requires Facebook Login, which differs from this Instagram Login connection.
  [Meta media reference](https://developers.facebook.com/docs/instagram-platform/reference/instagram-media/v21.0/)
- Professional conversion, additional profile settings, Highlights,
  monetization and Live Producer open an owner workflow. Availability depends on
  the Instagram account and desktop page. See the owner tools below for
  eligible dashboard rows and private Live Producer credential capture.
- Chat can request an account, prepare and schedule eligible publications, read
  granted insights and mentions, and draft and queue public replies, private
  replies and supported DMs. Account administration and browser-only
  management stay owner-only. Captchas, passwords and verification remain
  human steps.

**Instagram owner reviews and Live Producer**

- `instagram.earnings.read` reads the professional-dashboard earnings of a connected
  Instagram browser account (read only). `instagram.management.request` files an
  exact post edit or delete, profile edit, Highlight change or new direct-message
  draft. The owner sees these in the account's Instagram Requests tab, makes the
  change in the matching tab and dismisses the request. The tool never runs a
  browser write.
- TikTok `tiktok.changes.request` also accepts `post.delete`, `profile.update` and
  `privacy.update` from a session. They stay pending until the owner applies them
  in the TikTok Changes tab and never run on autonomy.

- Chat can file `instagram.comments.request` with an inbound comment ID
  from its project. The owner reviews the exact comment and action in Inbox.
  Approval checks the current account, project grant and comment again. A
  dispatched request with an uncertain outcome stays in Inbox for inspection.
- Existing Instagram Login DM replies support HTTPS image, video, audio and PDF
  attachments. The owner can upload the same types from desktop when the Host has
  a public HTTPS media origin. After the send checks, Meta receives a short-lived
  URL for that attachment. The Host keeps local files and private vault values
  out of chat tools.
  [Meta Instagram Login messaging](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/messaging-api)
- An eligible verified browser account can read the explicitly labelled
  currency-bearing earnings rows visible in its dashboard. Highlights can be
  listed, created from visible archived Stories, edited and deleted when the
  corresponding controls are available. Outcomes depend on the desktop
  dashboard and account eligibility.
- Open the dedicated private Live Producer window from Accounts, select **Live
  video**, and capture the URL and key when Instagram displays the two fields.
  The Host saves both in its OS-backed vault. The private window is excluded
  from browser tracking and live view. The owner can start or end the broadcast
  on a recognized Producer screen. Select the account in **Posts > Live** to send
  the feed from OBS. Inbox receives signed Live comments, and eligible comment replies
  follow the existing review queue. Meta permits private replies to Live
  comments during the broadcast.
  [Meta Live comments and replies](https://developers.facebook.com/docs/graph-api/changelog/ooc-changes/nov-9-2021)

- Professional Instagram accounts use Instagram Login. The short-lived token is exchanged
  for a long-lived token before identity selection. Facebook requires an eligible managed
  Page. A personal browser account does not grant professional or Page API access.
- Meta webhook receivers are `/social/webhooks/instagram` and `/social/webhooks/facebook`.
  Configure `BYCODA_SOCIAL_PLATFORM_WEBHOOK_VERIFY_TOKEN` and the client secret, verify the
  callback in the platform dashboard and create the account subscription. The receiver
  checks the raw HMAC signature before parsing and deduplicates event IDs. Presence of
  the receiver alone does not prove the external subscription works.
- Facebook Reels: a Reel is an explicit destination. The local envelope is one uploaded
  MP4 up to 64 MiB, 4–60 seconds, 9:16, at least 540 × 960, with the frame rate entered
  by the owner. The description is bounded to 2200 UTF-16 units. The queue checkpoints
  the exact video ID before transfer and final publication. A ready video is not counted as
  published until the receipt shows the exact video, published=true and a completed
  publishing phase. Processing never creates another Reel. Contract:
  [Meta Reels publishing collection](https://github.com/fbsamples/Facebook-Reels-Publishing-API-Postman-Collection).
- Browser Messenger and Instagram DM reads cover recognized existing threads only. An
  unrecognized group thread is skipped and its coverage is reported as partial.

#### LinkedIn

- Member and organization connections use separate types. Organization connections need
  a numeric organization ID and verified administrative access. Browser organization setup
  requires the owner to supply the Company Page ID or URL name. The host verifies the
  selected actor and never derives it from the display label.
- Publishing checks apply to both member and Page commentary (3,000 UTF-16 code units).
  Bycoda accepts four images per variant, one titled PDF up to 5 MiB, or one uploaded MP4
  up to 64 MiB. A document post can serve as a slide carousel. Sponsored Carousel
  API posts are separate. A poll accepts two to four distinct options. An article link
  requires a title and accepts one optional image thumbnail.
- The Videos API uploads the exact byte ranges returned by LinkedIn and uses each response
  ETag in order to finalize the video. The Host checks media and authorization before
  publishing. An unknown outcome requires inspection.
- `linkedin.analytics` reads posts, Page or follower metrics. An individual post is tied
  to a bycoda publication job. Account permissions and provider scopes are checked separately.
  Member profile analytics is an owner-only browser read.
- `linkedin.management.prepare` creates an exact review for a known bycoda post or comment.
  Only the owner can submit the review. The Host records the attempt before calling LinkedIn.
  The owner can load the review ID in Accounts to approve the change or check its outcome.
- `accounts.request` accepts an optional LinkedIn reconnect account ID. The existing
  owner workflow handles registration, Company Page approval and reconnect.
  `linkedin.accounts.setupStatus` reports project-scoped progress.
- LinkedIn Live credentials come from the owner's scheduled event in Live Studio.
  The Host stores the destination in credential storage. `linkedin.live.status` returns
  the event ID and custody state to authorized callers. Select the account in
  **Posts > Live** to send the feed from OBS, then use Live Studio to put the event
  on air or end it.
- With an approved OAuth Page connection, the owner can load Live event comments by event
  ID. Enable **LinkedIn Live comments** in the OAuth permissions to request `r_events`
  and `r_organization_social_feed`. The Host checks the organizer and Live event type
  before reading comments on the event post. This read returns data only to the owner's
  panel and stays outside auto-reply rules, chat, and the inbox. A token with
  `w_organization_social_feed` also supports manual replies. The Host rechecks the event,
  comment and recipient against the exact owner review, checks the shared suppression and
  sending gates, and records the attempt before dispatch.
- Browser connection requests, acceptance and personal chat use the same verification and
  challenge handling as other browser recipes.
- The Accounts browser panel reads the visible connections, invitations and groups page.
  Invitation, follow and group writes are owner-reviewed, paced and checked for suppression
  before dispatch. The provider may require manual completion of a restricted or unrecognized
  screen. Group membership and moderation can remain pending.
- The browser member editor checks the original headline or About value before saving and
  reads back the requested value after the save. Profile media, experience, links, Page details,
  Services and Page Inbox use account-specific owner handoffs. LinkedIn limits Page Inbox
  replies to inbound conversations. Premium InMail uses the provider's credit and recipient rules.
- A verified browser member can prepare a native article draft. `linkedin.creator.handoff`
  points chat to the account's article or newsletter workflow. The owner completes final
  publishing and newsletter management in LinkedIn.
- Browser member posts and PDF documents open the composer through `/feed/?shareActive=true`
  and find controls by role and exact label inside `dialog[open]`; `data-view-name` is only an
  optional first choice, because LinkedIn serves variants without it. Send, Post, Share and Next
  labels for every app locale live in `host/social/browser/ui-labels.ts`; matching stays exact and
  a recipe refuses unless exactly one control matches.
- A post with no comments reports `comments` as read only on a positive signal: the comment box
  is loaded, the comment list holds no content, and the social counts have no comments item.
  Anything else stays unavailable.
- LinkedIn uses the shared inbound reply and program autonomy policy. App approval
  and LinkedIn developer permissions are separate requirements.

#### YouTube

##### YouTube management

The YouTube registry exposes channel, video, playlist, comment, subscription,
Analytics, earnings, Live and Community operations through Social. Chat tools
receive a project-scoped account ID. Account creation and connection use the
existing owner-assisted request and setup flow. Profile changes, deletion of
videos, playlists and comments, and approval of queued operations are owner-only.
A session can still prepare those writes with `youtube.changes.request` (channel update,
video, comment, playlist or Community post deletion). It stores the exact input as an
`awaiting_approval` operation and never runs it; the owner approves it with
`youtube.operation.approve`.

API mode uses the bound channel OAuth identity and requests selected scopes.
Analytics requires the YouTube Analytics API and its activity scope. Estimated
earnings require the monetary scope and an eligible channel. See the
[channel report definitions](https://developers.google.com/youtube/analytics/channel_reports).

For standard channels, YouTube's browser creator controls cover publishing and
scheduling Community text, image and poll posts. List published and scheduled
posts on the verified channel, edit their text while preserving attachments, and
delete them with owner confirmation. The Host confirms browser deletion after a
new YouTube acknowledgement and an HTTP 404 on the same permalink that returned
HTTP 200 before deletion. An unavailable permalink, including for a scheduled
post, leaves the result for review. Browser recipes also handle comment likes
and hearts, profile identity fields and the Studio Earn status. The Posts API
is in limited preview for eligible partners and currently publishes immediately.
[Google Posts API](https://developers.google.com/youtube/data/reference/rest/v3/posts).

The quota status reports the Host adapter's observed shared units, search calls
and upload calls. Google applies separate daily
search and upload allocations. Other calls consume units such as 50 for a
typical write, 5 for a chat page, 20 for a chat message write and 200 for a chat
ban. Browser operations use the existing browser pacing, and subscriptions
have a Host limit of ten changes per channel account per Pacific day.
[Official quota costs](https://developers.google.com/youtube/v3/determine_quota_cost).

Live creates a broadcast, creates an RTMP stream and binds them. If a later step
fails after the broadcast was created, the result keeps known resource IDs for
reconciliation. The credential store holds the ingestion key and endpoint under
the channel account and stream identity. RPC and tools return the endpoint and
an opaque reference. Encoder handoff consumes the reference inside the Host.

The **Live streaming** start operation can reuse a matching public broadcast with
stored encoder credentials. To create a new public broadcast, it uses the
channel owner's explicit made-for-kids setting. Set that preference on YouTube
or prepare the broadcast in Social if the channel has no setting. OBS supplies
the feed first. The Host waits for YouTube to detect it before requesting the
public transition. An uncertain creation or transition needs outcome review in
the provider. [YouTube broadcast lifecycle](https://developers.google.com/youtube/data/live/life-of-a-broadcast)

YouTube management writes use exact-input operation records. Outbound actions
recheck account and project authority, the Social stop, AI autonomy when
applicable, and the shared suppression gate at submission. Browser challenges
require the owner. Unknown submissions are held for outcome review.

For API mode, enable YouTube Data API v3 in the Google Cloud project, configure a Web
application OAuth client with the exact `/social/oauth/youtube/callback` redirect, and set
`BYCODA_SOCIAL_YOUTUBE_CLIENT_ID`, `BYCODA_SOCIAL_YOUTUBE_CLIENT_SECRET`,
`BYCODA_SOCIAL_YOUTUBE_REDIRECT_URI` and `BYCODA_SOCIAL_YOUTUBE_APPROVED`. Publishing
requests `youtube.upload` and `youtube.readonly` (channel binding and processing reads).
Comments and replies use `youtube.force-ssl`. Existing upload-only connections need
reconnection for the read permission. Google account and Brand-channel choice happens in
Google's flow; ambiguous channel enumeration is rejected.

YouTube API uploads accept one MP4 or WebM file up to 256 GiB. The desktop sends the
selected file to the Host in 1 MiB chunks. The Host verifies the channel, then reads
from disk and transfers at most 8 MiB per Google request. A YouTube browser account takes
files of the same size: the browser reads the file from disk, and the post is saved only
after Studio shows no running upload. An interrupted browser upload is not resumed.

The Host writes the Google session URL to its encrypted credential store before sending
video bytes. The session is bound to the approved job, channel, executor and exact file.
After interruption or Host restart, the same job probes the session and resumes from
Google's acknowledged byte offset. An expired or unidentifiable session goes to review.
After Google returns a video ID, the Host checkpoints that ID and uses `videos.list`
to verify ownership, processing and visibility. The job reports the returned visibility.
Quota errors use the existing backoff.

Polling reads at most four comment or reply pages per account sync with a durable cursor.
A thread with `canReply=false` cannot receive a reply. Video-change push notifications do
not supply comment or DM inbox events.

Contracts: [OAuth](https://developers.google.com/youtube/v3/guides/auth/server-side-web-apps),
[video insert](https://developers.google.com/youtube/v3/docs/videos/insert),
[processing states](https://developers.google.com/youtube/data/reference/rest/v3/videos#processingDetails),
[video status reads](https://developers.google.com/youtube/data/reference/rest/v3/videos/list),
[upload protocol](https://developers.google.com/youtube/v3/guides/using_resumable_upload_protocol),
[comment threads](https://developers.google.com/youtube/v3/docs/commentThreads/list),
[comment replies](https://developers.google.com/youtube/v3/docs/comments/insert),
[push notifications](https://developers.google.com/youtube/v3/guides/push_notifications).

#### TikTok

- API: OAuth identity (`user.info.basic`) and Direct Post (`video.publish`) with
  `BYCODA_SOCIAL_TIKTOK_CLIENT_ID`, `_CLIENT_SECRET`, `_REDIRECT_URI` and `_APPROVED=1`.
  Callback: `/social/oauth/tiktok/callback`. Existing profile-only accounts must reconnect.
  The campaign editor loads current creator settings and offers only the returned privacy
  choices, with no default. Explicit music and content consent is required; editing clears
  it. Use one local video (`FILE_UPLOAD`) or verified HTTPS URLs for one video or
  up to four photos (`PULL_FROM_URL`). Inbox mode also needs the `video.upload` grant.
  For app-approved optional scopes, set `BYCODA_SOCIAL_TIKTOK_PROFILE_APPROVED=true`,
  `BYCODA_SOCIAL_TIKTOK_STATS_APPROVED=true` or `BYCODA_SOCIAL_TIKTOK_UPLOAD_APPROVED=true`
  and reconnect. Approval flags request scopes. TikTok grants them.
- Processing keeps the publish ID and reports success only at `PUBLISH_COMPLETE`. An
  accepted post cannot be recalled through the queue. Unaudited clients are limited to
  TikTok's private-viewing rules. This document does not establish that bycoda has an app
  audit.
- Approved Business Accounts and Mentions APIs use a separate creator token.
  Set `BYCODA_SOCIAL_TIKTOK_BUSINESS_APPROVED=true` on the Host only after TikTok
  approves the app. Link the Business open ID and creator token to the same
  verified TikTok handle. The Host verifies the match and stores the token in
  the credential vault. Business comments, replies, like, hide, delete, mentions
  and reporting use the API when linked. Automatic comment refresh reads the
  newest two available posts and reports partial coverage when more data exists.
  Use the exact-post reader for older posts. An API failure stops that operation.
- Browser recipes require the exact signed-in identity and exposed controls.
  Owner-reviewed changes go through the existing sending stop and recipient
  suppression gate. AI follow, comment and LIVE reply requests obey the account's
  autonomy, hours and limits. A browser post deletion requires a new TikTok
  receipt and an unavailable screen on the same video or photo link. An
  uncertain change stays in review.
- Studio earnings show observed values. LIVE setup saves the displayed RTMP
  credentials to the vault and reports eligibility without returning the key.
  LIVE reply uses an already-open eligible stream. Event intake belongs to Live.
- Scheduling uses the Bycoda queue. TikTok Stories and public keyword or
  hashtag search are unsupported. Research Tools access is for eligible research.

[Content Posting API](https://developers.tiktok.com/docs/en/content-posting-api-get-started),
[Display profile fields](https://developers.tiktok.com/doc/tiktok-api-v2-get-user-info),
[Business access](https://business-api.tiktok.com/portal/docs/accounts-api-overview/v1.3),
[Research Tools eligibility](https://developers.tiktok.com/docs/en/research-api-faq).

#### Snapchat

**Current Snapchat coverage.** The Public Profile API handles Spotlight, Public
Stories, Saved Stories, publication listings, Spotlight and Saved Story deletion,
profile metadata, insights, subscriber totals and creator earnings. The Host queue
schedules publications. Public Story submissions stay in review until the Host
can verify an exact posted Snap ID. Receipt recovery does not upload or submit
the Story again. Snap controls partner access to Story links and captions. Creator
earnings require a creator token with profile Manager or organization Admin access.
Earnings represent amounts recorded by Snap. Subscriber metrics are aggregate.

Browser member sessions support existing friends and text chats. Public Profile
browser sessions support profile management and can report visible monetization
status. Unrecognized layouts and mismatched identities stop the operation.
Signup leaves credentials, verification, and terms to the owner. AI tools can
request signup, profile changes and content deletion for owner review. Publishing
and messages use the existing campaign and draft queues. Organic content comments
and LIVE have no documented Public Profile API. Marketing API advertising and
mobile Creative Kit are outside this integration.

For Public Profile OAuth, configure `BYCODA_SOCIAL_SNAPCHAT_CLIENT_ID`,
`_CLIENT_SECRET`, `_REDIRECT_URI` and `_APPROVED=1` on the executor. The
callback is `/social/oauth/snapchat/callback`. The Host uses the
`snapchat-profile-api` scope and verifies the Public Profile UUID through
`my_profile`. Browser member sessions use `web.snapchat.com`. Browser profile
management uses `my.snapchat.com`. Friends are read from the verified visible
list. Partial friend results indicate that more entries may exist.

<details>
<summary>Previous Snapchat adapter coverage</summary>

- API: Public Profile OAuth (`snapchat-profile-api`) with `BYCODA_SOCIAL_SNAPCHAT_CLIENT_ID`,
  `_CLIENT_SECRET`, `_REDIRECT_URI` and `_APPROVED=1`. Callback:
  `/social/oauth/snapchat/callback`. The host verifies `my_profile` and the Public Profile
  UUID. Spotlight accepts one owner-uploaded 6–60 second MP4 of at least 540 × 960 with an
  explicit locale. The exact returned Spotlight ID is saved before status polling. Only the
  same profile and ID at `LIVE` succeeds. Snapchat Public Story has no caption or link and
  is not implemented through the API.
- Browser member connections use `web.snapchat.com` for bounded chat reads and existing
  conversation text replies. Public Profile connections use `my.snapchat.com`. The uploader's
  automatically selected Saved Story target is cleared. Current `PostProfileMedia`
  acceptance has no durable Snap ID and is held for review.

</details>

#### Telegram

- Bot API: set `BYCODA_SOCIAL_TELEGRAM_TOKEN` and `BYCODA_SOCIAL_TELEGRAM_APPROVED=1` on
  the selected host, then connect the bot from Accounts. The host verifies the bot with
  `getMe`. Text is read with `getUpdates` using a durable offset and sent with
  `sendMessage`. An existing webhook disables polling; bycoda never deletes it. Bots
  cannot start a conversation with an arbitrary user. The chat must already be accessible.
- Bot attachments use `sendPhoto` or `sendVideo` with one owner-uploaded PNG/JPEG up to
  **10 MiB** or one MP4 up to **50 MiB** (`adapters/messaging-shared.ts`). Captions fit
  1024 UTF-16 units. The returned Message must identify the target chat and contain
  a message ID, the sent text or caption, and the expected media type.
- Channel comments use a connected Bot account that receives Telegram's automatic
  forwards in the linked discussion supergroup. Polling or a signed webhook saves
  each observed forward as an Inbox thread. After an operator approves a reply,
  the Host rechecks the bot identity and the group's channel link, then sends to
  the exact discussion message. The dispatch succeeds only when Telegram's receipt
  identifies that same message and channel post. Automatic forwards do not trigger
  Inbox rules or opt-outs.
- Channel: choose the channel account type and inspect the numeric ID or public username.
  `getMe`, `getChat` and `getChatMember` confirm the bot, the channel type and the
  administrator `can_post_messages` permission. Those checks run again before publication.
  Text fits 4096 UTF-16 units; one PNG/JPEG up to 10 MiB or MP4 up to 50 MiB accepts a
  caption of 1024 units. Channel assets never consume the bot's `getUpdates` stream.
- The owner can delete an exact, previously confirmed Bycoda publication from
  the connected channel's Posts panel. The Host binds the saved message ID to
  that channel, verifies the bot and channel again, and checks the current
  administrator's `can_delete_messages` permission. Telegram enforces the
  48-hour limit. The Host requires `deleteMessage` to return `true`. A
  missing or ambiguous response stays in review across restarts.
- Personal Web sessions use the member type. They read direct chats only, with a stable
  cursor. Groups are skipped and are not sent to.
- Bot token storage: the token module is vault-first, but the dispatcher has not been
  switched to it yet (see Open questions).

#### WhatsApp

- Business Cloud API: `BYCODA_SOCIAL_WHATSAPP_TOKEN`, `_PHONE_NUMBER_ID`, `_APPROVED=1`,
  `_CLIENT_SECRET` (the Meta app secret) and `_WEBHOOK_VERIFY_TOKEN`. Register
  `/social/webhooks/whatsapp` and subscribe the business account to `messages`. Signed text
  events populate the inbox. Replies within 24 hours of the inbound timestamp can be text or
  one PNG/JPEG (5 MiB) or MP4 (16 MiB) with an optional caption of 1024 units. Replayed events
  are deduplicated. Delivery statuses (`sent`, `delivered`, `read`, `failed`) update the
  delivery record only when account, message ID and recipient match. They never regress
  confirmed evidence. Provider error text is not stored.
- Personal Web session: bounded visible direct chats, text and one image or video per
  send. Identity checks, draft guards and persisted-send checks apply. Bulk-marked jobs are
  refused. A single message to a new number is still possible through the `send` route.
  This is an accepted gap against the earlier "existing chat only" limit. QR and link-device
  screens raise NEEDS_HUMAN and no QR image is read.

#### Reddit

- OAuth is a Reddit script or web app. The identity call uses `oauth.reddit.com/api/v1/me`.
  `oauth.reddit.com` is in the adapter's host allowlist, and the Host's due-refresh sweep
  renews the one-hour access token with the permanent refresh token. Since November 2025
  Reddit approves new API clients individually (Responsible Builder Policy); existing
  clients keep working.
- One subreddit per post item. Flair is required when the subreddit requires it, and the
  flair ID is sent. Text fits 300 characters (title), 10000 (body), 40000 (self text) and
  2048 (link). Images, video and gallery are not supported.
- Inbox polling reads `/message/inbox` with a `before` cursor and 100 items. Backlog beyond
  100 is an open limit. Private message start needs a subject (default "Message"). The
  adapter does not reconcile an uncertain start.
- Browser recipe (member web session, API first; used where no API connection exists): identity from
  `/api/me.json` with the page session, stored as `web:reddit:t2_<id>` so it never equals an API id.
  Text and link posts go to one subreddit. For an own-profile destination of the form
  `u_<username>`, the Host checks the authenticated username before accepting Reddit's
  redirect to the profile composer. The Host verifies the composer before submitting
  and the destination, author and content on the saved post. Comments and replies target a known
  `t3_`/`t1_` thing, and the saved comment must belong to the same post and parent.
  Required flair must be specified. Every send checks the identity before and after,
  records submission before the click, and uses the create response and persisted readback
  to confirm delivery. Uncertain results go to review. Poll reads `/message/inbox.json` (comment replies and
  username mentions, up to 300 items) with a millisecond cursor; an unfinished window keeps the
  old cursor and reports partial coverage. Browser Chat and private messaging require
  owner interaction. The owner inbox workflow checks the saved Reddit browser identity
  before opening the fixed Reddit Chat route in the same profile. The workflow records
  window state. Message selection and sending take place in Reddit Chat. A login,
  captcha or checkpoint page raises NEEDS_HUMAN. The current
  profile post flow uses `createProfilePost` and the top-level comment flow returns a
  fragment at the exact post's `create-comment` path. These responses supply candidate IDs
  for readback. Installed Bycoda acceptance remains open.
- Keyword capture uses search with a `r/<subreddit>` prefix. Subreddit capture as a
  separate source is not implemented.
- An owner can delete a Reddit post from Bycoda's saved publication history. The
  Host checks the exact post and its author. OAuth confirms the result through
  `/api/info` after `/api/del`. The browser opens the matching post menu and
  requires an author-deletion tombstone on the same permalink. A submission with
  an unconfirmed outcome remains in review across Host restarts.

## People, lists and collect rules

The People screen manages people, not just rows. A **person** groups one or more
platform handles, email addresses and interaction history. A **handle** belongs to one
account and platform. People are merged by suggestion first: same handle, linked profile
or email. The owner decided that automatic merge is allowed only on an exact email match. Similar
names never merge people.

- **Lists** are owner-named sets of people. Adding or removing members is a list operation,
  not a consent operation. `lists.addMembers` reports `added` and `skipped` counts.
  `lists.removeMembers` reports `removed`. Both accept up to 500 people per action.
  The People screen uses these counts for list and series membership feedback.
- **Smart lists** (`kind: "dynamic"`) are saved filters over people fields and interactions.
  They do not infer sensitive traits and take no members by hand. `people.list` accepts an
  optional `search` name criterion (up to 200 characters). The Host combines it with the saved
  or supplied filter before applying the page cursor. Older Hosts require an update to search
  within a smart list that already has a saved name criterion.
- **Collect rules** (`captureRules.*`) add people from a source, for example a post's
  commenters, message senders or a keyword search, to a list (`kind: "static"`). A rule can also
  tag them or enroll them in a series. It counts only events after it was turned on. Turning it
  on needs the `audience` level `autonomous` on the account; turning it off needs no level.
  `audience.collect` does the same once, up to a `limit`. Browser collection covers public data
  only, as the owner decided.
- **Import** (`audience.import`) is owner-only. Imported labels never grant consent and never
  alter opt-outs. A file is at most 5 MiB decoded and 5000 contacts. A spreadsheet reads only its
  first sheet, in a worker thread, within 20,000 rows by 200 columns and a bounded expanded
  size. Rows outside the chosen account or its granted projects, and suppressed people, are
  listed as rejected. Valid rows are written in batches of at most 500, each in one transaction;
  a failed batch leaves nothing of itself, the error says how many earlier contacts were saved,
  and importing the file again updates those people instead of duplicating them.
- **People score** (`people.score`) is a ranking aid for the owner. It is not a send decision.

## Outreach, sequences and email

Outreach sends messages to people. Cold direct messages, WhatsApp and Telegram messages,
email and comments are allowed for any person who is not suppressed, when the account's
autonomy level for the action allows it. There is no per-contact consent gate. Consent
records remain informational data that the owner can read and edit.

- **Series** (`sequences.*`) are 1 to 10 ordered steps (message, email, comment) with waits
  between them. Enrollments hold the state for each person, and a reply ends that person's
  enrollment. Each send step goes through the same gates as any other send, also when the owner
  started the series: `outreach` and the level of the step's own channel must allow it, and a step
  whose level does not allow it waits.
- **Start, resume, pause, delete.** `sequences.start` turns a series on and enrolls the people who
  are in its list and not enrolled yet, also when the series was only paused.
  `sequences.resume` continues the people already enrolled and adds nobody; it is owner-only.
  Pause a series before editing it. Changing its list ends the enrollments from the old list.
  `sequences.delete` works on a running series, ends its enrollments, and is refused while a
  collect rule enrolls people in it.
- **Errors.** Unexpected errors before a step advances delay that enrollment by 1, 2, 4 and 8 minutes.
  A fifth consecutive error marks the enrollment failed. Other due enrollments can proceed.
- **Pacing** limits how fast a sequence advances per account and channel. Pacing does not
  override platform limits or daily limits.
- **Email** uses SMTP through `nodemailer` (`smtp-sender`), Resend and Postmark over HTTPS
  (`resend-sender`, `postmark-sender`). Credentials are host secrets. Every message has a
  visible unsubscribe link and a `List-Unsubscribe` header. A message without an HTTPS
  unsubscribe link cannot be built, and the email account must have one set.
- Sender save, removal and connection checks require the owner. SMTP credentials are
  bound to their login address, server, port and TLS mode. An existing sequence
  that can still run must change senders before the old sender can be removed.
  The connection check verifies the saved endpoint or credential without sending a message.
- Email actions go through `email.send`. The design applies the same autonomy, suppression
  and limit checks as other channels. The live email path is not verified.

## Suppression and personal data

Suppression is the single send gate. Every outbound path (single, bulk, rules, AI tools,
sequences, execution) passes through the same check before anything leaves the Host. The
check resolves the target before comparing it with suppression records. A suppression
record covers one channel or `all`. An opt-out is a suppression with its source and reason.
Opt-out must reach the person, not one account handle.

- `suppressions.add` lets an owner or AI add a suppression. Removing one is owner-only.
- **Export** (`people.export`, owner-only) returns a JSON document for a person.
- **Delete** (`people.delete`, owner-only) removes the person, handles, interactions and
  enrollments, and erases the name, tags, profile URL, language and history of the person's
  linked contact records. Conversation thread text is kept, so the account's inbox history
  stays complete. It keeps a minimal suppression record so that the person is never
  contacted again. Deleting one person does not delete published posts or messages on the
  platform.
- Disconnecting an account deletes its local token and pauses the account. It keeps account
  metadata and stored records. Use the delete action to remove person data.

## Unified inbox

The Inbox screen shows conversations and comments from every connected account and
platform in one list. Each thread has a status, a timeline of inbound and outbound items,
and reply options that respect the account's permission and the platform window.

As you type, search shows matching loaded conversations in the current account and status
filter while the Host checks the complete inbox. Saving a tag updates loaded rows from the
Host's receipt. Text searches refresh to include conversations that gained or lost a match.

**Replies.** One inbound message gets one answer.

- `replies.send` returns the job with `conflict`. It is `true` when a different draft already
  answered the same message; nothing new is queued and the caller's draft stays.
- The owner approves the full text and destination. The Host stores the approval together with the
  cancelled sends it saw, so an older approval can never send after a later cancellation.
- To send again after a send was cancelled before dispatch, approve the draft again and pass
  `retryApprovedAt` (the draft's `approvedAt`) with a new `requestId`. The Host refuses it when the
  approval is newer, when a send already exists or when another cancellation came in between.
- `jobs.forDraft` (`draftId`) returns every job for that message and reply type, including jobs of
  earlier drafts. `comments.destination` (`draftId`) returns the post a comment draft goes to, with
  the author, text, media and link when the Host knows them. Both are owner-only reads for the
  app's review and are not session tools.

- `inbox.unified` lists threads across accounts. `inbox.timeline` reads one person's events across channels a page at a time: the newest 200, then older pages by the returned `next` cursor (`<at>|<eventId>`, the same format as `inbox.unified`), until `next` is absent at the start of the conversation. `inbox.setStatus` changes the status and tags. Each field is optional and an unsent one keeps the stored value: the screen sends only the status, or `addTags`/`removeTags` for one tag, never the list snapshot, and the Host merges in one store transaction after the conversation-visibility check. `tags` still replaces the whole list and cannot be combined with the tag deltas. `inbox.replyOptions` lists allowed reply
  types for the thread.
- **Auto-refresh is on by default.** Only an explicitly stored "false" turns it off. The
  account-level polling interval is stored with the inbox settings. Without an override an
  account polls every 60 seconds, a browser-session account every 5 minutes and an account
  with a live webhook every 15 minutes; overrides never go below 60 seconds. Every
  platform's cursor is durable, so a restart resumes from the last read item. The Inbox and
  Posts screens refresh by re-reading only their newest page and merging it into the pages
  already loaded; rows deleted far down a long list disappear on the next full reload
  (for example, Check now).
- Polling is bounded. Each platform reads a fixed page per cycle, and backlog continues
  on the next cycle. Coverage is reported per channel. A partial or blocked channel never
  reports an empty inbox.
- Inbound text is untrusted data. It cannot change grants, autonomy, suppression or secrets.
- **Reply rules** (`automations.*`). A keyword rule sends one verified answer from the project profile. A rule with
  `replyTo: "all"` answers every message or comment: the rule's AI agent writes the reply from the
  profile, the rule's `instructions` and the last 12 entries of the conversation, without tools.
  It needs an AI agent and allows up to 1,000 replies a day, 15 to one person in an hour. An
  exact keyword answer goes first. Legal threats, passwords, tokens and attempts to change the
  instructions, a stop word, an opt-out or a reached limit leave the message to a person.
  A rule can be saved turned off without project access. Access is checked when it is turned on:
  the project needs `draft`, and `reply` for automatic answers. An update saves the rule turned off.
- When several projects can read an account, a new conversation goes to the only one that may
  reply. With more than one, the owner assigns it.

## Autonomy policy

Each account has an autonomy policy, shown as **Rules > What AI may do**. It sets one level per
action. The actions are `publish`, `reply`, `comment`, `message`, `email`, `outreach`, `audience`
and `contacts`.

| Level               | On screen     | Meaning                                                                                         |
| ------------------- | ------------- | ----------------------------------------------------------------------------------------------- |
| `suggest` (default) | Only prepares | AI proposes the item. The owner acts. Nothing is queued for sending.                            |
| `approve`           | Asks me       | AI queues the item. The owner approves each item before it is sent.                             |
| `autonomous`        | By itself     | AI sends without per-item approval, within the limits below. Only the owner can set this level. |

`email`, `outreach`, `audience` and `contacts` have no review queue, so for them `approve` acts
like `suggest` and the screen does not offer it.

Default daily limits per account and action (from `DEFAULT_AUTONOMY`): publish 10,
reply 100, comment 50, message 50, email 100, outreach 200, audience 2000, contacts 2000.
The owner can change them within 0–1,000,000. Working hours are optional: an IANA time
zone, weekdays and a start and end time, where an end before the start spans midnight.
Outside working hours, autonomous items are scheduled for the next open window, within
nine days.

Every autonomous send is re-checked at execution time. A changed policy, a stop or a
lowered level stops it. These checks always apply, at every level:

- platform limits and the account's connection and project access
- suppression and opt-out (see Suppression and personal data)
- working hours and daily limits
- the AI stop (`ai.stop`, `ai.resume`), the global send stop, and the external-sending switch
  (off until the owner enables it)

The owner principal never uses the autonomy path. Owner actions follow the owner's
normal approval flow. `autonomy.get` is available to AI and read-only. `autonomy.set` is
owner-only. `accounts.changeAccess` is the owner's one-step change from the screen: for one account
and one project it adds or removes permissions and changes at most one level, in one transaction,
so a level is never saved without the access it needs. It asks for `confirm: "ENABLE_AUTONOMY"`
when a level becomes `autonomous`. Lowering a level leaves the project's permissions as they are.

Decisions behind this policy: [decision provenance](../../.agents/skills/feature-social-media/references/decisions.md).

## Browser layers, NEEDS_HUMAN and live view

Browser actions run through a layered driver. It tries these layers in order:

1. **API** (the adapter, before the driver is involved)
2. **Recipe**: the platform's fixed selectors and steps
3. **Decision**: when a recipe step fails on an unexpected screen, a decision model
   classifies the visible screen (text summary only) and chooses one action from the
   candidates. Unsafe labels are filtered. The decision layer only acts on states it
   recognizes as actionable.
4. **Desktop**: the Host desktop control, only when every gate below passes.

Each layer's outcome is recorded with a fixed reason, never with page text, field values
or URLs.

**Desktop gate.** The desktop layer runs only when all of these hold: desktop control is
allowed for the account, a computer is selected, the step is explicitly not outreach,
presence is known, the computer is not locked, the owner is away (status away or idle for
at least ten minutes), and the owner's active screen is not the selected computer.
Otherwise the job becomes NEEDS_HUMAN.

**NEEDS_HUMAN.** A captcha, a verification step, a suspicious-login screen, a login prompt
or an unexpected screen stops automation for that account. The job waits as NEEDS_HUMAN
and the owner is notified. Overview lists these items with a live view and an
"I'm done" action. The desktop also alerts the owner (see "Owner notifications" below).
Automation never clicks, types or solves a captcha,
verification or suspicious-login screen. The decision layer treats these states as
human-only, and the desktop layer refuses them. A challenge is recognized and reported only.

**Visibility.** Browser windows are hidden by default (`visibility: hidden`), and the
owner can switch an account to visible. Hidden execution uses Chrome's modern headless
mode with no desktop window, taskbar button or Alt+Tab entry. If the browser
cannot start in hidden mode, the operation fails without opening a visible window.
A live view streams frames while the
owner has it open. It is capped in frame rate and size and stops after idle. Pointer and key input from
the live view goes to the account's page.
The panel reads frames one at a time, about every 0.7 seconds. It sends the sequence of the
picture it holds and the Host answers "unchanged" instead of resending it. It does not read while the
window is hidden and reads at once when shown again, a failed read doubles the wait (up to
15 seconds) while the last picture stays, and the error line carries a Retry action. A read that
finishes after the account changed or the view was hidden is dropped.
The compact live-view panel separates its status, text input and keyboard actions;
closing the view hides the panel without stopping the account's browser.

## Accounts registration and browser workspace

The owner workflow is described in [Social media accounts and drafts](../guides/social-media.md).
An owner may explicitly attach a browser account to an existing Chrome 144+ session through
`social.browser.availability` with `existingChrome: true`, `accountId` and
`acknowledgeChromeAccess: true`. This returns matching platform tab metadata, never the
debugging endpoint. `social.browser.begin` accepts the same explicit consent plus
`chromeTargetId` and the existing optional LinkedIn `resourceId`. Identity is verified in
an owned temporary tab before the binding is stored. Every subsequent account session
uses that binding and the existing identity and dispatch gates. Reconnect requires selecting
a live tab again after its target disappears; the Host does not silently fall back to a
fresh profile. Chrome permission covers profile data beyond Social and must be described
as such in the owner UI. No password or cookie database is imported.

Dedicated-profile login waits for the owner to close the sign-in window, then checks identity.
`social.browser.status` revalidates a connected saved session, rather than only reading the
in-memory login flow. `social.browser.workflow.cancel` with `loginFlow: true` cancels that
owner login attempt without deleting the saved profile. Ordinary workflow cancellation is
unchanged. Removing an account's existing-Chrome binding never closes or signs out the
owner's Chrome window; only Host-owned temporary targets and debugging connections close.

Each account can have a browser workspace on its executor host: a dedicated Chrome or
Edge profile used for login, registration navigation, inbox reads and publishing pages.
The owner starts or cancels assisted work from Accounts. Passwords, verification codes,
challenges and terms are completed in the platform window. They are never supplied through
a conversation or a session tool.

- Workflow records are retained for up to 20 ordinary metadata entries per account.
  Records track queued, awaiting-owner, closed, cancelled, expired, interrupted and failed
  states. Work expires after 20 minutes. A host restart marks unfinished work interrupted.
  It does not reopen registration automatically.
- Closing a window never proves registration, identity or delivery.
- Switching executor cancels active assisted work and pauses the account. Disconnecting
  deletes this host's browser profile.
- Final LinkedIn Page creation uses owner-only review and submit methods, with a two-minute
  review bound to the observed administrator, fields and terms. Unknown results keep a
  durable hold and are never resubmitted automatically.
- Reddit signup opens `https://www.reddit.com/register/` in the account's dedicated profile
  and fills only the owner-supplied email (email step) and username (credentials step),
  reading the fields through open shadow roots. The owner completes Continue and the User
  Agreement, the email verification code, the password and the reCAPTCHA ("Prove your
  humanity") in the platform window; those screens are reported, never typed or clicked.
  Automated profiles are often challenged before the form appears, and the step layout is
  a documented fixture, not an observed account creation. Connect the signed-in member
  through the Reddit browser recipe after signup. Its supported operations are listed above.
- X signup opens `https://x.com/i/flow/signup`. When X redirects to its shared onboarding
  page in signup mode, Bycoda asks the owner to choose a signup method in the X window.
  On the older profile form, Bycoda fills the owner-supplied display name, email and
  birthdate without overwriting an existing choice. Next, terms, passwords, verification
  codes and login challenges remain in the X window.
- YouTube signup opens `https://www.youtube.com/channel_switcher`. Signed out, Google's
  sign-in page appears: the owner signs in there with an existing account, or enters the name
  for a new Google account in Bycoda and presses Continue, which opens Google's account
  creation (`service=youtube`, returning to the channel switcher). Bycoda fills only the
  owner's first name, optional last name, birth date (day, year and the month list) and existing email
  address. Every Next, the gender choice, the Gmail address choice, the password, phone and
  verification code steps stay with the owner. Google keeps a hidden reCAPTCHA frame on each
  step; only a visible one is reported as a challenge. Observed live 2026-11-15 (tr-TR)
  without submitting; afterwards Bycoda opens the observed "Create a channel" link and leaves the final channel confirmation to the owner.
- Instagram signup opens its Meta Account form. Bycoda recognizes the English and Turkish
  layouts and can fill the supplied email, full name and username. Existing field values
  are preserved. Birthday selection, passwords, verification and submission stay in Instagram.
- Generic signup is not brand provisioning. A Facebook signup does not create a Page; a
  Google account alone does not create a YouTube channel; an Instagram API connection needs a
  professional account.

Owner RPC methods: `social.browser.workflow.begin` (`accountId`, `intent`, optional
`targetUrl` or signup `registration`, `acknowledgeRisk: true`),
`social.browser.workflow.status` and `social.browser.workflow.cancel`. Session tools cannot
call these methods.

Connected X browser accounts also expose an owner-only profile and follow section
(`social.browser.profile.read`, `.update` with `confirm: UPDATE_X_PROFILE`, `.follow` with
`confirm: FOLLOW_X_ACCOUNT`). LinkedIn organization name, tagline and logo, Facebook Page
logo and Instagram bio and profile photo use the same owner profile transport.
Unsupported fields are rejected. A partial or uncertain update requires inspection and is
never repeated automatically.

## Posts, repeats and AI programs

The Posts screen holds drafts and approved content. Each piece of content has exact text,
media, links and per-account variants. Editing content invalidates its approval. Queued or
dispatched content is not edited in place.

- **Repeat** (in the post editor) saves a program that publishes the same text to every
  account on a schedule. Schedules use IANA time zones. Each approved variant is
  published once per occurrence. A finite pool stops when exhausted and never invents new
  content. Repeating posts are listed in **Rules**.
- **AI programs** generate content from a topic brief, verified public facts and brand
  voice, then schedule it. See [AI campaign programs](social-programs.md).
- Under the Publish autonomy level, a program's occurrences can dispatch without per-item
  approval. The dispatch check skips the approval-content check when the caller marks the
  dispatch as autonomous. Source supports this path. End-to-end use is not verified.
- LinkedIn program publication uses the shared Publish autonomy level and program review setting.

## Publishing workflow

All of these are Host actions on `social.request`. Owner-only unless marked as a session tool;
a project-scoped session sees its own project's and unscoped records, and only accounts it may
read. Records live in the audience store.

| Area            | Actions                                                                        | Session tool      |
| --------------- | ------------------------------------------------------------------------------ | ----------------- |
| Posting times   | `slots.list`, `slots.next`; `slots.save`, `slots.reset`                        | list, next        |
| Sets            | `sets.list`, `.save`, `.delete`                                                | list              |
| Signatures      | `signatures.list`, `.save`, `.delete`                                          | list              |
| Media library   | `library.list`, `.add`, `.update`, `.delete`, `library.addFromStudio`          | list              |
| Feeds           | `feeds.list`, `.save`, `.delete`, `.preview`, `.check`                         | none              |
| Metrics         | `metrics.history`, `metrics.bestTimes`                                         | both              |
| Follow-up rules | `boosts.list`, `.save`, `.setEnabled`, `.delete`                               | none              |
| Planning        | `calendar.window`, `campaigns.reschedule`, `campaigns.adapt`                   | `calendar.window` |
| Previews        | `previewLinks.create`, `.list`, `.revoke`, `.feedback`, `.unread`, `.markRead` | none              |
| Clips           | `clips.create`, `.list`, `.get`, `.cancel`                                     | list, get         |

- **Posting times.** Accounts without saved times use 09:00, 13:00 and 18:00 every day.
  `slots.next` looks at least 15 minutes ahead, keeps 30 minutes from waiting posts and prefers a
  time shared by all accounts (searched over 14 days), else the first account's (`shared: false`).
- **Calendar.** `calendar.window` covers up to 93 days and returns saved posts without a job and
  program posts without a job; it generates nothing.
- **Reschedule.** `campaigns.reschedule` moves queued targets that nothing has been sent to yet,
  in one transaction, at the reviewed revision. An existing approval is carried over only when it
  matched the previous content exactly; otherwise the moved post is not approved. Program posts
  that are not yet queued move with `programs.reschedule`; queued program posts cannot be moved.
  Publishing plans keep control of their own times. A Facebook native publish time must stay
  valid for the new send time.
- **Uploaded media.** The public address of an uploaded Instagram or Threads file exists only
  on the dispatched request, never on the stored post or job, and expires after eight days.
- **Adapt.** `campaigns.adapt` returns text per account or a reason. It needs the project's draft
  grant, respects the AI stop and each platform's limit, and never saves or sends.
- **First comment.** A variant's `firstComment` is part of the approved content. After the post
  succeeds, one comment job is queued in the same transaction as the outcome. It needs the
  project's publish and comment grants and rechecks approval, pause, stops and suppression at
  dispatch. A post that AI published alone needs the `comment` autonomy level `autonomous`,
  otherwise the comment waits for approval.
- **Follow-up rules.** A rule (metric, threshold, window of 1 to 30 days, comment or repost) is
  saved disabled. Enabling needs `confirm: "ENABLE_AUTOMATIC_FOLLOW_UPS"` and the reviewed
  `updatedAt`; any change disables it. It fires once per post, at most three times a day, only
  while sending is on and no stop is set, and rereads a metric older than an hour. Reposts exist
  for X (paid API), Threads and Bluesky.
- **Feeds.** HTTPS on the standard port, public addresses only, 2 MiB and 15 seconds. Checked
  about every 30 minutes with backoff to a day; at most 5 drafts per check, for items published
  after the feed was saved. A feed only creates drafts (`template` or `ai` text) and pauses when
  its project or an account's draft grant is gone. An item whose draft fails three times is
  skipped.
- **Metrics.** For official API connections, one sample at 1 h, 6 h, 1, 3, 7, 14 and 30 days,
  within daily read limits per account. Samples are kept 400 days. `metrics.bestTimes` needs 20
  measured posts. X reads require the paid API choice.
- **Preview links.** `GET /social/preview/<token>` is an unauthenticated page with its media and,
  when allowed, `POST .../feedback`. The token is returned once and only its hash is stored; the
  page is a snapshot of one revision. Links last 1 to 720 hours (default 168), at most 20 open
  per post and 100 replies per link, with rate limits and no scripts or external requests.
  Unknown, expired and revoked links answer alike. `previewLinks.create` refuses a `requestId`
  and returns `no_public_address` without `BYCODA_SOCIAL_PUBLIC_MEDIA_BASE_URL`. Feedback never
  approves or sends.
- **Clips.** `clips.create` takes an uploaded video (10 s to 2 h, up to 4 GiB) and options
  (1 to 10 clips, 10 to 180 s, `9:16`, `1:1` or `16:9`, captions, language, instructions). One job
  runs at a time, up to 10 wait and 50 finished jobs are kept. It needs FFmpeg on the Host with
  `libx264`, `aac` and, for captions, `ass`. Speech is recognized locally unless the owner's app
  names a cloud dictation engine; the transcript goes to the Social text model, else the parts
  with most speech are cut. Each clip stays under 64 MiB and lands in the media library. A Host
  restart fails unfinished jobs.
- **Automation events.** Project automations can start on `social.post_published` and
  `social.post_failed`, sent to each project of the post that may read the account, next to
  `social.message_received` and `social.comment_received`. For a post the platform schedules
  itself (Facebook or YouTube publish time), `social.post_published` fires when the post becomes
  public, not when the platform accepts it.
- **Paired devices.** They read and decide posts with the same actions (`calendar.window`,
  `campaigns.status`, `campaigns.preview`, `campaigns.reschedule`, approval, schedule, cancel and
  retry). A Host without `calendar.window` shows queued posts only.

## Project account requests

When a project's social work needs a platform account the project does not have, the AI calls the `accounts.request` tool (`projectId`, `platform`, optional `accountType`, `reason`, optional suggested name and username). The tool only asks the owner: it creates nothing on any platform and has no external effect, so it is not an autonomy action. The Host validates that the caller owns the project, that the platform has a browser route and a supported browser account type, and that the project has no connected account for the platform granted to it. An open request for the same project, platform and account type is returned instead of a duplicate. Records are stored as `account-request` rows in the audience store with status `pending`, `approved`, `dismissed` or `fulfilled`.

The owner-only methods `accounts.requests.list`, `accounts.requests.approve` and `accounts.requests.dismiss` are never tools. `approve` takes `id`, `mode` (`create` or `signin`) and an optional `name`. It creates the browser account through `accounts.create`, grants the requesting project `read` and `draft`, records the `accountId` and returns it; Overview then opens the existing signup window (`create`) or starts the existing browser sign-in (`signin`). Approval grants no send authority. A request becomes `fulfilled` when `accounts.requests.list` finds its account connected.

## Owner notifications

Items that wait for the owner reach the owner through the existing notification model, whether or not the Social screen is open. Four kinds: a new pending project account request, a job or account in NEEDS_HUMAN, a connected, unpaused account that needs a new sign-in, and unread feedback on a shared preview link (`previewLinks.unread`; opening the post's share dialog marks it read). A sign-in is signalled by `expiresAt <= now`, which the Host sets when a poll or send fails with an expired session; API accounts count only 15 minutes after the expiry, so the Host's due-refresh sweep has had its chance, and browser accounts count at once. The item id carries the expiry value, so a later expiry notifies again and a reconnect clears the item.

**Desktop.** The lead workspace window reads `accounts.requests.list`, `browser.needsHuman.list` and the accounts snapshot from the Social authority Host (this computer when none is set) about once a minute, announces each item id once and remembers announced ids on this computer (`bycoda.notifications.social.announced.v1`, newest 300), so a poll or a restart never repeats one. An announcement follows the "Needs your input" event setting, the master switch, the per-project "Agent approvals and questions" mute and the unfocused-window rule: it adds a Notifications history entry (muted projects excepted), sends one desktop banner per poll (a summary when several are new) and adds to the taskbar and Dock count while the item waits. A waiting browser task or an account belongs to every project it is granted to; it is muted only when all of them are muted. A locked project is logged with the masked wording and never bannered or counted. Clicking opens Social on Overview, or on Accounts focused on that account for a sign-in.

**Privacy.** Text names the platform and the reason only, never the project, the account name or the AI's request text. A feedback notice also quotes the shortened reply, written by the visitor, after the app's own wording.

**Not covered.** Signup workflows awaiting the owner and Telegram (its delivery sends only Assistant notifications through a Native-authorized effect). Real OS delivery is not verified by automated tests.

## Session tools

AI tools are the registry actions marked for AI use. The MCP tool names use underscores
(`social_accounts_list`); the CLI and RPC keep dots. The list is the single source of truth
in the Social tool registry. Tools call the same Host operations as the UI, so every gate
applies to them.

```text
policy.get            accounts.list           accounts.request       capabilities.get
campaigns.create      campaigns.preview       campaigns.schedule     campaigns.status
inbox.list            inbox.unified           inbox.setStatus        inbox.timeline
inbox.replyOptions    thread.read             replies.draft          replies.send
drafts.read           drafts.update
contacts.upsert       contacts.search         segments.create
people.list           people.get              people.update         people.merge
people.matchSuggestions people.score
lists.list            lists.save              lists.delete           lists.addMembers
lists.removeMembers   audience.collect
captureRules.list     captureRules.save       captureRules.setEnabled captureRules.delete
sequences.list        sequences.save          sequences.start        sequences.pause
sequences.stats       enrollments.list        email.send             suppressions.add
messages.draft        messages.send           comments.draft         comments.send
automations.create    automations.pause       jobs.status            jobs.cancel
programs.list         programs.configure      programs.status        programs.generate
programs.preview-schedule
autonomy.get          ai.actions.list         ai.actions.undo        ai.stop
ai.summary            ai.report
browser.needsHuman.list browser.recipeSuggestions.list
slots.list            slots.next              sets.list              signatures.list
library.list          feeds.list              metrics.history        metrics.bestTimes
calendar.window       clips.list              clips.get              pinterest.boards.list
accounts.directory    owner.operations        owner.read             owner.run
```

Platform tools (YouTube, TikTok, Snapchat, LinkedIn, Facebook, Instagram and X) are listed in
their sections above and in `src/features/social/model/socialTools.ts`.

Main jobs and their actions. "Asks" means that the owner answers one `owner.run` question, unless
the account's level already lets AI act by itself:

| Job                       | Actions                                                                                                | Owner                                                                             |
| ------------------------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| Connection status         | `accounts.directory`, `accounts.list`, `capabilities.get`, `browser.needsHuman.list`, `ai.summary`     | Signs in                                                                          |
| Plan and schedule a post  | `slots.next`, `campaigns.create`, `campaigns.preview`, `campaigns.schedule`                            | Asks: `campaigns.approveReviewed`, `campaigns.scheduleReviewed`                   |
| Repeat a post             | `programs.configure`, `programs.generate`, `.status`                                                   | Asks: `programs.activate`                                                         |
| Answer                    | `inbox.unified`, `thread.read`, `replies.draft`, `replies.send`                                        | Asks: `drafts.approve`                                                            |
| Reply rule                | `automations.create`, `automations.pause`; `owner.read` `automations.list`                             | Asks: `automations.activate`, `.update`, `.delete`                                |
| Collect people            | `lists.save`, `audience.collect`, `captureRules.save`, `.setEnabled`, `.delete`                        | Level `audience` at `autonomous`; no one-time approval exists                     |
| Message series            | `sequences.save`, `sequences.start`, `sequences.pause`, `sequences.stats`                              | Levels `outreach` and the step's channel at `autonomous`; `sequences.delete` asks |
| Feeds and follow-up rules | `feeds.list`; follow-up rules cannot be listed by an agent                                             | Asks: `feeds.save`, `boosts.save`, `boosts.setEnabled`                            |
| Results                   | `jobs.status`, `campaigns.status`, `metrics.history`, `metrics.bestTimes`, the platform insights tools | None                                                                              |

Rules for every tool:

- A tool cannot exceed the account's autonomy level, suppression, limits, working hours,
  the AI stop or the global stop. Tools read these facts; they do not hold authority.
- `accounts.request` only files an owner request; approving, dismissing and listing requests are owner-only.
- A tool cannot change owner-only state by itself. Owner-only operations, including
  `people.delete`, `people.export`, `audience.import`, `autonomy.set`, policy saves, program
  activation and browser workflow methods, are not tools. `owner.run` can propose most of them.
- Write tools take an optional `requestId`. Retrying with the same ID is safe. An ID does
  not grant send authority.
- Every AI action is written to the AI actions log with its actor, account, status and an
  undo when one exists. `ai.actions.list` reads the log. `ai.actions.undo` reverts an undoable
  action.
- `ai.stop` is available to any principal. `ai.resume` is owner-only.
- Rules and series carry a `version`. `automations.*`, `captureRules.*` and `sequences.*` writes on
  the Host accept an optional `expectedVersion` and refuse a record that changed since. `owner.run`
  adds it from the record the owner reviewed for `automations.activate`, `.update`, `.delete` and
  `sequences.delete`. The direct tools do not take it.
- These have no agent path: `sequences.resume`, `accounts.changeAccess` (use `accounts.grants` and
  `autonomy.set` in one `owner.run`), `jobs.forDraft`, `comments.destination` and the
  `retryApprovedAt` field of `replies.send`.
- `owner.run` takes 1 to 10 owner operations (`owner.operations` lists them): project links and
  permissions, autonomy, sending, reply and follow-up rules, program activation, approvals and
  platform changes that wait for review. The owner answers one dialog in the app that shows the
  exact input, the stored records and the account and project names. No session mode, standing
  consent or autonomy level answers it. The Host reads the records again after the answer and
  refuses if they changed, runs the operations in order, stops at the first failure and keeps a
  receipt per operation. `$1.id` in a later input stands for the ID that operation 1 returned.
- `accounts.directory` lists every account and project with their links, so accounts can be
  matched with projects from a conversation. `owner.read` returns lists that wait for the owner,
  for an account linked to the caller's project or shared with the Assistant.
- Files are named by their full path on the Host computer; the dialog shows the resolved file.
  `library.addFile` copies an image, video or PDF into the media library, checked by content.
  `audience.importFile` reads a CSV, XLSX or JSON file. `people.exportFile` writes a new JSON
  file, never replaces one, and returns only the count, not the people. Network paths are refused.
- `$1.uploadId` stands for the upload that operation 1 returned, for example in `clips.create`.
- `previewLinks.create` returns its address once. The stored receipt leaves it out.
- Sign-in, credentials and captchas are not available through `owner.run`.
- These four tools also work in the global Assistant Room, without an account or a project.
- The editor's **Write with AI** uses `ai.command`. Its plans cannot use the `owner.*` tools, and a step that
  needs approval runs only after owner approval.

The native and headless backends provide a memory-only session credential to the agent
process. The renderer receives executable metadata only. Running processes must restart
to receive newly connected authority. Run `social --help` for actions, or
`social <action> --input -` with JSON on stdin. The CLI does not accept actor, provider or
token claims in its JSON.

## Project access and authority

Account grants control reading, drafting, publishing, replies, outbound messages and
comments for each project. A session's project and provider come from the host session
registry, never from tool JSON. Private threads from another project cannot be read or
sent to. Unmatched conversations stay in owner review until assigned or reviewed.

Assistant access to an account is denied by default. The owner grants read and, separately,
draft access. Revoking or changing the grant invalidates existing access. Personal drafts use
no project facts and never authorize a send.

Pair hosts with the Connections workflow. Choose one central host for the account's
execution. Selecting a central authority suspends the source host's execution and polling.
Peer chains are rejected. The authority checks the source identity on calls and again before
queued sends. Connecting the same account independently on unrelated hosts does not create a
shared queue.

## Delivery, retries and uncertain outcomes

The Host owns the durable queue. Jobs survive closing the UI or the session. They do not run
while the host is offline.

Before each dispatch, the Host rechecks the connected account, executor, project grants,
approval, suppression, autonomy, limits and the AI and global stops. Recipes verify the
signed-in actor and exact target, then mark the submission boundary. Any failure after that
boundary becomes an uncertain outcome for review.

- A timeout, crash or uncertain platform response goes to review and is never resent
  blindly. Accepted TikTok publish IDs and YouTube video IDs resume read-only status checks
  for that exact resource.
- Only explicitly failed jobs can be retried. Accepted-ID state is kept, so a retry cannot
  create a second accepted post.
- Rate-limited jobs use Retry-After or reset headers. The owner decided that after
  eight attempts or 72 hours a job moves to review, never to automatic resend. Confirm the
  implemented cap in the Host queue before relying on it.
- Per-target results keep the error state, actual visibility and publication URL when the
  platform returns them.
- WhatsApp and Telegram receipts are separate from queue acceptance. A successful send
  records accepted. Later receipts update delivery state only when they match the account,
  message ID and recipient.

For bounded history, `jobs.status` and `campaigns.status` accept `page: true`, an optional
zero-based `offset` and a `limit` from 1 to 100. The response includes `jobs` and
`page: { offset, limit, total, nextOffset? }`. Legacy array responses fail rather than
truncate when more than 1,000 jobs match. Settled jobs older than the active window move to
readable cold storage in bounded batches, and full records remain available through
exact-ID reads. `jobs.archive-status` reports the counts. Archival is not deletion.

## Open questions

These points are known to differ between owner decisions, source and platform reality.
They are not verified as fixed.

- **Owner-run autonomous plan steps.** The owner principal never takes the autonomy path. A
  plan step that is autonomous and run by the owner is refused. The owner must choose how
  such steps are authorized.
- **Legacy consent gate.** The owner decided consent is informational only. Outreach
  actions do not check consent. The older eligibility check in the Host core has not been
  confirmed removed in every path.
- **Bot token storage (Telegram).** The token module is vault-first. The dispatcher still
  reads the host environment value.
- **Token refresh coverage.** Facebook Page tokens are renewed by the Host's due-refresh
  sweep through `fb_exchange_token`; it is not verified live that Meta returns a long-lived
  Page token there, and a failed renewal asks the owner to reconnect. LinkedIn and Reddit
  refresh are scheduled.
- **Session-agent and AI program activation.** The autonomous program dispatch path is in
  source. End-to-end use with an autonomous account is not verified.
- **Publishing workflow.** Threads, Bluesky, Pinterest, first comments, follow-up rules, stored
  metrics, feeds, preview links and clips were not tried against live accounts or a real public
  address. Threads and Pinterest also need app review before other accounts can use them.
- **Metric sampling window.** It counts from dispatch, so a post the platform held longer than a
  week loses its last checkpoints.

## Verification status

This document describes source contracts and mocked tests. It was written from source
reading. No live platform account, real publication, real email send, real browser login or
live captcha page was checked. Installed host builds need the shared
[local update workflow](../local-update.md). Real acceptance for each platform, each driver
and each delivery path stays separate from source checks. Scheduling a job, activating a
plan or connecting an account is not evidence that it was sent.

## Facebook Page API additions

The managed Page adapter also accepts ordinary MP4 video and photo or video Stories.
Feed and video variants can carry `scheduledPublishAt` as epoch milliseconds. The Host
accepts times 10 minutes to 75 days after dispatch, inside Meta's documented Feed
window. The campaign approval covers the destination, media and native schedule.
Reconciliation checks the exact provider ID after an accepted upload. An unknown
submission goes to review and never falls back to browser publishing.

Page details read `followers_count` and `fan_count` separately. Meta may return the
follower count as `fan_count` for a New Page Experience Page. Mentions use the
Page's `tagged` edge. Page insights read `page_media_view` and
`page_total_media_view_unique`. Post views use `post_media_view` after removal of
`post_impressions_unique`. A missing metric is unavailable, while a returned zero
is a measured value. Earnings are provider estimates and the earnings breakdown
excludes bonuses.

The session catalog exposes Page reads, posts, mentions, insights, Graph earnings estimates and Live reads. Private
Messenger replies and Live comment replies prepare drafts which use the normal
`replies.send` path. Private replies address one verified comment, match its author,
expire after seven days and run through message suppression before submission.

The owner confirms Page updates, post edit/delete, comment moderation and Live management.
Sessions can file these exact changes with `facebook.management.request`. A request has no
platform effect until the owner reviews it in the Page account. Approval rechecks the original
project grant and Page identity and calls the existing owner operation.
The saved browser Page actor handles name and username when the corresponding official Page
update is unavailable. Browser registration can prefill supported Page fields and
hands verification and agreements to the owner. The Facebook reconnect flow uses
the Page OAuth selection and checks the Page identity before retaining a token.

Facebook browser replies require the exact post and parent comment. Messenger
uses an existing conversation with the verified participants and thread ID.
The Host checks the destination again immediately before submitting either send.

A browser-connected Page owner can delete an exact post from **Accounts**
by providing its direct Facebook permalink. The Host checks the current Page actor,
the post's author, and the owner's action approval before the final click. The
operation needs a deletion acknowledgement and an unavailable view on the same
permalink. An uncertain result stays held across Host restarts. The browser action
is for the verified Page and does not run as a personal profile or as an API fallback.

### Facebook profile files and chat execution

Recognized personal profile editors run in the selected owner's browser. Name requests
use Accounts Center. The profile flow handles the intro, website links, work and
education, places lived, profile pictures and cover photos. It checks the selected
actor before changing fields and stops for Facebook authentication or verification.
Owner-confirmed local files on OAuth Pages go through the unpublished Page Photos edge
and the Page profile-picture or cover operation. The Page token needs content creation
access along with profile editing permissions. Browser accounts apply local photos
through the verified profile controls.

For Page post edits and reversible comment moderation, `facebook.management.execute`
can apply the exact `facebook.management.request` ID. The originating project needs
the corresponding grant. The account must permit autonomous execution, or the owner
must choose **Approve for chat** with the action set to **Approve**. The Host checks
the policy version, work hours, limits, stops and applicable suppression before the
write. The owner applies Page administration, deletion and Live controls. Requests
held for review retain their receipt after a restart.

The Live Video API also requires Meta approval and Page eligibility. Bycoda retains the
current broadcast receipt and places encoder credentials in the Host vault. The owner
encoder endpoint bypasses Social tool results, audit payloads and request receipts.
Business Suite monetization is read-only for the verified browser Page and excludes tax
and payout settings.

Unsolicited messages are unavailable. Meta removed the general Facebook Groups API
and its publishing and member-info scopes on April 22, 2024.
[Page Insights](https://developers.facebook.com/docs/graph-api/reference/insights/)
[Messenger private replies](https://developers.facebook.com/docs/messenger-platform/discovery/private-replies/)
[Live Video](https://developers.facebook.com/docs/graph-api/reference/page/live_videos/)
[Graph API 19 changelog](https://developers.facebook.com/docs/graph-api/changelog/version19.0/)
