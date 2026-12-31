# Usage budgets

Open **Settings > Usage & limits** for usage reports, provider quotas and local
budgets. This page sits in the Models group with Accounts and defaults. The usage summary
in the sidebar and existing provider-usage links open it directly.

**Overview** shows active time, provider shares and model totals. A saved summary can
appear while the Host refreshes its index. Charts start with the estimated cost, or with
tokens or time when nothing in the period has a price. Select **Estimated cost**,
**Total tokens** or **Agent time** to change
the comparison. **By provider** names each connected provider without usage in the period,
and says **No list price** or **Not reported** where a provider has no value for the
metric. Usage inside and outside bycoda counts once for Claude Code, Codex, Grok Build,
Antigravity, OpenCode, Pi and Oh My Pi; Cursor and Hermes keep no token counts on the
computer, so only their agent time in bycoda is known. Chart steps follow the period
length until you choose one. Cost estimates use built-in prices until the model
price list arrives. The information button explains coverage and missing prices.

With other machines saved under **Devices & sharing > Devices**, Usage also reads their
provider logs through each machine's Host and adds them to every figure. The **Machine**
menu next to the date range shows all machines, this computer or one machine, and
**Group by > Machine** splits charts per machine. Each machine's accounts are named
after the machine. Other machines cover at most their last 90 days, a machine that
does not answer is named in a warning and left out of the totals, and recorded
session time stays this computer's own.

Custom periods use the shared date/time range field. Select two calendar days or a
preset, adjust the Start or End hour/minute columns, then Apply. The end instant is
exclusive. Typing local `YYYY-MM-DDTHH:mm` endpoints remains available; invalid or
reversed endpoints cannot be applied. Escape or Cancel discards the draft.

**Projects** loads recorded sessions for the selected period and ranks projects by
the chosen metric. Hover a shortened CLI session name for its full ID. Expand **Show as table**
for sortable exact values and further drilldown. **Export CSV** downloads the current
filtered breakdown.

In **Time analysis**, hover or focus an hour to inspect its provider, model and
project breakdown. Clicking narrows the selected interval. A single day keeps the
same time-and-date columns as a full week. Measurement notes are available from
the information controls; missing prices and unavailable readings remain explicit.

**Limits** compares account quotas and keeps unfinished budget edits when switching tabs.
Enabled OpenCode and Pi installations can show their available quotas here. Pi uses
Anthropic and OpenAI Codex quotas, so those readings are not duplicated in history. Each row
keeps its account identity, observation time, available quota windows, reset times,
color menu and retry together. A failed refresh keeps the last known limits and
their original observation time visible. Bycoda waits longer between repeated
Claude quota failures. The provider's refresh button can still retry on demand.

Claude weekly-limit rejections mark the affected conversation as usage-limited.
Desktop alerts show **Usage limit reached** and retain the provider's error detail.
Transcript limit notices use a warning icon and a short title. Reset times and
recovery instructions remain visible; the complete provider response, including
HTTP status codes, is available under **Technical details**. Other failures retain
their error icon and readable message without coloring the whole message red.
Repeated copies of the same failure appear once per submitted attempt, including
older saved transcripts. Stored diagnostics remain unchanged. A quota rejection
does not offer **Retry**, even if an older record has no structured limit metadata.
Other failures keep the retry action without a second generic failure banner.
When Claude Code exits at a refused usage window before finishing the turn, the
conversation shows the same usage-limit notice instead of a crash. Other unexpected
exits name the exit code and Claude's last error lines.

**Settings > Chat > Limits > At usage limit, continue on**
decides what a conversation does when its provider stops it at a usage limit.
**Off** (the default) keeps the limit notice and waits. **Another account** keeps the
model and switches to the next signed-in account of the same provider whose quota
still reads fine. **Model order** switches to the first entry of the Host's model
order (Settings > Accounts and defaults > Automatic models > Models & order) that is not skipped and is not on the limited account. The
switch appears in the conversation and Continue is sent on the new target. When
nothing is available, the notice stays and **Resume at reset** still applies. The
conversation says why: no quota left, an empty model order, only accounts of the other
project type (**Work** or **Personal**), or a switch that failed.
**Resume at reset** also continues a chat whose tab is asleep. The limit notice stays
until the Host accepts the message. A message you are sending goes first, and automatic
resume waits for it. If the resume fails, for example because the chat's computer is not
connected, a notification says why. bycoda tries again after 1, 2, 5, 15, 30 and 60
minutes. Then it stops, and a notification that stays asks you to check the chat and
choose **Resume**. Automatic resume needs the chat's tab: a closed chat does not resume.

A reset time counts only for the limit, model and account it came from. If the provider
did not give one, bycoda looks it up for the limited account, but only for Claude and
Codex chats on this computer, with the same limited number of tries. Until the time is
known, nothing is sent. The limit notice says what to do, and after the second try a
notification does too: open the chat and choose **Try again** once the limit has reset.
Limits restored at launch are not switched. Conversations running through a Host use
the setting saved on that computer. Tasks, epics, crews, stewards, automations and
Assistant work keep their own limit handling and never switch through this setting.

The model picker, sidebar usage summary and Usage & limits use the same account
reading. If a refresh fails, the last measured percentage stays visible with its
age. A new account or a reading that has passed its reset may be unavailable
until the provider answers. Connected mobile clients use the same Host cache.
The summary sits at the bottom of the sidebar: each quota percentage as text, coloured
from 80% used, or one provider icon with a mark where the sidebar is narrow. A compact
rail shows the fullest provider only; with no sidebar on screen that icon joins the title
bar. Settings, search, Inbox, Notes, Servers and Automations views show no summary. Open
a provider for all quota windows
and reset times. **Refresh usage** sits beside the provider heading. If a
Codex conversation's account was removed, its usage card can read the
current default account. When a quota read fails, open **Details** for the
cause. A signed-out Claude or Codex account in Usage & limits has its own
sign-in action and refreshes its quota after sign-in.

Grok shows the signed-in Grok Build CLI's plan quota in this view and the sidebar
summary. The used/remaining preference applies to its provider-reported credit usage
percentage; the quota window and reset come from its current billing period.
Grok uses its single CLI login rather than Bycoda's isolated account profiles.
Missing credentials, unsupported CLI versions and failed reads remain explicit;
local token costs are not treated as plan quota. Reads do not start a conversation.

**Limit history** shows all filtered accounts together by default. Use the account
filter at the top of the page to focus one account and the window selector to compare
the same quota period. The date range sits in this panel, the only part of **Limits**
it changes. Colors identify accounts; percentages remain separate, never pooled.
The expandable table retains exact observations and account names. This computer's
Host records each quota reading it makes and keeps 90 days. The first time an updated app
opens, it moves the history an older app saved on this computer to the Host. When the
Host is older and keeps no history, the panel says so instead of showing an empty
history.

Usage detail tables scroll through all loaded records without numbered pages.
Sorting, drilldown and exact measurement availability remain available while the
table recycles offscreen rows.

Open **Settings > Usage & limits > Limits > Usage budgets** to create, edit or remove a budget.
Choose a project folder, a session or a workspace from the project rail. Multiple
matching rules apply together; each shows its own reading.

## Measurements

- **Token allocation:** enter a capacity and an allocation percentage. A capacity
  of 1,000,000 with 25% allocates 250,000 tokens. Input, output and cache tokens
  count toward the allocation. Choose all time, rolling seven days or rolling
  five hours. These rolling periods are independent of provider reset schedules.
- **Provider account threshold (%):** choose an account, a weekly or five-hour
  window, and a percentage threshold. For example, 75% reports the rule as reached
  when the selected account is at least 75% consumed. This measures the
  whole account; it does not attribute its consumption to the selected scope or
  reserve part of the provider's allowance. Only turns using that account count
  toward its threshold rule.

Rolling project, workspace and machine budgets use local Host usage summaries across
providers. All-time and legacy reads rely on Claude Code and Codex logs. When those
logs cannot cover other providers in the selected scope, usage is unknown.
Reports have 15-minute buckets and include the oldest intersecting
bucket conservatively. Session readings use complete, provider-reported turn
metrics. Missing metrics, unsupported providers and partial history are unknown,
not zero. Rewinding or deleting history can remove session metrics; these budgets
are not an immutable billing ledger. Codex cached input is counted once.

## Actions and availability

**Monitor only** shows the allocation, usage and status. **Block new turns** stops a
message from this window when its usage is known to be over the limit, and keeps the
text in the composer. When usage cannot be verified, or the check takes longer than
three seconds, the message is sent with a warning instead. Steering a running turn and
messages a Host sends from a saved queue on its own are not checked; the Host cannot
see these rules.

The desktop refreshes budget readings every minute while this page is open and
when Usage is refreshed. Expired or unavailable provider windows are unknown.

Rules persist in this desktop's settings and update across its windows. They are
not shared with other machines, and they are separate from Host task budgets.
Readings are not a strict in-flight token ceiling or capacity reservation. Group
locks conceal the associated budget names, targets and readings.
