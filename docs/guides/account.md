# bycoda account

A bycoda account is optional and free. bycoda works the same without one: your sessions,
projects, drafts and settings stay on your computer either way, and nothing asks you to
sign in.

An account adds three things: a list of your devices, your active time across all of them,
and a notification center that decides what reaches which device.

## Sign in and out

On a first launch, the setup dialog opens with an optional Account step: sign in, or choose
**Continue as guest**. It is shown once; you can always sign in later from Settings → Account.

Choose **Sign in with browser** on the Account page. bycoda opens your default browser on
the sign-in page; pick Google, Facebook, Apple, GitHub or an emailed code. When the browser
says you are signed in, return to bycoda. Sign-in finishes within five minutes; press
**Cancel** to stop waiting.
If bycoda cannot open the browser, it ends that attempt and shows the error. You can retry from the same screen.

- Your sign-in secret is kept in the system credential store (Windows Credential Manager,
  macOS Keychain or the Linux Secret Service), never in a file.
- **Sign out** removes the secret from this computer. Your local data is not touched.
- If your session ends (for example you signed this computer out from another device),
  bycoda says so and returns to the signed-out state.
- Offline, bycoda shows the account details it last confirmed for up to seven days. A connection that stops answering is treated the same way after 15 seconds, so sign-in and sync never wait forever.

## The account center

The account entry sits at the top of the Settings list: your avatar and name, or **Sign in**
when you use bycoda as a guest. Signed in, the Account page shows your picture, name, e-mail and plan
with **Sign out** at the top. The tabs are **Account**, **Active time**, **Notifications**,
**Privacy & data** and **Support**. Open **Account** for your profile, security and devices.
Details saved earlier refresh on their own when the window gets focus or the network
returns. Membership details live under **Account → Profile**.

The **Daily summary** e-mail choice controls the daily digest. One **Delivery time** covers
every daily summary. Active time uses one overview with a device-scope selector, rather than
repeating the same account totals and seven-day chart.
Signed out, you see the sign-in panel, local activity and a **Contact by e-mail** link.

## Profile

Your display name (click it to change it), e-mail, plan and membership date, and the time zone
the account uses for daily summaries and active-time days. When it differs from this computer,
**Use …** switches it to this computer's zone.

## My devices

Every computer and phone signed in to your account. This computer is marked. Rename a device
by clicking its name. **Sign out** next to another device removes it from your account; it is signed
out the next time it connects. **Remove this computer** does the same for the computer you are on
and signs it out at once. **Sign out** at the top of the page keeps the computer registered.

### Let signed-in devices find this computer

In **Settings → Devices & sharing → Access → Private to your devices**, **Let my signed-in devices find this computer**
(off by default) stores this computer's name, its Host environment id and its phone route
addresses (a private local-network address with its public key, and a Tailscale address with its public key; while a Host tunnel runs, also its public address, which your other computers pair over and which is flagged as public for phones only when you allow phones over the public internet) in
your account so your signed-in phones and computers can ask to connect. These are new stored data: route
hints only, never sessions, prompts, code or credentials. The entry is removed when you turn the
switch off or remove the device, and every connection still needs your approval on the computer
([details](mobile-connections.md)).

On the other desktop, sign in to the same account and open **Settings → Devices & sharing
→ Devices → Add device → Computer**. Choose **Add** next to this computer.
If you see a pairing code, compare it on both screens before choosing **Allow** here.

For a computer added over SSH, expand its routes to edit the SSH address or add, edit, or
remove the backup address. Host-discovered addresses can be enabled or disabled in the list.

Keep the computer's bycoda window visible when you request a connection. It checks again as soon
as it returns from being hidden or minimized. Pairing controls check every few seconds. A visible
idle window can take about a minute to discover a request.

## Activity on this computer

Sessions, agent run time, active time and cost for today or this week on this computer, with
charts and a table by project. It is local, needs no account and is also shown signed out. See
[Today](today.md).

## Active time on all devices

The time you actively used bycoda today, this week, this month and this year, summed across
all your devices, with the last seven days as bars. Active time never includes what you did.

The **Active time** and **Privacy & data** tabs retain their work when you switch account tabs. This includes summary results and the optional diagnostic note. An unsent support request also survives leaving Settings while the app stays open. Signing out clears this account screen state.

## Notifications

Settings → Notifications has one row per event with every channel that applies to it: desktop,
account feed, account push and email. Signed out, each event has a desktop choice only.
Deliveries that cannot be switched off, such as a sign-in from a new device, read **Required**.
Quiet hours skip optional account push and desktop alerts from the account during the hours you
set: they are dropped, not deferred until the hours end. Local alerts and email are unchanged.
The server's duplicate suppression resets when it
restarts, so a rare repeat notification after a restart is possible. Phone notifications show no project or
session names unless you turn on **Show details in phone notifications**.

While you use a computer that has Bycoda open, your phone gets no notification about finished,
failed or waiting conversations: the computer already tells you, also when Bycoda is in the
background. This applies to every computer connected to the one the conversation runs on. The
phone takes over again about two minutes after your last input, or when you lock the computer or
close Bycoda.

Changes apply immediately. **Saving…** remains visible until all queued notification changes finish; a failed save shows recovery feedback.

Below the settings, **News** lists recent announcements from bycoda. While you are signed in,
bycoda checks for announcements at start and every few hours (not while offline) and shows
unread ones as a small notice that never blocks your work. **Dismiss** hides one on this
computer for good; **Read more** opens its link in the browser. Guests see no announcements.

## Support

**Support** sends a request to the bycoda team: pick a category, write a subject and a message.
Nothing from your sessions, code, logs or file paths is attached, so describe the problem in
your own words and never paste passwords or tokens. After sending you see a reference number to
quote later. If sending fails or you hit the rate limit, your text stays in the form. **Contact
by e-mail** opens your mail app to info@bycoda.codes; it is the only support entry without an
account.

## Send feedback

**Send feedback** (the account menu, Settings > Help and About > Setup and help, and the
Account Support tab) opens a short form: pick a kind (idea, problem, praise, other), write a
message of up to 2000 characters and optionally rate bycoda from 1 to 5. It works signed in
(the feedback is linked to your account) and as a guest (it is stored with no user, device
or install id). Tick **Include app version and system** to add the app version, platform,
OS version and release channel; it is off by default and nothing else is ever attached. If
sending fails or you hit the rate limit, your text stays in the form; after sending you see a
reference number. **Attach diagnostic logs** (ticked by default only when you chose automatic
sharing, see Diagnostic logs below) uploads redacted logs linked to the feedback after it was
received; if only the logs fail, the thank-you screen says so. In builds without the account platform the dialog offers **Open an issue
on GitHub** and the e-mail link instead.

## Security

- **Sign-in**: your e-mail and the methods you sign in with (Google, GitHub, Apple, Facebook or
  an e-mail code). Password and two-step verification belong to the sign-in provider; when the
  build has an account portal, **Open account page** opens them in the browser.
- **Sessions**: how many devices are signed in, **Review devices**, and **Sign out others**,
  which keeps this computer signed in.
- **Recent activity**: sign-ins, new and signed-out devices, deactivation, export and deletion
  requests of the last 90 days, with device, app and country. IP addresses are never kept.

## Privacy and data

Shows, one row per category, what bycoda stores about your account (profile, devices, phone
route hints if you turned on phone connect, active-time days, notification items, support
requests) and how long it is kept, and never your sessions, prompts, code or file names.
**Request export** prepares a JSON copy of your account in the background; when it is ready,
**Save file** downloads it. Data sharing choices apply to this computer and are not listed here;
**Manage data sharing** opens them.

In **Settings → Privacy and security**, choose **Do not send**, **Ask every time** or **Send every time** for each sharing category. **Send every time** sends without a notice beforehand; only **Ask every time** asks for approval. Active time uses **Ask daily** by default. Choosing **Do not send** keeps new active-time records on the local Host. Previous uploads remain in the account.

Previously enabled anonymous statistics and token totals ask for approval until you explicitly choose **Send every time**.
Anonymous statistics asks once across open windows. Skipping a day's review
keeps that day's signal unsent and leaves the next day's choice available.

Open **Details** in the lower-left notice to see the destination. Expand a file to read its full contents. In every category, **Send once** sends only the reviewed data and **Always send** saves **Send every time** for that category. For active time, **Send once** sends the reviewed data and pauses further requests until local midnight. **Send for today** lets active time sync for this account on this computer until local midnight. **Always send** saves **Send every time** and lets future active-time transfers sync automatically. Under **More options**, **Not today** skips this transfer and waits until midnight. Dismissing the pending notice has the same effect. **Settings → Privacy and security** shows when an active-time grant or pause is active until midnight for the signed-in account and lets you reset today's choice. **Never send** disables active-time sharing until you change the preference in **Settings → Privacy and security**.

Open **Settings → Privacy and security → Data sharing history** to see recent successful transfers from this computer. The dialog shows the category, time and destination, with one active-time entry per account per day. The latest 30 entries stay on this computer. Files from the five most recent entries are available in the sending window during the session. Account-linked entries are visible with that account signed in.

**Share anonymous usage statistics** is off by default and needs no account. bycoda asks
once in first-run setup or in a small non-blocking notice for existing installations.
Statistics stay off until you opt in. Setup and Settings show the same saved sharing mode. Saying yes in the small notice saves **Send every time**. When on, bycoda sends at most once a day a random install id, the
app version, operating system, release channel and date, and nothing else. Without an account
the same switch is in Settings → Privacy and security. Turning it off stops sending immediately.

**Share anonymous token totals** has its own control in Settings → Privacy and security and Account →
Privacy & data. It starts off. When enabled, desktop sends completed UTC days of measured
Bycoda turn usage since you enabled it, with a random installation ID. The service receives
only dates, token totals, estimated API-equivalent USD and counts of priced and unpriced
turns. It keeps the daily reports for 400 days. The estimate uses known rates and omits
unpriced turns. Turning the switch off stops future reports. Desktop can catch up on up to
seven days after an outage.

### Diagnostic logs

**Share diagnostic logs** defaults to **Ask every time**. Setup and Settings show the same choice. Bycoda uses error logs only to understand problems and improve the app.
Logs are the app, Host and interface logs of this computer. They are redacted here before
they leave it (secrets, tokens, e-mail addresses and your user name are removed) and again on
the server, never include your conversations, prompts or code, and are kept 90 days.

- After an unexpected close, the notice opens the exact redacted log and report details. **Do not send** discards the pending report.
- In automatic mode bycoda also sends a report at most once every seven days.
- Logs of connected remote computers (their bycoda Host) are included, redacted the same way.
- **Send logs now** prepares a report for one transfer, with an optional note that is redacted before upload.
- Signed in, reports are linked to your account; as a guest they carry no user, device or
  install id. Without the account platform nothing can be sent.

## Account status

- **Deactivate account** keeps all your data, signs every device out and silences
  notifications. You can add an optional reason. A deactivated account shows only the
  **Account** and **Privacy & data** tabs. Under **Privacy & data**, **Reactivate account** restores it and this computer
  registers again.
- **Delete account…** asks for confirmation and schedules the deletion with a 14-day grace
  period. Until then the page shows the date and **Keep my account** undoes it; afterwards your
  account data is removed. Sessions, projects and files on your computers are never touched.

bycoda never sends session content, prompts, code, file paths or project names to the
account service.

## Configure a build

No account service address is built into the source. A build that sets none of the variables
below has no account: the account screen and menu stay hidden and the app runs as a guest.
Forks therefore build without the maintainer's sign-in service, and can point at their own.

| Variable                                                                                                         | Purpose                                                                                                                               |
| ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `BYCODA_CLERK_ISSUER`, `BYCODA_CLERK_CLIENT_ID`, `BYCODA_ACCOUNT_API_URL`                                        | Default Clerk OIDC production issuer, public client id and account API origin                                                         |
| `BYCODA_STAGING_CLERK_ISSUER`, `BYCODA_STAGING_CLERK_CLIENT_ID`, `BYCODA_STAGING_ACCOUNT_API_URL`                | The same for Clerk staging                                                                                                            |
| `BYCODA_ACCOUNT_AUTH_PROVIDER`, `BYCODA_SUPABASE_URL`, `BYCODA_SUPABASE_PUBLISHABLE_KEY`                         | Opt-in Bycoda product Supabase GoTrue (`supabase`), bare HTTPS gateway origin (without `/auth/v1`), and `sb_publishable_*` public key |
| `BYCODA_STAGING_ACCOUNT_AUTH_PROVIDER`, `BYCODA_STAGING_SUPABASE_URL`, `BYCODA_STAGING_SUPABASE_PUBLISHABLE_KEY` | The same for opt-in Supabase staging (production may remain on Clerk in the same build)                                               |
| `BYCODA_ACCOUNT_ENV`                                                                                             | `production` (default) or `staging`; the one selector a release build also reads at run time                                          |
| `VITE_BYCODA_ACCOUNT_PORTAL_URL`                                                                                 | Account web portal origin for the security, export and delete links; the links are hidden when unset                                  |

Set them as environment variables when you build (`.env.example` lists them; cargo does not
read dotenv files, so export them in the shell). All values are public. Clerk remains the
default when no Supabase variables are set; mixing Clerk and Supabase variables for the same
environment, passing an unknown provider, using a non-`sb_publishable_` key, or adding a
path/wildcard/loopback origin to a release Supabase build fails closed (`not_configured`).
Release builds ignore run-time endpoint overrides; debug builds accept the same variable names
at run time. In this repository's release workflow (`.github/workflows/desktop-package.yml`) they
come from GitHub repository variables of the same names, and `scripts/release/account-build-auth.mjs`
(along with `scripts/local-update/local_update.py` and the platform release scripts) fails fast
before compiling if an environment mixes Clerk and Supabase settings, selects an unknown provider,
omits a required variable, or supplies a non-publishable key or invalid release origin.
Content-Security-Policy hosts in `src-tauri/tauri.conf.json` are static: a fork with its own API
origin adds it to `connect-src`.

### Opt-in Bycoda Supabase Auth (`/auth/v1`) and cloud prerequisites

Opt-in desktop Supabase builds authenticate directly against the product-specific GoTrue
`/auth/v1` gateway using **Sign in with browser** (PKCE `S256` OAuth for **Google**, **Apple**,
or **GitHub** via `/auth/v1/authorize` and `/auth/v1/token?grant_type=pkce` over the exact fixed
loopback redirect `http://127.0.0.1:47219/auth/callback`, with no wildcard redirects, strict
host/path verification, implicit-token refusal, replay refusal, wrong-issuer refusal, and
cancellation), **E-mail code** (`/auth/v1/otp` + `/auth/v1/verify`), or **Password**
(`/auth/v1/token?grant_type=password`), renew tokens via `/auth/v1/token?grant_type=refresh_token`,
and sign out locally via `/auth/v1/logout?scope=local` with the public `apikey` header and no
HTTP redirects. BySDK's GoTrue `URI_ALLOW_LIST` for desktop Supabase OAuth must allowlist the
exact literal URI `http://127.0.0.1:47219/auth/callback` (no wildcards). Refresh tokens are
stored in the OS credential store under a provider-, product-, environment-, API-, and
issuer-scoped account key (`refresh-token:supabase:bycoda:<env>:<api>:<issuer>`), and renderer
cache and device IDs use a matching scoped local storage namespace so Clerk and Supabase
sessions never overwrite or leak into each other. Local Host pairing and Ed25519 device proofs
are untouched.

Each Supabase device registration belongs to one session. A fresh login registers a new
device binding. Token refresh within the same session preserves it. Requests to protected
device routes carry `X-Bycoda-Device`. A rejected registration clears the cached binding.

For cloud-managed Host access, sign in to the portal in a separate session and approve
the desktop on `/devices`. The same page can revoke that approval. Native sessions cannot
approve their own access or enter the staff console. Local Host pairing remains independent.

Before switching an environment, verify the issuer and identity mappings, the private
GoTrue admin endpoint, and the restricted PostgreSQL session bridge. With automatic
provisioning off, an unmapped identity receives `401`. Matching email addresses never
link accounts. See the cloud repository's `docs/runbooks/supabase-device-access.md`
and `docs/runbooks/supabase-lifecycle.md` for the deployment checks.
