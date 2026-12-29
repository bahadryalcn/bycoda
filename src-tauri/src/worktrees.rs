use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::Manager;

use crate::fs::{expand_home, git_checked, git_diff_files_for, path_to_js, resolve_repo_path};

const WORKTREE_PROBE_CACHE_TTL: Duration = Duration::from_secs(2);
const WORKTREE_PROBE_CACHE_CAPACITY: usize = 32;

struct CachedWorktrees {
    at: Instant,
    value: Worktrees,
}

fn worktree_probe_cache() -> &'static Mutex<HashMap<String, CachedWorktrees>> {
    static CACHE: OnceLock<Mutex<HashMap<String, CachedWorktrees>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn worktree_cache_key(root: &Path) -> String {
    let canonical = crate::worktree_lifecycle::canonical_workspace_path(root)
        .unwrap_or_else(|_| root.to_path_buf());
    let key = path_to_js(&canonical);
    if cfg!(windows) {
        key.to_lowercase()
    } else {
        key
    }
}

fn invalidate_worktree_probe_cache() {
    if let Ok(mut guard) = worktree_probe_cache().lock() {
        guard.clear();
    }
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Worktree {
    pub path: String,
    pub branch: Option<String>,
    pub head: String,
    pub is_main: bool,
    pub locked: bool,
    pub prunable: bool,
    pub missing: bool,
    pub dirty: Option<bool>,
    pub unpushed: Option<u64>,
    pub session_ids: Vec<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Worktrees {
    pub worktrees: Vec<Worktree>,
    pub default_root: String,
}

fn git(root: &Path, args: &[&str]) -> Result<String, String> {
    git_with_output(root, args, crate::fs::git_cmd_output)
}

fn git_with_output(
    root: &Path,
    args: &[&str],
    run: fn(&mut Command) -> std::io::Result<std::process::Output>,
) -> Result<String, String> {
    let mut command = Command::new("git");
    command.env("PATH", crate::harness::cached_gui_search_path());
    crate::hide_window_console(&mut command);
    let output = run(command
        .arg("-C")
        .arg(path_to_js(root))
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        // Extra-project worktree preparation recognizes Git's English non-repository diagnostic.
        .env("LC_ALL", "C"))
    .map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }
    String::from_utf8(output.stdout).map_err(|_| "Git returned a non-UTF-8 path".into())
}

/// True when Host marked this branch as owned by a managed workspace
/// (`git config branch.<name>.bycodaWorkspace`); a hand-made `by/x` branch is not.
/// Every guard uses this, so an unreadable marker (Git failed, timed out) counts as managed:
/// `--default ""` makes an absent key a successful empty answer, leaving only real failures as errors.
pub(crate) fn branch_is_managed(dir: &Path, branch: &str) -> bool {
    git(
        dir,
        &[
            "config",
            "--get",
            "--default",
            "",
            &format!("branch.{branch}.bycodaWorkspace"),
        ],
    )
    .map_or(true, |value| !value.trim().is_empty())
}

fn parse_worktrees(text: &str) -> Vec<Worktree> {
    let mut result = Vec::new();
    let mut current = Worktree::default();
    for field in text.split('\0') {
        if field.is_empty() {
            if !current.path.is_empty() {
                current.is_main = result.is_empty();
                result.push(std::mem::take(&mut current));
            }
        } else if let Some(path) = field.strip_prefix("worktree ") {
            current.path = path_to_js(Path::new(path));
        } else if let Some(head) = field.strip_prefix("HEAD ") {
            current.head = head.into();
        } else if let Some(branch) = field.strip_prefix("branch refs/heads/") {
            current.branch = Some(branch.into());
        } else if field == "locked" || field.starts_with("locked ") {
            current.locked = true;
        } else if field == "prunable" || field.starts_with("prunable ") {
            current.prunable = true;
        }
    }
    result
}

fn list(root: &Path) -> Result<Vec<Worktree>, String> {
    Ok(parse_worktrees(&git(
        root,
        &["worktree", "list", "--porcelain", "-z"],
    )?))
}

pub(crate) fn same_path(a: &Path, b: &Path) -> bool {
    let a =
        crate::worktree_lifecycle::canonical_workspace_path(a).unwrap_or_else(|_| a.to_path_buf());
    let b =
        crate::worktree_lifecycle::canonical_workspace_path(b).unwrap_or_else(|_| b.to_path_buf());
    if cfg!(windows) {
        path_to_js(&a).eq_ignore_ascii_case(&path_to_js(&b))
    } else {
        a == b
    }
}

/// A directory resolved once (symlinks, Windows case) so many containment
/// checks cost string comparisons instead of one filesystem lookup per pair.
struct WorkingDirKey {
    canonical: PathBuf,
    /// Windows only: lowercase `/` form, and the same with a trailing `/`.
    folded: String,
    folded_prefix: String,
}

impl WorkingDirKey {
    fn new(path: &Path) -> Self {
        let canonical = crate::worktree_lifecycle::canonical_workspace_path(path)
            .unwrap_or_else(|_| path.to_path_buf());
        let (folded, folded_prefix) = if cfg!(windows) {
            let folded = path_to_js(&canonical).to_lowercase();
            let prefix = format!("{}/", folded.trim_end_matches('/'));
            (folded, prefix)
        } else {
            Default::default()
        };
        Self {
            canonical,
            folded,
            folded_prefix,
        }
    }

    fn contains(&self, cwd: &Self) -> bool {
        if cfg!(windows) {
            cwd.folded == self.folded || cwd.folded.starts_with(&self.folded_prefix)
        } else {
            cwd.canonical.starts_with(&self.canonical)
        }
    }
}

pub(crate) fn contains_working_dir(root: &Path, cwd: &Path) -> bool {
    WorkingDirKey::new(root).contains(&WorkingDirKey::new(cwd))
}

/// Reads the Host's `worktrees.sessions` answer: any unsaved editor buffer in the folder, or an
/// answer that does not say, refuses the removal.
fn unsaved_editors_verdict(reply: &serde_json::Value) -> Result<(), String> {
    match reply.get("openBuffers").and_then(|value| value.as_array()) {
        Some(buffers) if buffers.is_empty() => Ok(()),
        Some(_) => {
            Err("Save or close unsaved files under this worktree before removing it.".into())
        }
        None => Err("This computer's Host did not report unsaved editor files.".into()),
    }
}

/// The Host owns unsaved editor text, so a native removal asks it first and refuses when it
/// cannot be asked.
fn assert_no_unsaved_editors(app: &tauri::AppHandle, path: &Path) -> Result<(), String> {
    let reply = crate::remote::local_host_call(
        app,
        "worktrees.sessions",
        serde_json::json!({ "path": path_to_js(path) }),
    )
    .map_err(|error| format!("Cannot check unsaved editor files: {error}"))?;
    unsaved_editors_verdict(&reply)
}

/// Git status scans are disk-bound; a few at a time keep a repository with many
/// working copies responsive without starting one process per worktree at once.
const STATUS_PARALLELISM: usize = 4;

/// Runs `work` over `items` on at most `limit` threads, returning results in
/// item order. A panicking worker fails the call instead of losing items.
fn map_bounded<T: Sync, R: Send>(
    items: &[T],
    limit: usize,
    work: impl Fn(&T) -> R + Sync,
) -> Result<Vec<R>, String> {
    let next = std::sync::atomic::AtomicUsize::new(0);
    let mut done: Vec<(usize, R)> = Vec::with_capacity(items.len());
    std::thread::scope(|scope| {
        let workers: Vec<_> = (0..limit.max(1).min(items.len()))
            .map(|_| {
                scope.spawn(|| {
                    let mut local = Vec::new();
                    loop {
                        let index = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                        let Some(item) = items.get(index) else { break };
                        local.push((index, work(item)));
                    }
                    local
                })
            })
            .collect();
        for worker in workers {
            done.extend(
                worker
                    .join()
                    .map_err(|_| "A worktree status worker failed".to_string())?,
            );
        }
        Ok::<(), String>(())
    })?;
    done.sort_unstable_by_key(|(index, _)| *index);
    Ok(done.into_iter().map(|(_, result)| result).collect())
}

fn default_root(main: &Path) -> PathBuf {
    let name = main.file_name().unwrap_or_default().to_string_lossy();
    main.with_file_name(format!("{name}-worktrees"))
}

struct WorktreeProbe {
    missing: bool,
    dirty: Option<bool>,
    unpushed: Option<u64>,
}

/// Read-only state of one working copy. A failed Git read stays unknown (`None`),
/// never clean. `--no-renames` skips rename detection, which cannot change
/// whether anything is dirty; untracked files still count, as in removal review.
fn probe_worktree(path: &Path) -> WorktreeProbe {
    if !path.is_dir() {
        return WorktreeProbe {
            missing: true,
            dirty: None,
            unpushed: None,
        };
    }
    WorktreeProbe {
        missing: false,
        dirty: git_with_output(
            path,
            &[
                "status",
                "--porcelain",
                "--untracked-files=normal",
                "--no-renames",
            ],
            crate::fs::git_probe_output,
        )
        .ok()
        .map(|status| !status.is_empty()),
        unpushed: git_with_output(
            path,
            &["rev-list", "--count", "HEAD", "--not", "--remotes"],
            crate::fs::git_probe_output,
        )
        .ok()
        .and_then(|count| count.trim().parse().ok()),
    }
}

/// Light listing: only whether the directory still exists. Dirty and unpushed stay
/// unknown, so pickers that never show them skip two Git processes per worktree.
fn light_probe(path: &Path) -> WorktreeProbe {
    WorktreeProbe {
        missing: !path.is_dir(),
        dirty: None,
        unpushed: None,
    }
}

#[tauri::command]
pub async fn git_worktrees(
    app: tauri::AppHandle,
    cwd: String,
    light: Option<bool>,
) -> Result<Worktrees, String> {
    let light = light.unwrap_or(false);
    let _ = app;
    crate::harness::run_blocking("git_worktrees", move || {
        let expanded = expand_home(&cwd);
        let cache_key = if light {
            None
        } else {
            let key = worktree_cache_key(&expanded);
            if let Ok(mut guard) = worktree_probe_cache().lock() {
                let now = Instant::now();
                guard.retain(|_, entry| {
                    now.saturating_duration_since(entry.at) < WORKTREE_PROBE_CACHE_TTL
                });
                if let Some(hit) = guard.get(&key) {
                    return Ok(hit.value.clone());
                }
            }
            Some(key)
        };
        let mut worktrees = list(&expanded)?;
        let main = worktrees.first().ok_or("No working copies found")?;
        let default_root = path_to_js(&default_root(Path::new(&main.path)));
        let paths: Vec<PathBuf> = worktrees
            .iter()
            .map(|tree| PathBuf::from(&tree.path))
            .collect();
        let probes = map_bounded(&paths, STATUS_PARALLELISM, |path| {
            if light {
                light_probe(path)
            } else {
                probe_worktree(path)
            }
        })?;
        for (tree, probe) in worktrees.iter_mut().zip(probes) {
            tree.missing = probe.missing;
            tree.dirty = probe.dirty;
            tree.unpushed = probe.unpushed;
        }
        let result = Worktrees {
            worktrees,
            default_root,
        };
        if let Some(key) = cache_key {
            if let Ok(mut guard) = worktree_probe_cache().lock() {
                let now = Instant::now();
                guard.retain(|_, entry| {
                    now.saturating_duration_since(entry.at) < WORKTREE_PROBE_CACHE_TTL
                });
                while guard.len() >= WORKTREE_PROBE_CACHE_CAPACITY {
                    let Some(oldest) = guard
                        .iter()
                        .min_by_key(|(_, entry)| entry.at)
                        .map(|(k, _)| k.clone())
                    else {
                        break;
                    };
                    guard.remove(&oldest);
                }
                guard.insert(
                    key,
                    CachedWorktrees {
                        at: now,
                        value: result.clone(),
                    },
                );
            }
        }
        Ok(result)
    })
    .await
}

fn create(root: &Path, branch: &str, base: &str, existing: bool) -> Result<Worktree, String> {
    let branch = branch.trim();
    if branch.starts_with('-') || branch.starts_with('@') || branch.is_empty() {
        return Err("Enter a valid branch name".into());
    }
    git(root, &["check-ref-format", "--branch", branch])?;
    let trees = list(root)?;
    if trees
        .iter()
        .any(|tree| tree.branch.as_deref() == Some(branch))
    {
        return Err("This branch already has a working copy. Select it from the picker.".into());
    }
    let main = trees.first().ok_or("No working copies found")?;
    let parent = default_root(Path::new(&main.path));
    let slug: String = branch
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    let path = parent.join(slug);
    if path.exists() {
        return Err(format!(
            "{} already exists. Choose another branch name.",
            path.display()
        ));
    }
    // Resolve user-supplied refs before passing them to worktree add. Never
    // interpret a ref as an option, and only accept existing local branches.
    let source = if existing {
        format!("refs/heads/{branch}")
    } else {
        base.trim().to_owned()
    };
    let commit = git(
        root,
        &[
            "rev-parse",
            "--verify",
            "--end-of-options",
            &format!("{source}^{{commit}}"),
        ],
    )?;
    std::fs::create_dir_all(&parent).map_err(|e| e.to_string())?;
    let path_str = path_to_js(&path);
    if existing {
        git_checked(root, &["worktree", "add", "--", &path_str, branch])?;
    } else {
        git_checked(
            root,
            &[
                "worktree",
                "add",
                "--no-track",
                "-b",
                branch,
                "--",
                &path_str,
                commit.trim(),
            ],
        )?;
    }
    list(root)?
        .into_iter()
        .find(|tree| same_path(Path::new(&tree.path), &path))
        .ok_or_else(|| {
            "Worktree created, but could not be found. Refresh the working copies.".into()
        })
}

#[tauri::command(async)]
pub async fn git_worktree_create(
    cwd: String,
    branch: String,
    base: String,
    existing: bool,
) -> Result<Worktree, String> {
    let result =
        crate::fs::spawn_git_mutation(cwd, move |root| create(root, &branch, &base, existing))
            .await
            .map_err(|error| error.to_string())?;
    invalidate_worktree_probe_cache();
    result
}

fn copy_checkout_state(source: &Path, target: &Path) -> Result<(), String> {
    for file in git_diff_files_for(source).files {
        let relative = resolve_repo_path(source, &file.relative)?;
        let from = source.join(&relative);
        let to = target.join(&relative);
        if path_contains_symlink(source, &relative) || path_contains_symlink(target, &relative) {
            return Err(format!(
                "Cannot seed orchestration worktree: {relative} contains a symbolic link"
            ));
        }
        match std::fs::symlink_metadata(&from) {
            Ok(meta) if meta.file_type().is_symlink() || !meta.is_file() => {
                return Err(format!(
                    "Cannot seed orchestration worktree: {relative} is not a regular file"
                ));
            }
            Ok(meta) => {
                if let Some(parent) = to.parent() {
                    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
                }
                std::fs::copy(&from, &to).map_err(|e| e.to_string())?;
                std::fs::set_permissions(&to, meta.permissions()).map_err(|e| e.to_string())?;
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                if to.is_file() || to.is_symlink() {
                    std::fs::remove_file(&to).map_err(|e| e.to_string())?;
                } else if to.exists() {
                    return Err(format!(
                        "Cannot seed orchestration worktree: {relative} is a directory"
                    ));
                }
            }
            Err(error) => return Err(error.to_string()),
        }
    }
    Ok(())
}

fn path_contains_symlink(root: &Path, relative: &str) -> bool {
    let mut current = root.to_path_buf();
    for part in relative.split('/') {
        current.push(part);
        match std::fs::symlink_metadata(&current) {
            Ok(meta) if meta.file_type().is_symlink() => return true,
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return false,
            Err(_) => return true,
        }
    }
    false
}

#[cfg(unix)]
fn file_mode(path: &Path) -> Option<u32> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::symlink_metadata(path)
        .ok()
        .map(|meta| meta.permissions().mode() & 0o777)
}

#[cfg(not(unix))]
fn file_mode(_path: &Path) -> Option<u32> {
    None
}

fn checkout_state_matches(source: &Path, target: &Path) -> bool {
    let source_files = git_diff_files_for(source).files;
    let target_files = git_diff_files_for(target).files;
    let source_paths: Vec<&str> = source_files
        .iter()
        .map(|file| file.relative.as_str())
        .collect();
    let target_paths: Vec<&str> = target_files
        .iter()
        .map(|file| file.relative.as_str())
        .collect();
    if source_paths != target_paths {
        return false;
    }
    source_paths.into_iter().all(|relative| {
        if path_contains_symlink(source, relative) || path_contains_symlink(target, relative) {
            return false;
        }
        let from = source.join(relative);
        let to = target.join(relative);
        match (
            std::fs::symlink_metadata(&from),
            std::fs::symlink_metadata(&to),
        ) {
            (Err(left), Err(right))
                if left.kind() == std::io::ErrorKind::NotFound
                    && right.kind() == std::io::ErrorKind::NotFound =>
            {
                true
            }
            (Ok(left), Ok(right)) if left.is_file() && right.is_file() => {
                file_mode(&from) == file_mode(&to)
                    && matches!(
                        (std::fs::read(from), std::fs::read(to)),
                        (Ok(left), Ok(right)) if left == right
                    )
            }
            _ => false,
        }
    })
}

fn create_seeded(root: &Path, branch: &str) -> Result<Worktree, String> {
    if let Some(tree) = list(root)?
        .into_iter()
        .find(|tree| tree.branch.as_deref() == Some(branch))
    {
        let source_head = git(root, &["rev-parse", "HEAD"])?;
        if tree.head != source_head.trim() || !checkout_state_matches(root, Path::new(&tree.path)) {
            return Err(format!(
                "The recovered orchestration worktree for {branch} is incomplete or has unexpected changes. It was kept for manual review."
            ));
        }
        return Ok(tree);
    }
    let branch_ref = format!("refs/heads/{branch}");
    let branch_exists = git(root, &["rev-parse", "--verify", &branch_ref]).is_ok();
    if branch_exists {
        let head = git(root, &["rev-parse", "HEAD"])?;
        let branch_head = git(root, &["rev-parse", &branch_ref])?;
        if head.trim() != branch_head.trim() {
            return Err(format!(
                "The recovery branch {branch} no longer starts at this checkout. Remove or rename it before retrying."
            ));
        }
    }
    let tree = create(root, branch, "HEAD", branch_exists)?;
    if let Err(error) = copy_checkout_state(root, Path::new(&tree.path)) {
        let _ = remove(root, Path::new(&tree.path), true);
        if !branch_exists {
            let _ = git(root, &["branch", "-D", branch]);
        }
        return Err(error);
    }
    Ok(tree)
}

/// Create an isolated worker checkout with the lead checkout's current file
/// contents as its baseline. Reusing the deterministic branch makes a crash
/// between Git creation and run-state persistence recoverable.
#[tauri::command(async)]
pub async fn git_orchestration_worktree_create(
    cwd: String,
    branch: String,
) -> Result<Worktree, String> {
    let result = crate::fs::spawn_git_mutation(cwd, move |root| create_seeded(root, branch.trim()))
        .await
        .map_err(|error| error.to_string())?;
    invalidate_worktree_probe_cache();
    result
}

fn rename_branch(root: &Path, path: &Path, branch: &str) -> Result<Worktree, String> {
    let branch = branch.trim();
    if branch.starts_with('-') || branch.starts_with('@') || branch.is_empty() {
        return Err("Enter a valid branch name".into());
    }
    git(root, &["check-ref-format", "--branch", branch])?;
    let tree = list(root)?
        .into_iter()
        .find(|tree| same_path(Path::new(&tree.path), path))
        .ok_or("This path is not a registered worktree of this repository")?;
    if tree.is_main {
        return Err("The main working copy cannot be renamed here".into());
    }
    let current = tree.branch.as_deref().ok_or("The worktree is detached")?;
    // Managed branches are renamed by Host (workspaces.renameBranch), never here.
    if !current.starts_with("by/") || branch_is_managed(root, current) {
        return Err("Only automatically created worktree branches can be renamed".into());
    }
    if current == branch {
        return Ok(tree);
    }
    git(Path::new(&tree.path), &["branch", "-m", branch])?;
    list(root)?
        .into_iter()
        .find(|entry| same_path(Path::new(&entry.path), path))
        .ok_or_else(|| "Branch renamed, but its worktree could not be found".into())
}

#[tauri::command(async)]
pub async fn git_worktree_rename_branch(
    cwd: String,
    path: String,
    branch: String,
) -> Result<Worktree, String> {
    let result = crate::fs::spawn_git_mutation(cwd, move |root| {
        rename_branch(root, &expand_home(&path), &branch)
    })
    .await
    .map_err(|error| error.to_string())?;
    invalidate_worktree_probe_cache();
    result
}

fn removal_target(root: &Path, path: &Path) -> Result<Worktree, String> {
    crate::worktree_lifecycle::validate_removal_path(path)?;
    let tree = list(root)?
        .into_iter()
        .find(|tree| same_path(Path::new(&tree.path), path))
        .ok_or("This path is not a registered worktree of this repository")?;
    if tree.is_main {
        return Err("The main working copy cannot be deleted".into());
    }
    if tree.locked {
        return Err("This worktree is locked. Unlock it in Git before deleting it.".into());
    }
    if tree.branch.is_none() {
        // There is no branch retaining detached commits after removal.
        return Err("Create a branch for this detached worktree before deleting it.".into());
    }
    let reserved_directory = Path::new(&tree.path)
        .file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| {
            name.strip_prefix("wt-").is_some_and(|id| {
                // Host ids are 12 lowercase hex digits; a plain worktree for a branch such
                // as "optimization" (`wt-optimization`) must stay removable.
                id.len() == 12
                    && id
                        .bytes()
                        .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
            })
        });
    if reserved_directory
        || tree
            .branch
            .as_deref()
            .is_some_and(|branch| branch_is_managed(root, branch))
    {
        return Err(
            "Managed workspaces must be removed through Host workspace cleanup plan/apply.".into(),
        );
    }
    Ok(tree)
}

#[tauri::command]
pub async fn git_worktree_check_remove(
    app: tauri::AppHandle,
    cwd: String,
    path: String,
    force: bool,
) -> Result<(), String> {
    crate::harness::run_blocking("git_worktree_check_remove", move || {
        let terminals = app.state::<crate::pty::PtyHost>();
        let path = expand_home(&path);
        check_removal(
            &expand_home(&cwd),
            &path,
            force,
            terminals.has_working_dir(&path),
        )
    })
    .await
}

fn check_removal(root: &Path, path: &Path, force: bool, has_terminals: bool) -> Result<(), String> {
    let tree = removal_target(root, path)?;
    if has_terminals {
        return Err("Close the terminals using this worktree first.".into());
    }
    if !force
        && !git(
            Path::new(&tree.path),
            &[
                "-c",
                "core.longpaths=true",
                "status",
                "--porcelain",
                "--untracked-files=normal",
            ],
        )?
        .is_empty()
    {
        return Err("This worktree has uncommitted or untracked changes.".into());
    }
    Ok(())
}

/// An optimistic snapshot, compared again while the native removal reservation is held.
/// External Git/filesystem writers do not participate in that reservation.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorktreeRemovalReview {
    project_cwd: String,
    common_dir: String,
    path: String,
    branch: Option<String>,
    head: String,
    status: String,
    unpushed: u64,
    /// Always empty: the Host owns sessions. Kept so the review payload keeps its shape.
    session_ids: Vec<String>,
    has_terminals: bool,
    /// Always false: agents run on the Host.
    has_agents: bool,
}

fn removal_review(
    root: &Path,
    path: &Path,
    has_terminals: bool,
) -> Result<WorktreeRemovalReview, String> {
    let tree = removal_target(root, path)?;
    let trees = list(root)?;
    let main = trees.first().ok_or("No working copies found")?;
    let status = git(path, &["status", "--porcelain", "--untracked-files=normal"])?;
    if status.len() > 1024 * 1024 {
        return Err("Worktree status exceeds the removal review budget".into());
    }
    let unpushed = git(path, &["rev-list", "--count", "HEAD", "--not", "--remotes"])?
        .trim()
        .parse::<u64>()
        .map_err(|_| "Cannot verify unpublished commits")?;
    Ok(WorktreeRemovalReview {
        project_cwd: path_to_js(
            &expand_home(&main.path)
                .canonicalize()
                .map_err(|e| e.to_string())?,
        ),
        common_dir: root
            .join(git(root, &["rev-parse", "--git-common-dir"])?.trim())
            .to_string_lossy()
            .into_owned(),
        path: path_to_js(&path.canonicalize().map_err(|e| e.to_string())?),
        branch: tree.branch,
        head: tree.head,
        status,
        unpushed,
        session_ids: Vec::new(),
        has_terminals,
        has_agents: false,
    })
}

fn assert_removal_review(
    expected: &WorktreeRemovalReview,
    current: &WorktreeRemovalReview,
) -> Result<(), String> {
    if expected != current {
        return Err("Worktree changed. Review it again before removing it.".into());
    }
    if !current.status.is_empty()
        || current.unpushed != 0
        || current.has_terminals
        || current.has_agents
    {
        return Err("Worktree has changes, unpublished commits, or active processes.".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn git_worktree_removal_review(
    app: tauri::AppHandle,
    cwd: String,
    path: String,
) -> Result<WorktreeRemovalReview, String> {
    crate::harness::run_blocking("git_worktree_removal_review", move || {
        let terminals = app.state::<crate::pty::PtyHost>();
        let path = expand_home(&path);
        removal_review(&expand_home(&cwd), &path, terminals.has_working_dir(&path))
    })
    .await
}

fn remove(root: &Path, path: &Path, force: bool) -> Result<(), String> {
    let root = crate::worktree_lifecycle::canonical_workspace_path(root)?;
    let path = crate::worktree_lifecycle::canonical_removal_path(path)?;
    let result = remove_inner(&root, &path, force);
    if result.is_ok() {
        crate::worktree_lifecycle::finish_removal_recovery(&path);
    }
    result
}

fn remove_inner(root: &Path, path: &Path, force: bool) -> Result<(), String> {
    crate::worktree_lifecycle::validate_removal_path(path)?;
    if !list(root)?
        .iter()
        .any(|entry| same_path(Path::new(&entry.path), path))
    {
        return recover_remnants(root, path);
    }
    let tree = removal_target(root, path)?;
    let path = Path::new(&tree.path);
    crate::worktree_lifecycle::validate_removal_path(path)?;
    if path.try_exists().map_err(|e| e.to_string())? {
        // Status is read before detaching anything; failure is unknown, never clean.
        let status = git(
            path,
            &[
                "-c",
                "core.longpaths=true",
                "status",
                "--porcelain",
                "--untracked-files=all",
            ],
        )?;
        if !force && !status.is_empty() {
            return Err("Cleanup blocked: uncommitted changes".into());
        }
        let links = removal_links(path)?;
        persist_native_removal(root, &tree)?;
        crate::worktree_lifecycle::block_removal_recovery(path);
        for link in &links {
            detach_removal_link(path, link)?;
        }
        preserve_removal_evidence(root, path)?;
        // A tracked symlink is now absent, but its committed state is retained on
        // the local branch. The original source status was checked above.
        return git_remove_and_reconcile(root, &tree, force || !links.is_empty());
    }
    persist_native_removal(root, &tree)?;
    crate::worktree_lifecycle::block_removal_recovery(path);
    git_remove_and_reconcile(root, &tree, force)
}

fn persist_native_removal(root: &Path, tree: &Worktree) -> Result<(), String> {
    let journal = removal_journal_directory(root)?;
    let receipt = journal.join(format!("{}.json", uuid::Uuid::new_v4()));
    let saved = NativeRemovalJournal {
        path: tree.path.clone(),
        branch: tree
            .branch
            .clone()
            .ok_or("Cannot retain a detached worktree")?,
        head: tree.head.clone(),
        manifest: native_removal_manifest(Path::new(&tree.path))?,
    };
    crate::json_store::write(&receipt, &saved)
}

fn git_remove_and_reconcile(root: &Path, tree: &Worktree, force: bool) -> Result<(), String> {
    // Git for Windows can unregister the worktree even when MAX_PATH prevents
    // deleting its contents. Enable long paths for this invocation only.
    let mut args = vec!["-c", "core.longpaths=true", "worktree", "remove"];
    if force {
        args.push("--force");
    }
    args.extend(["--", tree.path.as_str()]);
    let result = git_checked(root, &args);
    let registered = list(root)?
        .iter()
        .any(|entry| same_path(Path::new(&entry.path), Path::new(&tree.path)));
    if !registered {
        return recover_remnants(root, Path::new(&tree.path));
    }
    result.and_then(|_| {
        Err(
            "Worktree removal left its Git registration; retry after releasing locked handles"
                .into(),
        )
    })
}

#[derive(Serialize, Deserialize)]
struct NativeRemovalJournal {
    path: String,
    branch: String,
    head: String,
    #[serde(default)]
    manifest: std::collections::BTreeMap<String, String>,
}

fn native_removal_manifest(
    root: &Path,
) -> Result<std::collections::BTreeMap<String, String>, String> {
    use sha2::{Digest, Sha256};
    use std::io::Read;
    let root = crate::worktree_lifecycle::canonical_removal_path(root)?;
    let root = root.as_path();
    let mut manifest = std::collections::BTreeMap::new();
    if !root.try_exists().map_err(|e| e.to_string())? {
        return Ok(manifest);
    }
    let mut pending = vec![root.to_path_buf()];
    while let Some(directory) = pending.pop() {
        crate::worktree_lifecycle::validate_removal_descendant(root, &directory)?;
        for entry in std::fs::read_dir(&directory).map_err(|e| e.to_string())? {
            let path = entry.map_err(|e| e.to_string())?.path();
            let metadata = std::fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
            let key = path_to_js(path.strip_prefix(root).map_err(|e| e.to_string())?);
            let fingerprint = if crate::worktree_lifecycle::is_link_or_reparse(&metadata) {
                validate_removal_link(&path)?;
                format!(
                    "link:{}",
                    std::fs::read_link(&path)
                        .map_err(|e| e.to_string())?
                        .display()
                )
            } else if metadata.is_dir() {
                pending.push(path);
                "directory".into()
            } else if metadata.is_file() {
                let mut options = std::fs::OpenOptions::new();
                options.read(true);
                #[cfg(windows)]
                {
                    use std::os::windows::fs::OpenOptionsExt;
                    options.custom_flags(
                        windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT,
                    );
                }
                #[cfg(unix)]
                {
                    use std::os::unix::fs::OpenOptionsExt;
                    options.custom_flags(libc::O_NOFOLLOW);
                }
                let mut file = options.open(&path).map_err(|e| e.to_string())?;
                let opened = file.metadata().map_err(|e| e.to_string())?;
                if !opened.is_file() || crate::worktree_lifecycle::is_link_or_reparse(&opened) {
                    return Err(
                        "Cleanup blocked: source entry changed while capturing removal".into(),
                    );
                }
                let mut hash = Sha256::new();
                let mut buffer = [0u8; 65536];
                loop {
                    let count = file.read(&mut buffer).map_err(|e| e.to_string())?;
                    if count == 0 {
                        break;
                    }
                    hash.update(&buffer[..count]);
                }
                format!("file:{:x}", hash.finalize())
            } else {
                return Err("Cleanup blocked: unsupported remnant entry".into());
            };
            manifest.insert(key, fingerprint);
        }
    }
    Ok(manifest)
}

fn removal_journal_directory(root: &Path) -> Result<PathBuf, String> {
    crate::worktree_lifecycle::validate_removal_path(root)?;
    let common = git(root, &["rev-parse", "--git-common-dir"])?;
    let common = crate::worktree_lifecycle::canonical_removal_path(&root.join(common.trim()))?;
    let directory = common.join("bycoda-worktree-removals");
    crate::worktree_lifecycle::validate_removal_descendant(&common, &directory)?;
    Ok(directory)
}

struct ValidNativeReceipt {
    file: PathBuf,
    journal: NativeRemovalJournal,
}

struct NativeReceiptScan {
    matching: Vec<ValidNativeReceipt>,
    malformed: Vec<String>,
}

fn is_temp_receipt_file(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext == "tmp" || ext.starts_with("tmp-"))
}

fn malformed_receipts_error(malformed: &[String]) -> String {
    format!(
        "Cleanup blocked: unreadable removal receipt(s) ({})",
        malformed.join("; ")
    )
}

fn scan_native_removal_receipts(root: &Path, path: &Path) -> Result<NativeReceiptScan, String> {
    let directory = removal_journal_directory(root)?;
    let entries = match std::fs::read_dir(&directory) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(NativeReceiptScan {
                matching: Vec::new(),
                malformed: Vec::new(),
            })
        }
        Err(e) => return Err(e.to_string()),
    };
    let mut matching = Vec::new();
    let mut malformed = Vec::new();
    for entry in entries {
        let receipt = entry.map_err(|e| e.to_string())?.path();
        if is_temp_receipt_file(&receipt) {
            continue;
        }
        crate::worktree_lifecycle::validate_removal_descendant(&directory, &receipt)?;
        let name = receipt
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| receipt.display().to_string());
        let bytes = match std::fs::read(&receipt) {
            Ok(bytes) => bytes,
            Err(e) => {
                malformed.push(format!("{name}: {e}"));
                continue;
            }
        };
        let saved: NativeRemovalJournal = match serde_json::from_slice(&bytes) {
            Ok(saved) => saved,
            Err(e) => {
                malformed.push(format!("{name}: {e}"));
                continue;
            }
        };
        if same_path(path, Path::new(&saved.path)) {
            matching.push(ValidNativeReceipt {
                file: receipt,
                journal: saved,
            });
        }
    }
    Ok(NativeReceiptScan {
        matching,
        malformed,
    })
}

fn recover_remnants(root: &Path, path: &Path) -> Result<(), String> {
    let scan = scan_native_removal_receipts(root, path)?;
    if !scan.malformed.is_empty() && !scan.matching.is_empty() {
        log::warn!(
            "Preserving malformed worktree removal receipt(s): {}",
            scan.malformed.join("; ")
        );
    }
    if scan.matching.is_empty() {
        if !scan.malformed.is_empty() {
            return Err(malformed_receipts_error(&scan.malformed));
        }
        return Err("This path is not a registered worktree of this repository".into());
    }
    // Nothing is left to delete. The recovery-branch check below guards removing
    // remnants; a branch deleted later must not keep the receipt (and the startup
    // retry with its Git processes) pending forever.
    if !path.try_exists().map_err(|e| e.to_string())? {
        for receipt in &scan.matching {
            std::fs::remove_file(&receipt.file).map_err(|e| e.to_string())?;
        }
        return Ok(());
    }
    let current = native_removal_manifest(path)?;
    let mut last_error: Option<String> = None;
    for receipt in &scan.matching {
        let saved = &receipt.journal;
        let branch = format!("refs/heads/{}", saved.branch);
        if git(
            root,
            &["rev-parse", "--verify", "--end-of-options", &branch],
        )?
        .trim()
            != saved.head
        {
            last_error = Some("Cleanup blocked: recovery branch changed".into());
            continue;
        }
        if current
            .iter()
            .any(|(entry_path, fingerprint)| saved.manifest.get(entry_path) != Some(fingerprint))
        {
            last_error =
                Some("Cleanup blocked: directory remnants contain new or changed source".into());
            continue;
        }
        remove_remnants(path)?;
        for matched in &scan.matching {
            std::fs::remove_file(&matched.file).map_err(|e| e.to_string())?;
        }
        return Ok(());
    }
    Err(last_error
        .unwrap_or_else(|| "This path is not a registered worktree of this repository".into()))
}

/// Preflight the complete tree before detaching any link. Unknown Windows reparse
/// tags (cloud placeholders, volume mounts, filters, etc.) are never traversed.
fn removal_links(path: &Path) -> Result<Vec<PathBuf>, String> {
    let mut links = Vec::new();
    let mut pending = vec![path.to_path_buf()];
    while let Some(directory) = pending.pop() {
        crate::worktree_lifecycle::validate_removal_descendant(path, &directory)?;
        for entry in std::fs::read_dir(&directory).map_err(|e| e.to_string())? {
            let path = entry.map_err(|e| e.to_string())?.path();
            let metadata = std::fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
            if crate::worktree_lifecycle::is_link_or_reparse(&metadata) {
                validate_removal_link(&path)?;
                links.push(path);
            } else if metadata.is_dir() {
                pending.push(path);
            } else if !metadata.is_file() {
                return Err(format!(
                    "Cleanup blocked: unsupported entry {}",
                    path.display()
                ));
            }
        }
    }
    Ok(links)
}

#[cfg(windows)]
fn validate_removal_link(path: &Path) -> Result<(), String> {
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        FileAttributeTagInfo, GetFileInformationByHandleEx, FILE_ATTRIBUTE_TAG_INFO,
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
    };
    let file = std::fs::OpenOptions::new()
        .access_mode(0)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
        .map_err(|e| format!("Cannot inspect reparse point {}: {e}", path.display()))?;
    let mut info: FILE_ATTRIBUTE_TAG_INFO = unsafe { std::mem::zeroed() };
    let ok = unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FileAttributeTagInfo,
            (&mut info as *mut FILE_ATTRIBUTE_TAG_INFO).cast(),
            std::mem::size_of::<FILE_ATTRIBUTE_TAG_INFO>() as u32,
        )
    };
    if ok == 0 {
        return Err(std::io::Error::last_os_error().to_string());
    }
    // IO_REPARSE_TAG_SYMLINK and IO_REPARSE_TAG_MOUNT_POINT. The latter is
    // accepted only for ordinary drive/UNC junction targets, not volume mounts.
    let target = std::fs::read_link(path).map_err(|e| e.to_string())?;
    let text = target.to_string_lossy().replace('/', "\\").to_lowercase();
    if info.ReparseTag != 0xa000000c
        && !(info.ReparseTag == 0xa0000003 && target.is_absolute() && !text.contains("volume{"))
    {
        return Err(format!(
            "Cleanup blocked: unknown or unsafe reparse point {}",
            path.display()
        ));
    }
    Ok(())
}

#[cfg(not(windows))]
fn validate_removal_link(path: &Path) -> Result<(), String> {
    if !std::fs::symlink_metadata(path)
        .map_err(|e| e.to_string())?
        .file_type()
        .is_symlink()
    {
        return Err(format!(
            "Cleanup blocked: unsupported link {}",
            path.display()
        ));
    }
    Ok(())
}

fn detach_removal_link(root: &Path, path: &Path) -> Result<(), String> {
    crate::worktree_lifecycle::validate_removal_descendant(
        root,
        path.parent().ok_or("Link has no parent")?,
    )?;
    validate_removal_link(path)?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        let metadata = std::fs::symlink_metadata(path).map_err(|e| e.to_string())?;
        if metadata.file_attributes() & 0x10 != 0 {
            return std::fs::remove_dir(path).map_err(|e| e.to_string());
        }
    }
    std::fs::remove_file(path).map_err(|e| e.to_string())
}

fn preserve_removal_evidence(root: &Path, path: &Path) -> Result<(), String> {
    let evidence = path.join("temp");
    match std::fs::symlink_metadata(&evidence) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.to_string()),
        Ok(_) => {}
    }
    let common = git(root, &["rev-parse", "--git-common-dir"])?;
    let common = crate::worktree_lifecycle::canonical_removal_path(&root.join(common.trim()))?;
    let archive = common.join("bycoda-worktree-evidence");
    crate::worktree_lifecycle::validate_removal_descendant(&common, &archive)?;
    if archive.starts_with(path) {
        return Err("Cleanup blocked: evidence archive is inside the worktree".into());
    }
    std::fs::create_dir_all(&archive).map_err(|e| e.to_string())?;
    let destination = archive.join(uuid::Uuid::new_v4().to_string());
    std::fs::rename(&evidence, destination)
        .map_err(|e| format!("Cannot preserve temp evidence: {e}"))
}

/// Retry-safe after Git has unregistered a partially deleted Windows directory.
/// Never use recursive remove_dir_all on a tree containing unchecked reparse points.
fn remove_remnants(path: &Path) -> Result<(), String> {
    let path = crate::worktree_lifecycle::canonical_removal_path(path)?;
    remove_remnants_below(&path, &path)
}

fn remove_remnants_below(root: &Path, path: &Path) -> Result<(), String> {
    crate::worktree_lifecycle::validate_removal_descendant(root, path)?;
    match std::fs::symlink_metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.to_string()),
        Ok(metadata) if !metadata.is_dir() => {
            return Err("Cleanup blocked: worktree remnant is not a directory".into())
        }
        Ok(_) => {}
    }
    for link in removal_links(path)? {
        detach_removal_link(root, &link)?;
    }
    for entry in std::fs::read_dir(path).map_err(|e| e.to_string())? {
        let path = entry.map_err(|e| e.to_string())?.path();
        let metadata = std::fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
        if crate::worktree_lifecycle::is_link_or_reparse(&metadata) {
            return Err("Cleanup blocked: entry changed during removal".into());
        }
        if metadata.is_dir() {
            remove_remnants_below(root, &path)?;
        } else {
            crate::worktree_lifecycle::validate_removal_descendant(root, path.parent().unwrap())?;
            std::fs::remove_file(path)
                .map_err(|e| format!("Cleanup pending; release locked handles and retry: {e}"))?;
        }
    }
    std::fs::remove_dir(path)
        .map_err(|e| format!("Cleanup pending; release locked handles and retry: {e}"))
}

/// Result of a removal. `session_ids` is always empty: the Host owns sessions and
/// detaches the ones that used the folder.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeRemoval {
    session_ids: Vec<String>,
    project_cwd: String,
    /// Set when "delete the branch too" was asked and Git kept the branch.
    #[serde(skip_serializing_if = "Option::is_none")]
    branch_notice: Option<String>,
}

/// Pending removals: worktree path to its project folder, in `worktree-removals.json`.
/// An entry is written before Git runs so an interrupted removal is finished on the next
/// launch, and the folder refuses new processes until then.
#[derive(Default, Serialize, Deserialize)]
struct RemovalJournal {
    removals: std::collections::BTreeMap<String, String>,
}

static JOURNAL_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn journal_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    crate::json_store::state_path(app, "worktree-removals.json")
}

fn change_journal(
    file: &Path,
    change: impl FnOnce(&mut std::collections::BTreeMap<String, String>),
) -> Result<(), String> {
    let _guard = JOURNAL_LOCK
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let mut journal: RemovalJournal = crate::json_store::read(file)?.unwrap_or_default();
    change(&mut journal.removals);
    crate::json_store::write(file, &journal)
}

fn pending_removals(file: &Path) -> Result<Vec<(String, String)>, String> {
    let _guard = JOURNAL_LOCK
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let journal: RemovalJournal = crate::json_store::read(file)?.unwrap_or_default();
    Ok(journal.removals.into_iter().collect())
}

/// Records the removal before Git is touched. An existing entry stays as it is.
fn prepare_removal(file: &Path, path: &Path, project_cwd: &str) -> Result<(), String> {
    change_journal(file, |removals| {
        if !removals.keys().any(|key| same_path(Path::new(key), path)) {
            removals.insert(path_to_js(path), project_cwd.to_owned());
        }
    })
}

fn finish_removal(file: &Path, path: &Path) -> Result<(), String> {
    change_journal(file, |removals| {
        removals.retain(|key, _| !same_path(Path::new(key), path));
    })
}

/// Startup half of removal recovery: only a file read. Every pending worktree
/// refuses new processes until the background pass decides it.
pub(crate) fn block_pending_removals(app: &tauri::AppHandle) -> Result<(), String> {
    for (path, _) in pending_removals(&journal_path(app)?)? {
        crate::worktree_lifecycle::block_removal_recovery(Path::new(&path));
    }
    Ok(())
}

/// Finishes interrupted removals off the launch path. A row that cannot be decided
/// now (missing project, Git failure, busy worktree) stays pending for a later launch.
pub(crate) fn start_removal_recovery(app: &tauri::AppHandle) {
    let app = app.clone();
    let spawned = std::thread::Builder::new()
        .name("worktree-removal-recovery".into())
        .spawn(move || {
            let result = journal_path(&app).and_then(|file| reconcile_removals(&file));
            if let Err(error) = result {
                log::warn!("Worktree cleanup recovery failed: {error}");
            }
        });
    if let Err(error) = spawned {
        log::warn!("worktree removal recovery thread: {error}");
    }
}

fn reconcile_removals(file: &Path) -> Result<(), String> {
    for (path, project) in pending_removals(file)? {
        if let Err(error) = reconcile_removal(file, &path, &project) {
            log::warn!("Worktree cleanup remains pending: {error}");
        }
    }
    Ok(())
}

fn reconcile_removal(file: &Path, path: &str, project: &str) -> Result<(), String> {
    let worktree = Path::new(path);
    let root = Path::new(project);
    // A user removal of the same folder owns it meanwhile; retry next launch.
    let _reservation = crate::worktree_lifecycle::reserve_removal(worktree)?;
    crate::fs::with_git_mutation(root, || {
        match scan_native_removal_receipts(root, worktree) {
            Ok(scan) if !scan.matching.is_empty() => {
                // Registered partial removals need a fresh explicit review;
                // never force through new source changes during startup.
                let registered = list(root)?
                    .iter()
                    .any(|entry| same_path(Path::new(&entry.path), worktree));
                if registered {
                    return Ok(());
                }
                recover_remnants(root, worktree)?;
                crate::worktree_lifecycle::finish_removal_recovery(worktree);
            }
            Ok(scan) if !scan.malformed.is_empty() => {
                // Never treat an unreadable receipt as permission to clear the fence.
                return Err(format!(
                    "Cannot reconcile pending worktree cleanup: {}",
                    malformed_receipts_error(&scan.malformed)
                ));
            }
            Ok(_) => crate::worktree_lifecycle::finish_removal_recovery(worktree),
            Err(error) => {
                return Err(format!(
                    "Cannot reconcile pending worktree cleanup: {error}"
                ))
            }
        }
        finish_removal(file, worktree)
    })
}

/// Removes a registered worktree through the main copy. The journal entry and the
/// process-start fence survive partial failures; startup recovery or an explicit
/// cleanup retry settles them.
fn remove_tracked(
    journal: &Path,
    root: &Path,
    path: &Path,
    force: bool,
) -> Result<WorktreeRemoval, String> {
    let tree = match removal_target(root, path) {
        Ok(tree) => tree,
        Err(error) => {
            if list(root)?
                .iter()
                .any(|entry| same_path(Path::new(&entry.path), path))
            {
                return Err(error);
            }
            let scan = scan_native_removal_receipts(root, path)?;
            if scan.matching.is_empty() {
                if !scan.malformed.is_empty() {
                    return Err(malformed_receipts_error(&scan.malformed));
                }
                return Err(error);
            }
            remove(root, path, force)?;
            finish_removal(journal, path)?;
            let main = list(root)?
                .into_iter()
                .find(|entry| entry.is_main)
                .ok_or("No main working copy found")?;
            return Ok(WorktreeRemoval {
                session_ids: Vec::new(),
                branch_notice: None,
                project_cwd: main.path,
            });
        }
    };
    let worktrees = list(root)?;
    let main = worktrees
        .iter()
        .find(|tree| tree.is_main)
        .ok_or("No main working copy found")?;
    prepare_removal(journal, Path::new(&tree.path), &main.path)?;
    // Use the main copy even if Settings was opened directly on the target.
    if let Err(error) = remove(Path::new(&main.path), path, force) {
        let scan = scan_native_removal_receipts(Path::new(&main.path), path)?;
        if !scan.matching.is_empty() || !scan.malformed.is_empty() {
            // Keep the journal and process-start fence through partial or uncertain failures.
            return Err(error);
        }
        finish_removal(journal, Path::new(&tree.path)).map_err(|cleanup| {
            format!("{error}. The cleanup journal stays until recovery on restart: {cleanup}")
        })?;
        return Err(error);
    }
    if let Err(error) = finish_removal(journal, Path::new(&tree.path)) {
        log::warn!("Worktree removed; recovery journal cleanup will retry on restart: {error}");
    }
    Ok(WorktreeRemoval {
        session_ids: Vec::new(),
        branch_notice: None,
        project_cwd: main.path.clone(),
    })
}

/// Removes the worktree, then optionally deletes its branch with a safe delete (`-d`, never `-D`).
/// A refused delete leaves the branch and reports why; it never fails the removal.
fn remove_with_branch(
    journal: &Path,
    root: &Path,
    path: &Path,
    force: bool,
    delete_branch: bool,
) -> Result<WorktreeRemoval, String> {
    let branch = if delete_branch {
        list(root)?
            .into_iter()
            .find(|entry| same_path(Path::new(&entry.path), path) && !entry.is_main)
            .and_then(|entry| entry.branch)
    } else {
        None
    };
    let mut removed = remove_tracked(journal, root, path, force)?;
    if let Some(branch) = branch {
        let main = Path::new(&removed.project_cwd);
        if let Err(error) = git(main, &["branch", "-d", "--", &branch]) {
            removed.branch_notice = Some(if error.is_empty() {
                format!("Branch {branch} was kept.")
            } else {
                format!("Branch {branch} was kept: {error}")
            });
        }
    }
    Ok(removed)
}

#[tauri::command]
pub async fn git_worktree_remove(
    app: tauri::AppHandle,
    cwd: String,
    path: String,
    force: bool,
    keep_sessions: Option<bool>,
    expected_review: Option<WorktreeRemovalReview>,
    delete_branch: Option<bool>,
) -> Result<WorktreeRemoval, String> {
    // The Host owns sessions; it decides whether sessions may keep using the folder.
    let _ = keep_sessions;
    crate::harness::run_blocking("git_worktree_remove", move || {
        let terminals = app.state::<crate::pty::PtyHost>();
        let journal = journal_path(&app)?;
        let root = expand_home(&cwd);
        crate::fs::with_git_mutation(&root, || {
            let path = expand_home(&path);
            let _reservation = crate::worktree_lifecycle::reserve_removal(&path)?;
            if terminals.has_working_dir(&path) {
                return Err("Close the terminals using this worktree first.".into());
            }
            assert_no_unsaved_editors(&app, &path)?;
            if let Some(expected) = expected_review.as_ref() {
                if force {
                    return Err("Reviewed removal cannot use force".into());
                }
                let current = removal_review(&root, &path, terminals.has_working_dir(&path))?;
                assert_removal_review(expected, &current)?;
            }
            let result = remove_with_branch(
                &journal,
                &root,
                &path,
                force,
                delete_branch.unwrap_or(false),
            );
            invalidate_worktree_probe_cache();
            result
        })
    })
    .await
}

#[tauri::command]
pub async fn git_orchestration_worktree_remove(
    app: tauri::AppHandle,
    cwd: String,
    path: String,
) -> Result<WorktreeRemoval, String> {
    crate::harness::run_blocking("git_orchestration_worktree_remove", move || {
        let terminals = app.state::<crate::pty::PtyHost>();
        let journal = journal_path(&app)?;
        let root = expand_home(&cwd);
        crate::fs::with_git_mutation(&root, || {
            let path = expand_home(&path);
            let _reservation = crate::worktree_lifecycle::reserve_removal(&path)?;
            if terminals.has_working_dir(&path) {
                return Err("Close the terminals using this worktree first.".into());
            }
            assert_no_unsaved_editors(&app, &path)?;
            // Directory retirement must retain the local branch and rescue refs.
            let result = remove_tracked(&journal, &root, &path, true);
            invalidate_worktree_probe_cache();
            result
        })
    })
    .await
}

#[tauri::command(async)]
pub async fn git_orchestration_branch_remove(cwd: String, branch: String) -> Result<(), String> {
    let _ = (cwd, branch);
    // Kept as a compatibility endpoint so older renderers fail safely. Directory
    // retirement grants no authority to delete even an apparently merged branch.
    Err("Branch deletion requires a separate owner-approved review bound to the expected tip and a recovery ref".into())
}

#[cfg(test)]
#[path = "worktrees_tests.rs"]
mod tests;
