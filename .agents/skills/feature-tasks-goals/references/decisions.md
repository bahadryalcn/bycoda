# Tasks and sprint scope

## Shared server overview

On 2026-11-14 the owner requested: "TÜM SUNUCLARDAKİ DURUMLARIDA ORTAK GÖREBİLMEM LAZIM TASKLARDA SPRINT TE BUNLAR BELİRTİLİR GÖSTERİLİR İSTERSEKTE BUNA GÖRE FİLTRELERİZ."

Tasks open across all projects and servers. Server identity stays visible in task and sprint context, with an explicit server filter. The shared sprint catalog reads each server independently, retains the owning server in its identity, and never copies records or redirects writes to a different server. Optional point capacity is a planning target, not hours, concurrency or an execution limit.

## Simple task screens

On 2026-11-23 the owner asked: "Task ekranlarını basitleştirip kolaylaştırıp yeniden yazalım ... Model seçimleri filan proje seçimleri ortak componentler var bunlar için bunları kullanarak yapalım", approved the redesign mockup and chose **Start** as the New task dialog's primary action and an optional title.

The New task, epic and steward forms use the conversation's shared machine, project, model, access and working-copy chips, two switches for the common choices and one **More options** disclosure. An empty task title is derived on the client from the description's first readable line; the Host contract still receives a title. Tasks has two tabs, Tasks and Sprints; a sprint's report is part of its page. Board filters live in one **Filter** popover, and state counts above the list filter it.

## Runtime counts observed time only

On 2026-11-25 the owner decided: "uykudaysa uykuya girdiği zamanı ve kalktığı zamanı o zamana kadar çalışma süresini hesaplayıp aynı şekilde devam edelim. 10dk çalıştı 1 saat uykuda kaldıysa 10dk çalışmıştır yani."

A run's runtime is the sum of the intervals between consecutive samples that are close enough. A gap (system sleep, a Host stall over 90 seconds, a wall/monotonic divergence, a backwards clock) adds nothing and is neither an error nor uncertainty; the run keeps accruing from the next sample. After a Host restart the run continues from its persisted checkpoint and the first sample only sets the baseline. A run settled without a close record counts its last checkpoint. Legacy runs without checkpoints count what was recorded. No task, goal, total budget or daily limit is ever blocked or waits for the owner because of an unknown interval; only verified time at or above a limit exhausts it. This replaces the earlier wall-clock upper bound and `tasks.continueRuntime`.

## One Work board

On 2026-11-28 the owner approved the work hub plan (K1: "Formda 'Önce planla', listede 'Epic' rozeti"; K4: Crews keeps only team definitions; Assistant > Jobs goes).

Work items lists every task once, whatever its source or sprint. An epic is a parent row (Epic badge) in its own state's group, its tasks under it; on the board a card in its state's column. A sprint is a row label and a filter (No sprint is the former backlog), not a separate list. Source (Me, Assistant, Repeat, Crew, Steward) and Team are board filters; Crews and the assistant link to them with `openWorkBoardAt`. A failed sprint intent stays on its task's row with a retry until it lands.
