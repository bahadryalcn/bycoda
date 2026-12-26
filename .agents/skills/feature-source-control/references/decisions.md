# Source control decision provenance

Historical intent only; this record grants no Git operation, push, or delete authority beyond the owner gates in the guide.

## Worktree selection in one place

Owner quote, 2026-11-22:

> Ayrıca burası karışıyor 3 yerden worktree branch seçimi var gibi. Bir worktree branch olarak gözükebiliyor. ... tüm worktreeleri aynı anda gör gibi birşey seçemiyorum all repositories yada all worktrees gibi bir seçenek olması lazım değilmi vscode da tüm worktreeleri aynı anda görebiliyordum

The retained decision: the sidebar header is the only worktree selector. The Changes panel has no Worktrees or Branches tabs. This replaces the earlier contract that the Git review target and the execution checkout were separate choices. The default Changes scope is **All worktrees**, showing every worktree as rows. Deleting a worktree may also delete its branch, behind an off-by-default **Also delete branch** option that is only available when the branch is fully merged, has no unpushed commits and is not the default branch.

## Same-level repository sections, no text markers

Owner quotes, 2026-11-22: "girintili olunca iş karışıyor ... vscode da aynı hizada" and "seperate repository filan gerek yok bunlara saçma sapan etiket ve yazılar".

The retained decision (following VS Code's Source Control view): the Changes panel lists repositories as same-level sections, never indented, and lists only worktrees with uncommitted changes or unpushed commits (and the repositories nested in them); clean and unknown worktrees live in the header picker, which is the repository list with agent-managed worktrees grouped last. Repository and worktree rows show an icon, bold name, muted branch, change chip, sync arrows and hover actions only; "This session", "Separate repository", "Project folder" and similar text markers are not shown, and their explanation lives in tooltips. An unknown worktree state renders as unknown, never as clean. A Host that lists worktrees carries `dirty` and `unpushed` per worktree, as the desktop listing does.

2026-11-26: "2 tane push bekleyen var hiç gözükmüyor bunları da göstermek gerekiyor" — the All-worktrees Changes panel also lists worktrees with unpushed commits, after the changed ones.

## All repositories, every worktree listed

Owner quote, 2026-11-27: "buranın all worktrees değil all repositories filan olsun adı vscode daki gibi çalışsın ... All worktrees de de tüm worktreeler gelmiyor sadece değişikliği olanlar geliyor ... boş olan worktree ler default olarak kapalı gelebilir ... Her birinin changes staged ının sabit yüksekliği olsun"

The retained decision, replacing the changed-only list above: the overview is named **All repositories** and lists every worktree; those with changes or unpushed commits open first, clean and unknown ones follow collapsed, and child repositories are discovered only for open rows. Every row, collapsed or open, carries its branch picker. Each section's file lists scroll within a capped height. The header picker no longer filters the Sessions list (owner answer, same day: "Etkilemesin").

## Master-Detail repository strip, live status sync and zero repeated copy

Owner quotes, 2026-12-09: "burası o kadar karışıyor ve yavaş çalışıyor ki bazen dakikalarca bekliyoruz ... burası uygun şekilde güncellenmiyor değişiklik olmayanlarda değişiklik bekleyenler listesinde filan gözüküyor" and "tekrarlı yazı içerik vs istemiyorum bunlarıda düzeltelim tam bir düzeltmek istiyorum basit şık anlaşılır yönetilebilir".

The retained decision, superseding the stacked multi-panel overview above: **All repositories** (and multi-folder workspaces) uses a Master-Detail layout with a compact upper repository/worktree/submodule strip (`Active` / `All` / `Agents` filters when applicable) above one single focused `GitChangesPanel`. Unselected rows never mount `GitChangesPanel` or run child-repository discovery; only the active checkout is discovered and read. Live diff/stat observations and optimistic mutations sync directly into `useProjectWorktrees` (with a monotonic timestamp guard so stale probes never overwrite fresher clean status). Clean branches awaiting Publish, Push or Create PR hide the unused commit text box and render a single non-redundant clean line plus **Amend**. Secondary worktrees lead with their branch name without repeating the project folder name, and open tab counts in the header picker carry a window icon so they cannot be confused with uncommitted file counts.

## Single active worktree header, unified adaptive repo-branch header, and bottom popover dock

Owner quotes, 2026-12-09 / 2026-12-10: "pull request kısmı açık ama hiç gözükmüyor graph stashes gibi ve hiç iyi durmuyor bu yaptığını hiç anlamadık ... yukardaki bu yapıda duruyor hala bunuda düeltmek gerekiyor bence", "heryerde aynı şey yazıyor ama main main main olabildiğince kolay yönetebilmemiz gerekiyor", "git merkezi filan kafa karıştırcak session ne olacak", "en alttakiler popover olarak filanmı çıksa", "çok fazla submodül yada workspace varsa nasıl gözükece konuda bilmme gerekiyor", and "tamam bu yapıya geçelim".

The retained decision, superseding the multi-worktree strip, `"All repositories"` mode, stacked bottom accordions, and repeated header labels:

- The sidebar header always selects one active worktree (defaulting to the primary checkout, never `"All repositories"`). On the primary checkout it displays the project name with a compact `{p0} wt` worktree count (when >1 worktrees exist) without repeating the default branch name; secondary worktrees display their branch name. Clean agent worktrees stay collapsed behind a single disclosure row until expanded or searched, and open tab counts carry a window icon.
- The Changes header is a single adaptive row combining repository and branch switching without repeating `origin/branch` labels: 1 repository shows the branch picker and actions directly; 2–3 repositories show inline sibling switcher pills beside the active branch picker; 4 or more repositories switch to a compact searchable repository picker beside the branch picker plus a 1-line rail for dirty repositories when 2+ have uncommitted changes.
- Below the changed-files list, Stashes, Pull request, and Graph live in a single compact utility dock that opens upward popovers without shrinking the changed-files list, keeping **Pull request** always reachable when enabled and preserving the existing full-screen Graph dialog and PR panel. Sessions stay completely untouched.

## Repository rows and sections open in place

Owner quotes, 2026-12-26: "commit pr vs de gözükmeli . oturumlar ile pr lar eşleşmeli", "bu gösterim anlaşılması çok zor ve çok kötü", "çok fazla proje var sa nasıl görcez?", "commit atma yeri yada graph yok onlar nerde", "bunu alışık olunan bir yapı değil" (about a preview with check boxes and a timeline) and "evet bu düzeni gerçek panele uygula".

The retained decision, superseding the inline sibling pills, the repository picker with its dirty rail, and the bottom popover dock above:

- Repositories are full rows above the shown repository's header: up to four are all listed; with five or more only the shown one stays, above one row that counts the others waiting for a commit or push and opens a searched list. Tooltips name the place in words, never a `remote://` address.
- The familiar order stays: files, commit box, Pull request, Graph, Stashes. The commit box and the graph are always visible by default; no check boxes and no timeline.
- Pull request, Graph and Stashes open in place, remember their collapsed state and disappear when they have nothing to show. The files keep a minimum height; the sections scroll below it.
- The pull request lists its linked sessions. A failed check reuses the Inbox **Fix with AI** form.
- Unpushed commits are hollow dots; HEAD is a solid larger dot. Push stays one control beside Commit.
