# Pull request tracking

Bycoda follows a GitHub pull request and its checks next to the session that works on
it. The Host of the project reads GitHub once per pull request and shares that read with
the desktop panel, the session list, remote clients and agent watches.

If a check takes time, Bycoda can show the last result with **Out of date** while
the Host refreshes it in the background. Watches still require a fresh result
before they act.

## Requirements

- The project lives on github.com. GitLab and Azure DevOps pull requests keep their
  Inbox details with checks, without the watch and the Guide, Timeline and Code tabs
  described here.
- The GitHub CLI is signed in on the Host's computer: run `gh auth login` there. Bycoda
  installs a pinned GitHub CLI on first use when none is found, but never signs in for
  you. The Host asks `gh` for the token and keeps it in memory only.
- When GitHub limits requests, background refreshes pause until the limit resets and the
  panel says when to try again.

## Linking and watching

A session can have several linked pull requests. A link shows the pull request beside the
session; a watch also wakes the session when something happens.
You can resize or close the linked panel while the item loads.

- **You link** a pull request from the session's menu in the sidebar with **Link GitHub
  issue or PR**, by pasting or searching for it.
- **An agent links** one with `pullRequests.link`, or creates and links it with
  `pullRequests.create`.
- **An agent watches** one with `pullRequests.watch`. The Host then sends the session one
  message when checks fail, pass or finish, checks wait for approval or never start, the
  branch conflicts or falls behind, the pull request leaves the merge queue, someone
  comments or reviews, or the pull request is merged or closed. The agent's own merge or
  close sends nothing to its session. When you merge or close it here, a session watching
  until it merges gets the message; a session watching only its checks stops watching and
  shows a notice instead of starting a turn. An agent that merges, approves or closes a
  pull request asks for your approval first, unless its Full access settings allow it. See
  [Pull request tools](agent-tools.md#pull-request-tools).
- **You watch** a linked, open pull request with **Watch** in the header of the pull
  request panel beside the session, or with **Watch pull request #N** in the session's
  menu. Your watch wakes the session the same way and holds it until the checks finish.

While a watch holds the session, the composer shows **Waiting · Watching pull request
#N** with **Details** (opens the panel) and **Stop** (ends the watch at once, without a
confirmation; the link stays). A second line says what the session waits for: the checks
to finish, or the merge, with check results, reviews and comments waking the agent
sooner. With several watches, **Details** opens a list and the menu offers **Stop all**.
The session list and live agents rail show the session as **Waiting** instead of Done.

Each update arrives in the transcript as one compact row with an eye icon and a summary
such as `#1937: checks passed` or `#1938: failed · web-tests, lint`. Select it to open the
panel. The message the agent received stays collapsed behind the row.

## Where pull requests appear

- **Session list:** a session with a linked pull request shows a badge with its state
  and a checks glyph.
- **Transcript:** a pull request link shows a live chip with its state and checks
  summary (`22/22`, `2 failed`, or how many are running). In a project chat, a click on
  a link to one of the project's pull requests opens the panel beside the session;
  Ctrl-click (Cmd-click on macOS) or a middle click opens it on GitHub, as does **Open on
  GitHub** in the link's hover card.
- **Source Control:** the pull request section of the current branch shows its checks;
  the expand button opens the panel instead of the browser.
- **Notifications:** watch updates and finished review guides use the **Pull requests /
  Merge requests** notification category and its sound. The focused session gets no
  notification. Clicking a watch update opens its session with the pull request panel
  beside it; clicking a finished guide opens the panel on the Guide tab.

## The pull request panel

The panel opens beside the session or in Inbox. Its header shows `owner/repo #N` with a
link to GitHub, the title, author and last update, `base ← head`, the size of the
change, a copyable `gh pr checkout N` and the merge control. The merge control offers
the next step only: **Resolve conflicts**, **Ready for review**, **Merge**, **Enable
auto-merge** or **Merged**. Its menu lists the merge methods the repository allows, draft,
close or reopen and **Update branch**; a blocked merge says why. Merging checks that no
new commit arrived since you looked.

The checks pill at the end of the tab row reads `1 of 21 running`, `2 failed` or
`22/22`, or `1 cancelled` when checks were cancelled and none failed; selecting it shows the
checks.

**Review** in the header is available on every tab. It opens a form that sends **Comment**,
**Approve** or **Request changes** with your comments on lines; the button counts those
comments, and closing the form keeps your text.

- **Summary:** reviewers and labels (add or remove), the description, checks with their
  logs and annotations, and the conversation with a comment form.
- **Guide:** the review guide (below).
- **Timeline:** comments, reviews and commits with counters, **Newest first** or
  **Oldest first**.
- **Code:** the diff of **All commits** or one commit. Mark files **Viewed** (synced with
  GitHub; Shift-click marks a range); a file that changed after you viewed it shows
  **Changed**. Add review comments on lines; they are kept as a draft for the current
  head. A draft from before the last push offers **Re-apply** or **Discard**. **Review** in
  the header submits the draft.

## Review guides

A review guide is a reading tour of a pull request: a few stops in reading order, each
with a summary, code excerpts, notes, the decisions that need a maintainer and questions
for you. Turn guides on in **Settings > Services > GitHub**, where you also choose the
model and add project instructions, for every project or per project.

Select **Write guide** on the Guide tab. An agent on the Host reads a throwaway checkout
of the pull request head with Git hooks turned off and writes the guide; a large pull
request takes a few minutes, and you get a notice when it is ready. A guide written
before the latest push says so and offers **Rewrite**; the old guide stays readable until
the new one is ready. A question on a stop can be added to the session's chat.
