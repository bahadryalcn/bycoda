# Usage decision provenance

Historical owner intent; this does not create a budget, select a limit, authorize a provider call or extend enforcement to remote/Host work.

Owner quote, 2026-10-27, conversation `0567326f-aade-4baa-89f3-b44c6256ae9e`, preserved from the original feature-usage entry:

> Limits & Budgets could have been better; there are many unnecessary parts, the table goes on and on and we do not even understand what it is; a shared limit could be shown, and this place could have a more advanced, nicer UI. (translated)

Selected clarification, same source:

> Shared summary and shared local budget (my recommendation) (translated)

The retained requirement covers a common summary and a real common local-budget scope, not a visual rename of project-group workspace scope. No amount, period, automatic rule, action default, pooled provider quota or cross-machine enforcement was selected. Verify the current schema/readings/pre-dispatch owner before changing its behavior.

## Quota history lives on the Host

Owner quote, 2026-11-28, after the desktop's 4.5 MB localStorage quota history filled the 10 MiB origin quota and held queued sending:

> bunun iyi daha iyi bir mimari anlayış benimseyeli ve bu problemleri ortadan kaldıralım

Translated: "let us adopt a better architecture for this and remove these problems." The Host makes every quota reading, so it records and serves the history; the desktop keeps no copy and hands an older build's stored history to the Host once. A Host without `usage.quotaHistory.v1` shows history as unavailable, never empty.
