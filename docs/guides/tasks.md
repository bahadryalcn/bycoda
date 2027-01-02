# Tasks: progress and recovery

Start in **Workflows › Work items**. The shortcuts open the same editable work form.

- **New work** creates one task.
- **New epic** splits a goal into tasks. You can review the plan before work starts.
- **New automation** runs either kind of work on a schedule or after an event on a compatible Host.

The form previews the steps for plans and reviewed work. Use **Sprints** to group work by date
and **Crews** to manage teams that can carry out assignments. Both are optional.
Select **Needs you** to see pending decisions, including tasks inside plans and crew
runs. The regular list keeps these tasks grouped under their parent.

## Steps and files

In **Automations**, choose **Steps** to edit a sequence. Select a row to change
its instructions. **Add step** adds an agent task. **Add decision** pauses the
run for your answer. A blank step title uses the first line of its instructions
or question. Drag a handle or focus it and press Alt + Up or Down to reorder.
**Undo** restores the last removed step and its files while the editor stays open.

Attach images or files to a project task, epic, automation, steward or crew request.
In the desktop composer, use the file button, paste an image or drop files. Remove
a chip to exclude it before saving. The project Host keeps a copy for later runs.
A recipe step receives its own files together with the shared files, up to 20 in
total. Editing a schedule changes future runs. General automations without a
project cannot take files.

In project chat, attach the files and describe how the task, plan or repeat should
use them. The agent can include files from the current message. A recurring job
will reuse those files each time. With `/task` or Orchestrator, the attachments go
directly with the request.

## Work from a conversation

In a regular project chat, ask the agent to create a task, manage a plan, or schedule
work. For example, “Check for broken links every weekday at 09:00” can create a schedule
without a slash command. Include the timing or trigger and the intended outcome.
Questions about workflows and edits to a repository's CI configuration do not request
a new schedule. Existing permissions and plan approvals still apply.

On compatible Hosts, the chat shows the most recently updated linked item above the
messages. Select **+N** to see the others. Open a title for the full task, plan or
automation. A plan keeps its child tasks together. The strip stays hidden in chats
without linked work. Older automations without a recorded source chat remain available
under **Workflows › Automations**.

**Run now** starts one occurrence. **Stop run** targets the current occurrence.
**Pause** and **Resume** control future triggers. Stopping a running task moves it
to **Blocked**. Choose **Retry** to queue it again. Open the details when a plan
needs approval or a task needs instructions.

**Automations** shows schedules, recipes and the stewards that scan projects for
suggestions. The Automations shortcut, task links and automation notifications open
this tab. A saved repeat that runs on a project's Host shows its
schedule and recent runs; **Edit** opens it in the **New work** form, which keeps what each run
makes (a task or an epic) and whether its work is reviewed. Repeats on this computer, recipes and
General repeats keep the automation editor.

Open **AI assistant** from Automations or directly inside **New automation**.
Choose Project or General next to the model in the composer. Opening the
assistant leaves your automation draft intact.

List view scrolls through all loaded tasks without numbered pages. Bulk selection
and the open task remain selected while offscreen rows are recycled. Search and
project, sprint and status filters retain their own list position.

Work items and a selected sprint both offer List and Board views. The first visit uses
the list; the chosen view is retained. The list groups tasks under Needs you, Blocked,
Running, To do and Done. The counts above it filter the list when clicked; a count of
zero is hidden. Epic plans awaiting approval appear in **Needs you**, even before they have tasks.
Search, filters and the list/board switch sit together under the main Work actions.
While the board loads, placeholder rows hold its place; an empty board
offers **New work**, a filtered one **Reset**, and an unreadable one **Retry**.

An epic is a parent row (marked **Epic**) in the group of its own state: a plan waiting
for approval sits under Needs you. It shows its progress (for example "3/7 done") and
opens to its plan, approval and final review, then its tasks as indented rows with their
own actions. An epic is closed until you open it, except while it waits for you. On the
board an epic is a card in its state's column, with its tasks under **Details**.

Every task stays on Work items when it is planned into a sprint; its row names the sprint.
**Filter** narrows by server, project, status, sprint (**No sprint** lists work no sprint
holds), **Source** (Me, Assistant, Repeat, Crew, Steward), **Team** and epic. A task created
for a sprint it could not join says **Couldn't add to sprint** with the reason and **Retry**.
Empty board lanes show their headers and expand as drop targets during a drag.
Narrower work areas stack lanes with a status picker. Crew role instructions remain in the task detail and editor
rather than repeating as list and card previews.

Sprints groups active and planned work together and shows completed and archived sprints
in its history. Open a sprint to see its dates, project scope and focus. **Edit sprint**
appears beside the main action or under **More actions** in a narrow pane. Selecting a sprint opens
its scoped tasks, with its report (completed tasks and points, capacity and burndown)
under **Report**. Select **Open sprint** in a task's **Planning** section to go directly to
the sprint that holds it. A sprint's optional **Focus** says what it is for. The board refreshes on its own. Sprint capacity and project budgets
are optional; expand Capacity in the sprint editor to change them.
The selected sprint's progress can appear while historical reports are still loading.

Bulk actions show the number of eligible selected tasks before execution. An action
with no eligible tasks is disabled with a reason. Inactive crew assignments can be
deleted. Crew start, stop and retry actions follow the same Host rules as individual
task actions; accepting a Crew assignment still belongs to its coordinator. Active work, dependencies,
revisions and unmerged branches retain their Host protections. Successful deletions
leave the selection; failures remain available for Retry failed tasks. Identical
failure reasons share one explanation with the affected task names.

Work starts across projects and Hosts. Use **Filter** to focus on a project or machine.
During a brief interruption, the board keeps the loaded data and retries in the background.
For a sustained interruption or a failure that needs attention, the toolbar names the
affected machine, offers **Retry** for the selected scope, and keeps the original error
under **Technical details**.

Local project options can appear while other sources are still loading. Sprint data appears as soon as its planning Host answers; source history synchronization can continue afterward. Actions that require current history still wait for that synchronization. Repeated refresh ticks do not accumulate an unlimited queue.

## Creating a task

Click an illustrated shortcut to open its composer. Enter instructions and choose
the project, model, permissions and workspace in the same box. Switch between
**Task** and **Plan first** without losing the draft. Planning shows plan approval
and task concurrency. Choose **Now**, **Later** or **Repeat**. Choosing **Repeat**
shows the trigger. Saving a schedule opens it under **Automations** and clears the automation
filters. An unfinished automation draft stays open until you save or close it. **New epic**
beside **New work** opens the same form on **Plan first**. **Plan this** starts it with an
existing task's request and project.

Closing the form with Escape, the X or a click outside keeps what you typed until you quit
bycoda; **New work** opens it again. **Cancel** discards it.

Enter instructions or a title for a To do item. An empty title comes from the first line
of the instructions.
**More options** holds the time limit, check command, subagents, run budget, required
resources, **Run with** and reviewer. **Template** applies a saved setup or saves the
current one. When a choice would leave settings behind, the form names them above the
submit button. Switching back restores those settings.

A plan can cover up to eight projects on one machine. A check command and a repeating plan
each need one project. A task or plan created while a sprint is open joins it after the
planning Host syncs. Repeating work uses its trigger without a sprint assignment. **Edit**
on an epic shows its time limit, concurrent tasks, run budget and **Keep fixing until done**.

## Creating tasks

`/task <request>` in a chat creates a to-do task from your words exactly as typed, through the same
request the **New work** form sends;
no model rewrites them. The first line becomes the title, the task uses the chat's
agent and settings, and a notice in the transcript confirms it. If creation fails, the
draft stays in the composer. Agents, voice and Room, automations and stewards create
tasks through the same Host path, so a request delivered twice makes one task. The task
keeps your original request and the chat it came from.

## Model selection

Tasks, epics and stewards choose **Default**, **Any model** or **Fixed** for each model
role from the model chip. Default follows the role that matches where the work came from in
**Settings > Accounts and defaults > Automatic models** (board, chat, voice and Room use the task worker role;
an automation uses the automation role). A background automation chooses **Run with**, **Model**
and **Helpers** in its own rows. In a chat, **Use this session's model** is a fixed choice with
that session's model. Any model uses
**Any model, in order** or a named group (an ordered subset); Fixed keeps the selected model. **Manage models** opens
the shared model order and limits. Workers, reviewers and planners resolve when their
run starts; changing settings never switches an existing session. If every model
is skipped, pending work waits for eligibility. When a run starts the Host records how it chose
the executor, model, the entries skipped (with their reasons, such as a quota below its limit)
and the helper policy; the task keeps that record and a running session never changes when
settings change later. A fixed model is never replaced by another one. See [Models](models.md).

## Who runs it and helpers

**Agent** runs one agent. **Crew** runs a saved crew, which works in the project's shared folder and
reviews its own work and picks its own members' models. If the task also asks for isolation, a
working branch, a separate review, automatic merge, retries until done or a fixed model, the
Host refuses and names that option, and the form shows the reason beside the choice; nothing is
dropped silently. **Auto** keeps those options: the Host lists the project's crews that fit them
and, if any, asks the configured decision model once to choose between them and a single agent.
No fitting crew, no confident answer or an error means one agent, and the reason is recorded.
**Helpers** are subagents and the advisor: **Use settings** follows the task, account, provider
then global layers of Settings > Accounts and defaults > Defaults, **Off** runs the task alone and **Use** lets the task
choose helper models and an effort cap. A task may narrow, but never widen, the model list or the
effort cap the settings allow, whichever model it runs on. The worker, its reviewer and a crew's
coordinator and members follow the same helper policy.

A task's menu offers **Add to sprint** when a sprint can hold it. **Make it repeat** on a
finished task saves its request and run choices as a recipe under **Workflows › Automations**.

## Understanding progress

- **Queued** means the request is saved. Start requests scheduler admission; it does not promise that a worker has launched. Dependencies, concurrency and budgets still apply.
- **Running** means the worker is active. A lack of recent output is a diagnostic, not proof that the process stopped.
- **Verifying** means configured checks or review are running. Review findings remain attached to the attempt.
- **Completed with open findings** preserves unresolved findings for owner review. It does not mean checks passed, delivery was approved, or a release occurred.
- **Blocked** requires attention to the stated reason. Owner stops, permissions, credentials, budgets, unsafe preparation and repeated runtime failures remain real stops. These gates are not bypassed to make a board look successful.

Every stop and wait carries a reason code, and the card, notifications, the daily summary, Host notes and the assistant all show the same title, reason and next step. A blocked task shows why it stopped (stopped by you, host interrupted, budget reached, failed run, correction exhausted, preparation failed, permission needed, instructions needed, dependency cycle or stopped, crew unavailable, working copy changed, cleanup failed, restored, or could not be scheduled) and what you can do about it. A queued task shows why it has not started: waiting for model quota, a provider usage limit, the daily limit, crew capacity, an unfinished dependency or an assistant hold. When the dependency is itself blocked, the waiting card names that reason; when you stopped the dependency, the waiting task stops with "Dependency stopped" instead of waiting forever. A task saved before reasons were recorded shows "Reason not recorded".

Automatic correction is bounded. Repeating an unchanged failed check stops another identical repair cycle. A reviewer that omitted its final result may receive bounded follow-up requests in the same review session; the worker is not restarted just to obtain a verdict. External checks and exhausted correction retain their findings and owner approval requirements.

A review with acceptance criteria is bound to the working-copy contents it inspected. In a shared checkout it waits while another task's worker is still writing there. If the contents still change during the review, the stale verdict is discarded and the current contents are reviewed again, at most twice; a third change blocks the task with that reason.

An epic runs only the reviews its plan needs. A plan with one task skips the final epic review, because that task's own review already covered the whole job. When the planner marks a small, low-risk job as simple, its tasks run their configured checks without a separate reviewer. Neither rule adds a review you turned off.

An epic is a planned outcome split into tasks for owner approval. Existing saved records continue to work. For a native Codex `/goal`, open **Goal** in the conversation activity bar to see the full objective, usage and available actions.

Epic progress and budget totals reflect the Host scheduler's latest recorded state and can take a scheduler tick to catch up with task changes.

Open **Epic** beside the current work above the message input to see the provider's epic status, objective, reported token usage and elapsed time. **Pause** pauses an active epic. **Resume epic** continues a paused, blocked or limited epic. **Clear epic** removes it. These actions preserve the input draft and follow the conversation's messaging permissions. Wait for the current turn to finish before changing the epic. Current work and subagents can still be running while an epic is blocked. The panel shows when Codex has provided no reason for that state.

## One row per piece of work

The task list shows each independent piece of work once. The tasks an epic planned open under its row (on the board, from the card's **Details > Tasks**), and a crew's assignments open from the crew task's detail (**Assignments**); both show the work, model, status and reported cost, and each opens its own detail. Searching still finds them, and choosing an epic in the epic filter lists its tasks. An assignment whose crew task is not on the board stays a row. A task an automation created is the one record of that occurrence; the automation's history links to it. The task detail's **Run with** line says whether one agent or a crew ran it and which helpers were allowed, and its tooltip gives the reason the Host chose that.

The task detail lists the **Helpers** (subagents and advisors) its worker and reviewer started, with their model and the state the Host recorded; a helper has no result or cost of its own to show. When a helper failed, the task's card carries a small warning icon whose tooltip gives the helper's error. A task an automation started has **Open automation**, and a crew task has **Open crew run**, which open that automation or that run on the Crews page. The crew link appears for tasks this computer ran.

The same phase (pending, running, needs you, review, done, stopped, cancelled) and the same reason come from one place for tasks, epics, Room jobs, automation occurrences and the assistant's tracked work, so the card, the Room and a spoken or written status answer agree. Chat, dictation, reminders and a single question to a crew member are separate and never enter the list.

## Retry safely

In a task, epic or automation, only text you saved yourself can start a skill. Skill names in review findings, check output or an agent's text start nothing. Retrying a task's message in its chat starts no skills; retry the task from Work instead. Tasks and epics you made in the New task form before this version keep their skills. For other work saved before it, change its text and save it. Make an epic again.

Tasks open across all projects and servers. Use **Server** under **Filter** to narrow tasks, sprint projects and report totals; **All servers** restores the shared view. The sprint list includes records saved on each connected server and identifies their owning server. Opening a sprint keeps actions on that server, even when another server uses the same sprint ID. Unavailable servers keep their last known catalog with an error and disabled actions.

In the sprint form, project choices include server names. **Save on** (shown when more than one server can plan) is where the record is saved; its tasks can run on other servers. Dates and **Capacity** are optional. Capacity is a planning target in points. Two task estimates of 3 and 5 points total 8 points. Points do not represent hours or limit concurrent execution. Leave capacity blank when not estimating work.

The project picker keeps **All projects** above the scrolling results, including while searching. Epic details stay collapsed so task lists stay visible, and open on their own when an epic needs you (a plan awaiting approval, a blocked epic, a failed final acceptance). Expand them to inspect run usage, the plan and completed acceptance evidence.

Task and epic deletion wait for Host confirmation. A rejected deletion keeps its confirmation open with the Host's reason and a retry action; the item stays on the board. Cancelling leaves it unchanged. Unmerged work still requires explicit discard confirmation. A cancelled epic never presents an unfinished final acceptance as queued or offers to restart that acceptance.

On mobile, task, epic, and crew-run confirmations show the record, the computer, and the effect of the action in one panel. Cancel returns to the current screen. If the paired connection changes, open the action again to review it for the current connection.

Automatic correction allows one repair, after a configured read-only advisor has
returned advice. A second failed review keeps its findings for owner review.
Transient worker failures retry once. Missing advisor access or incomplete advice
leaves the task waiting with its reason; it does not silently skip consultation.
Capacity waits and advice taking more than one minute retain the same queued
consultation across scheduler ticks. The repair allowance is consumed only after
nonempty successful advice.
Under **More options**, turning **Allow subagents** off sets the task's helpers to Off: no
subagents for that task whichever model it runs on, including a model chosen by the model order.

Eligible blocked tasks offer **Finish with findings** in card actions and task
details. This retains the failed review and notices, and grants no delivery approval.
Stopped, unauthorized and resource-blocked work cannot use this action. Machine
concurrency accepts any positive safe integer; the configured global limit still applies.

If creating a task loses its reply, keep the draft and retry it. The draft retains its creation identity and checks the original Host for the existing task before another save. If the original result is still unknown, resolve it on that project and machine before changing the target. Closing the draft and creating a separate new one is a new request.

A failed limits refresh means usage is unknown or last known, not zero. Existing Host budget enforcement remains active. Read the task's reason before retrying a blocked operation, and use the recorded task for recovery rather than creating duplicates.

Daily agent time and task runtime count only the time a run was actually observed working, per Host local calendar day. If the computer sleeps or the Host stalls, that time is not counted and the run simply continues afterwards: 10 minutes of work, an hour of sleep and 5 more minutes is 15 minutes. A gap never blocks a task or asks for your decision; only counted time reaching a limit does. Running work can still finish. Sprint reports mark history as incomplete when older task events are no longer available, and refresh the affected source from its current snapshot.

Completion, review, delivery, installation and release are separate. Automatic delivery requires a current PASS review, no unresolved findings, a retained workspace plan and Native permission for its original Assistant Room/project. Denied, excluded and uncertain delivery retains the branch and owner-review fallback. A passing review alone never grants permission.

A committed branch conflict shares the single repair allowance and read-only advisor. An active task owning the exact target checkout and run receives one recorded coordination message; otherwise an isolated resolution task receives both reviewed commits and shares the original budget. Stop fences that child, preserving later owner work. Successful resolution makes the original task review a fresh delivery plan. Dirty target overlap remains for owner inspection and does not start committed-conflict recovery.
