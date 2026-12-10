use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use crate::fs::{expand_home, git_stream_output, GIT_LOCAL_TIMEOUT};

const MAX_INDEX_RECORD_BYTES: usize = 64 * 1024;
const TRANSIENT_GIT_RETRY_DELAYS: [Duration; 2] =
    [Duration::from_millis(100), Duration::from_millis(200)];

fn is_fatal_discovery_error(error: &str) -> bool {
    let lower = error.to_ascii_lowercase();
    lower.contains("timed out")
        || lower.contains("retirement is unknown")
        || lower.contains("owner unavailable")
        || lower.contains("could not start git")
        || lower.contains("too large")
        || lower.contains("too many nested submodules")
}

fn is_transient_git_error(error: &str) -> bool {
    if is_fatal_discovery_error(error) {
        return false;
    }
    let lower = error.to_ascii_lowercase();
    lower.contains("index.lock")
        || lower.contains("permission denied")
        || lower.contains("cannot open")
        || lower.contains("unable to read")
        || lower.contains("unable to create")
        || lower.contains("file exists")
        || lower.contains("short read")
        || lower.contains("bad signature")
        || lower.contains("index file smaller than expected")
        || lower.contains("index file corrupt")
        || lower.contains("resource temporarily unavailable")
        || lower.contains("sharing violation")
        || lower.contains("being used by another process")
        || lower.starts_with("git command failed")
}

fn is_invalid_candidate_git_error(error: &str) -> bool {
    let lower = error.to_ascii_lowercase();
    lower.contains("not a git repository")
        || lower.contains("not a valid repository")
        || lower.contains("not point to a valid repository")
        || lower.contains("dubious ownership")
        || lower.contains("not a gitfile")
        || lower.contains("invalid gitfile")
        || lower.contains("bad gitdir")
}

fn resolve_git_toplevel(child: &Path, deadline: Instant) -> Result<Option<PathBuf>, String> {
    let mut attempt = 0usize;
    loop {
        let mut top = Vec::new();
        let checked = git_stream_output(
            child,
            &["rev-parse", "--show-toplevel"],
            deadline,
            true,
            |chunk| {
                if top.len().saturating_add(chunk.len()) > MAX_INDEX_RECORD_BYTES {
                    return Err("Repository path is too large".into());
                }
                top.extend_from_slice(chunk);
                Ok(())
            },
        );
        match checked {
            Ok(()) => {
                let top = String::from_utf8_lossy(&top);
                return Ok(PathBuf::from(top.trim()).canonicalize().ok());
            }
            Err(error) => {
                if is_fatal_discovery_error(&error) {
                    return Err(error);
                }
                if !child.exists()
                    || !child.join(".git").exists()
                    || is_invalid_candidate_git_error(&error)
                {
                    return Ok(None);
                }
                if is_transient_git_error(&error) && attempt < TRANSIENT_GIT_RETRY_DELAYS.len() {
                    let delay = TRANSIENT_GIT_RETRY_DELAYS[attempt];
                    attempt += 1;
                    if Instant::now() + delay < deadline {
                        std::thread::sleep(delay);
                        continue;
                    }
                }
                return Err(error);
            }
        }
    }
}

#[derive(Default)]
struct IndexRecords {
    pending: Vec<u8>,
}

impl IndexRecords {
    fn feed(
        &mut self,
        bytes: &[u8],
        mut record: impl FnMut(&[u8]) -> Result<(), String>,
    ) -> Result<(), String> {
        for part in bytes.split_inclusive(|byte| *byte == 0) {
            let terminated = part.last() == Some(&0);
            let data = if terminated {
                &part[..part.len() - 1]
            } else {
                part
            };
            if self.pending.len().saturating_add(data.len()) > MAX_INDEX_RECORD_BYTES {
                return Err("Git index record is too large".into());
            }
            self.pending.extend_from_slice(data);
            if terminated {
                record(&self.pending)?;
                self.pending.clear();
            }
        }
        Ok(())
    }

    fn finish(self) -> Result<(), String> {
        if self.pending.is_empty() {
            Ok(())
        } else {
            Err("Git index output was incomplete".into())
        }
    }
}

/// Size bounds of the opt-in repository scan. Reaching one ends the scan early
/// with the repositories found so far, reported through `Submodules::limit`.
struct Limits {
    entries: usize,
    directories: usize,
    depth: usize,
    repositories: usize,
}

const LIMITS: Limits = Limits {
    entries: 200_000,
    directories: 10_000,
    depth: 64,
    repositories: 256,
};

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Submodules {
    /// Repository paths relative to the checkout.
    paths: Vec<String>,
    /// The size bound that left part of the tree unscanned; `None` for a complete scan.
    limit: Option<&'static str>,
}

#[tauri::command]
pub async fn git_submodules(
    cwd: String,
    include_repositories: Option<bool>,
) -> Result<serde_json::Value, String> {
    let include_repositories = include_repositories.unwrap_or(false);
    let found = tauri::async_runtime::spawn_blocking(move || {
        list_scan(&expand_home(&cwd), include_repositories, &LIMITS)
    })
    .await
    .map_err(|error| error.to_string())??;
    // Gitlink-only discovery has no size bound to report, so existing clients keep the plain list.
    let wire = if include_repositories {
        serde_json::to_value(found)
    } else {
        serde_json::to_value(found.paths)
    };
    wire.map_err(|error| error.to_string())
}

/// Discover initialized gitlinks without fetching or moving any working tree.
#[cfg(test)]
fn list(cwd: &Path) -> Result<Vec<String>, String> {
    list_options(cwd, false)
}

#[cfg(test)]
fn list_options(cwd: &Path, include_repositories: bool) -> Result<Vec<String>, String> {
    list_scan(cwd, include_repositories, &LIMITS).map(|found| found.paths)
}

fn list_scan(
    cwd: &Path,
    include_repositories: bool,
    limits: &Limits,
) -> Result<Submodules, String> {
    let root = match cwd.canonicalize() {
        Ok(root) => root,
        // A removed checkout has no repositories, like any other vanished path.
        Err(error) if vanished(&error) => {
            return Ok(Submodules {
                paths: Vec::new(),
                limit: None,
            })
        }
        Err(error) => return Err(error.to_string()),
    };
    let deadline = Instant::now() + GIT_LOCAL_TIMEOUT;
    let mut queue = vec![root.clone()];
    let mut seen = HashSet::from([root.clone()]);
    let mut paths = Vec::new();
    let mut index = 0;
    while index < queue.len() {
        let parent = queue[index].clone();
        index += 1;
        let mut attempt = 0usize;
        let scanned = loop {
            let mut parser = IndexRecords::default();
            let result = git_stream_output(
                &parent,
                &["ls-files", "--stage", "-z", "--", "."],
                deadline,
                false,
                |chunk| {
                    parser.feed(chunk, |entry| {
                        let entry = String::from_utf8_lossy(entry);
                        let Some((metadata, path)) = entry.split_once('\t') else {
                            return Err("Git index record is invalid".into());
                        };
                        let fields: Vec<_> = metadata.split(' ').collect();
                        if fields.len() != 3 || !matches!(fields[2], "0" | "1" | "2" | "3") {
                            return Err("Git index record is invalid".into());
                        }
                        if fields[0] != "160000" {
                            return Ok(());
                        }
                        let Ok(child) = parent.join(path).canonicalize() else {
                            return Ok(());
                        };
                        if seen.contains(&child) || !child.join(".git").exists() {
                            return Ok(());
                        }
                        let Ok(relative) = child.strip_prefix(&root) else {
                            return Ok(());
                        };
                        let Some(top) = resolve_git_toplevel(&child, deadline)? else {
                            return Ok(());
                        };
                        if top != child {
                            return Ok(());
                        }
                        if paths.len() >= 256 {
                            return Err("Too many nested submodules".to_string());
                        }
                        paths.push(
                            relative
                                .to_string_lossy()
                                .replace(std::path::MAIN_SEPARATOR, "/"),
                        );
                        seen.insert(child.clone());
                        queue.push(child);
                        Ok(())
                    })
                },
            );
            match result {
                Ok(()) => break parser.finish(),
                Err(error) => {
                    if is_transient_git_error(&error)
                        && parent.exists()
                        && attempt < TRANSIENT_GIT_RETRY_DELAYS.len()
                    {
                        let delay = TRANSIENT_GIT_RETRY_DELAYS[attempt];
                        attempt += 1;
                        if Instant::now() + delay < deadline {
                            std::thread::sleep(delay);
                            continue;
                        }
                    }
                    break Err(error);
                }
            }
        };
        if let Err(error) = scanned {
            if parent == root && !root.exists() {
                return Ok(Submodules {
                    paths: Vec::new(),
                    limit: None,
                });
            }
            // A plain folder has no gitlinks, but may still hold source repositories.
            if parent == root
                && (error.to_ascii_lowercase().contains("not a git repository")
                    || not_a_repository(&root))
            {
                continue;
            }
            if parent != root && (!parent.exists() || !parent.join(".git").exists()) {
                continue;
            }
            return Err(error);
        }
    }
    let limit = if include_repositories {
        discover_repositories(&root, deadline, limits, &mut seen, &mut paths)?
    } else {
        None
    };
    paths.sort();
    Ok(Submodules { paths, limit })
}

/// Agents create and delete files while discovery runs. A path that disappeared
/// between listing and inspection is skipped, not reported as failed discovery.
fn vanished(error: &std::io::Error) -> bool {
    // Windows reports ERROR_DELETE_PENDING (303) for a path whose deletion is in progress.
    error.kind() == std::io::ErrorKind::NotFound
        || (cfg!(windows) && error.raw_os_error() == Some(303))
}

/// `None` when the path vanished; other IO failures still fail discovery.
fn present<T>(result: std::io::Result<T>) -> Result<Option<T>, String> {
    match result {
        Ok(value) => Ok(Some(value)),
        Err(error) if vanished(&error) => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

/// The index stream discards stderr, so a failed root scan asks Git why.
fn not_a_repository(root: &Path) -> bool {
    matches!(
        crate::fs::git_checked(root, &["rev-parse", "--is-inside-work-tree"]),
        Err(error) if error.to_lowercase().contains("not a git repository")
    )
}

const SKIP_DIRECTORIES: &[&str] = &[
    ".git",
    ".hg",
    ".svn",
    "node_modules",
    ".pnpm",
    ".pnpm-store",
    ".yarn",
    ".cache",
    ".next",
    ".nuxt",
    ".output",
    ".turbo",
    ".expo",
    ".artifacts",
    ".local-data",
    ".venv",
    "venv",
    "__pycache__",
    "target",
    "dist",
    "build",
    "coverage",
    "temp",
];

/// True when `<dir>/.git` is a file pointing into `<common dir>/worktrees/<name>`, which is how
/// Git links any worktree (of this repository or another). Submodules point into `modules/`.
fn is_linked_worktree(directory: &Path) -> bool {
    let Ok(text) = std::fs::read_to_string(directory.join(".git")) else {
        return false;
    };
    let Some(gitdir) = text
        .lines()
        .find_map(|line| line.strip_prefix("gitdir:"))
        .map(str::trim)
    else {
        return false;
    };
    let target = directory.join(gitdir);
    let Some(name) = target.file_name() else {
        return false;
    };
    let parent = target.parent().and_then(Path::file_name);
    !name.is_empty()
        && parent.is_some_and(|parent| parent.to_string_lossy().eq_ignore_ascii_case("worktrees"))
}

fn linked(metadata: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    metadata.file_type().is_symlink()
}

/// Read-only opt-in discovery includes ignored source roots, skipping all directory links.
/// A size bound ends the scan with the repositories found so far and names the bound; a
/// deadline or a directory that changed under the scan still fails, because neither says
/// anything about the rest of the tree.
fn discover_repositories(
    root: &Path,
    deadline: Instant,
    limits: &Limits,
    seen: &mut HashSet<PathBuf>,
    paths: &mut Vec<String>,
) -> Result<Option<&'static str>, String> {
    #[cfg(windows)]
    for ancestor in root.ancestors() {
        let Some(metadata) = present(std::fs::symlink_metadata(ancestor))? else {
            return Ok(None);
        };
        if !metadata.is_dir() || linked(&metadata) {
            return Err("Repository discovery directory changed".into());
        }
    }
    let mut queue = vec![(root.to_path_buf(), 0usize)];
    let mut index = 0usize;
    let mut entries = 0usize;
    let mut limit = None;
    while index < queue.len() {
        if Instant::now() >= deadline {
            return Err("Repository discovery timed out".into());
        }
        if index >= limits.directories {
            return Ok(Some("directories"));
        }
        let (directory, depth) = queue[index].clone();
        index += 1;
        // Recheck queued paths at the read boundary; this is not an atomic snapshot.
        let Some(metadata) = present(std::fs::symlink_metadata(&directory))? else {
            continue;
        };
        let Some(canonical) = present(directory.canonicalize())? else {
            continue;
        };
        if !metadata.is_dir()
            || linked(&metadata)
            || canonical != directory
            || !directory.starts_with(root)
        {
            return Err("Repository discovery directory changed".into());
        }
        #[cfg(windows)]
        for ancestor in directory.ancestors() {
            let metadata =
                std::fs::symlink_metadata(ancestor).map_err(|error| error.to_string())?;
            if !metadata.is_dir() || linked(&metadata) {
                return Err("Repository discovery directory changed".into());
            }
            if ancestor == root {
                break;
            }
        }
        let Some(listing) = present(std::fs::read_dir(&directory))? else {
            continue;
        };
        for entry in listing {
            if Instant::now() >= deadline {
                return Err("Repository discovery timed out".into());
            }
            entries += 1;
            if entries > limits.entries {
                return Ok(Some("entries"));
            }
            let Some(entry) = present(entry)? else {
                continue;
            };
            let name = entry.file_name();
            let name = name.to_string_lossy();
            let skip = if cfg!(windows) {
                name.to_ascii_lowercase()
            } else {
                name.into_owned()
            };
            if SKIP_DIRECTORIES.contains(&skip.as_str()) {
                continue;
            }
            let path = entry.path();
            let Some(metadata) = present(std::fs::symlink_metadata(&path))? else {
                continue;
            };
            if !metadata.is_dir() || linked(&metadata) {
                continue;
            }
            if depth >= limits.depth {
                limit.get_or_insert("depth");
                continue;
            }
            let Some(child) = present(path.canonicalize())? else {
                continue;
            };
            if child != path || !child.starts_with(root) {
                continue;
            }
            let git = match std::fs::symlink_metadata(child.join(".git")) {
                Ok(metadata) => Some(metadata),
                Err(error) if vanished(&error) => None,
                Err(error) => return Err(error.to_string()),
            };
            // A linked worktree is another checkout, not a repository of this one: skip it and
            // do not descend into it.
            if git.as_ref().is_some_and(|metadata| metadata.is_file()) && is_linked_worktree(&child)
            {
                continue;
            }
            if git.is_some_and(|metadata| {
                !linked(&metadata) && (metadata.is_file() || metadata.is_dir())
            }) && !seen.contains(&child)
                && resolve_git_toplevel(&child, deadline)?.as_ref() == Some(&child)
            {
                if paths.len() >= limits.repositories {
                    return Ok(Some("repositories"));
                }
                paths.push(
                    child
                        .strip_prefix(root)
                        .map_err(|error| error.to_string())?
                        .to_string_lossy()
                        .replace(std::path::MAIN_SEPARATOR, "/"),
                );
                seen.insert(child.clone());
            }
            queue.push((child, depth + 1));
        }
    }
    Ok(limit)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn index_records_stream_without_retaining_the_index() {
        let mut parser = IndexRecords::default();
        let mut count = 0usize;
        let data = b"100644 abc 0\tfile\0";
        for _ in 0..200_000 {
            for chunk in data.chunks(7) {
                parser
                    .feed(chunk, |record| {
                        assert_eq!(record, b"100644 abc 0\tfile");
                        count += 1;
                        Ok(())
                    })
                    .unwrap();
                assert!(parser.pending.len() < data.len());
            }
        }
        parser.finish().unwrap();
        assert_eq!(count, 200_000);
    }

    #[test]
    fn index_records_reject_oversized_and_truncated_records() {
        let mut parser = IndexRecords::default();
        assert!(parser
            .feed(&vec![b'x'; MAX_INDEX_RECORD_BYTES + 1], |_| Ok(()))
            .is_err());
        let mut parser = IndexRecords::default();
        parser.feed(b"unfinished", |_| Ok(())).unwrap();
        assert!(parser.finish().is_err());
        let mut parser = IndexRecords::default();
        assert!(parser.feed(b"entry\0", |_| Err("stop".into())).is_err());
    }

    struct Fixture(PathBuf);

    impl Fixture {
        fn new() -> Self {
            let path =
                std::env::temp_dir().join(format!("bycoda-submodules-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        fn repo(&self, path: &str) -> PathBuf {
            let dir = self.0.join(path);
            std::fs::create_dir_all(&dir).unwrap();
            run(&dir, &["init", "-q"]);
            run(&dir, &["config", "user.name", "Test"]);
            run(&dir, &["config", "user.email", "test@example.test"]);
            run(&dir, &["config", "commit.gpgsign", "false"]);
            std::fs::write(dir.join("file.txt"), "original\n").unwrap();
            run(&dir, &["add", "file.txt"]);
            run(&dir, &["commit", "-qm", "initial"]);
            dir
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn run(cwd: &Path, args: &[&str]) -> String {
        let output =
            crate::fs::git_cmd_output(crate::fs::git_cmd().arg("-C").arg(cwd).args(args)).unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_owned()
    }

    #[test]
    fn plain_folder_is_empty_and_still_discovers_repositories() {
        let fixture = Fixture::new();
        let plain = fixture.0.join("plain");
        std::fs::create_dir_all(&plain).unwrap();
        // A parent repository above the temporary folder would make this a work tree.
        if !not_a_repository(&plain) {
            return;
        }
        assert_eq!(list(&plain).unwrap(), Vec::<String>::new());
        fixture.repo("plain/app");
        assert_eq!(list_options(&plain, true).unwrap(), vec!["app"]);
    }

    #[test]
    fn large_index_discovers_gitlink_without_gitmodules() {
        use std::io::Write;
        use std::process::Stdio;
        let fixture = Fixture::new();
        let parent = fixture.repo("parent");
        let child = fixture.repo("parent/child");
        let blob = run(&parent, &["rev-parse", "HEAD:file.txt"]);
        let commit = run(&child, &["rev-parse", "HEAD"]);
        let mut command = crate::fs::git_cmd();
        let mut process = command
            .arg("-C")
            .arg(&parent)
            .args(["update-index", "--index-info"])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        {
            let mut input = process.stdin.take().unwrap();
            for index in 0..50_000 {
                writeln!(input, "100644 {blob}\tstaged-{index:05}").unwrap();
            }
            writeln!(input, "160000 {commit}\tchild").unwrap();
        }
        let output = process.wait_with_output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(!parent.join(".gitmodules").exists());
        assert_eq!(list(&parent).unwrap(), vec!["child"]);
    }

    #[test]
    fn discovers_nested_modules_and_skips_uninitialized_without_mutation() {
        let fixture = Fixture::new();
        let source = fixture.repo("source");
        let parent = fixture.repo("parent");
        run(
            &parent,
            &[
                "-c",
                "protocol.file.allow=always",
                "submodule",
                "add",
                "--",
                source.to_str().unwrap(),
                "core pack",
            ],
        );
        let child = parent.join("core pack");
        // A freshly added nested gitlink is discoverable before the parent commits it.
        run(
            &child,
            &[
                "-c",
                "protocol.file.allow=always",
                "submodule",
                "add",
                "--",
                source.to_str().unwrap(),
                "nested",
            ],
        );
        std::fs::write(child.join("file.txt"), "local changes\n").unwrap();
        let before = run(&parent, &["status", "--porcelain"]);
        assert_eq!(
            list(&parent).unwrap(),
            vec!["core pack", "core pack/nested"]
        );
        assert_eq!(before, run(&parent, &["status", "--porcelain"]));
        assert_eq!(
            std::fs::read_to_string(child.join("file.txt")).unwrap(),
            "local changes\n"
        );
        run(&child, &["submodule", "deinit", "-f", "--", "nested"]);
        assert_eq!(list(&parent).unwrap(), vec!["core pack"]);
        assert!(list(&source).unwrap().is_empty());
    }

    #[test]
    fn opt_in_discovers_ignored_repositories_and_gitfiles_without_following_links() {
        let fixture = Fixture::new();
        let parent = fixture.repo("parent");
        let mobile = fixture.repo("parent/mobile");
        let outside = fixture.repo("outside");
        fixture.repo("parent/node_modules/dependency");
        std::fs::write(parent.join(".gitignore"), "mobile/\nnode_modules/\n").unwrap();
        std::fs::write(mobile.join("file.txt"), "independent draft\n").unwrap();
        run(&mobile, &["add", "file.txt"]);
        std::fs::write(mobile.join("file.txt"), "independent unsaved change\n").unwrap();
        let review = parent.join("review-copy");
        run(
            &outside,
            &["worktree", "add", "-qb", "review", review.to_str().unwrap()],
        );
        #[cfg(windows)]
        {
            let mut command = std::process::Command::new("cmd");
            crate::hide_window_console(&mut command);
            let output = crate::fs::git_cmd_output(
                command
                    .args(["/c", "mklink", "/J"])
                    .arg(parent.join("external"))
                    .arg(&outside),
            )
            .unwrap();
            assert!(output.status.success());
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside, parent.join("external")).unwrap();
        let mut seen = HashSet::new();
        let mut paths = Vec::new();
        assert!(discover_repositories(
            &parent.join("external"),
            Instant::now() + GIT_LOCAL_TIMEOUT,
            &LIMITS,
            &mut seen,
            &mut paths
        )
        .unwrap_err()
        .contains("directory changed"));
        let before = run(&parent, &["status", "--porcelain"]);
        let index = run(&mobile, &["diff", "--cached"]);
        assert!(list(&parent).unwrap().is_empty());
        // `review-copy` is a linked worktree of another repository, so it is not a repository here.
        assert_eq!(list_options(&parent, true).unwrap(), vec!["mobile"]);
        assert_eq!(run(&parent, &["status", "--porcelain"]), before);
        assert_eq!(run(&mobile, &["diff", "--cached"]), index);
        assert_eq!(
            std::fs::read_to_string(mobile.join("file.txt")).unwrap(),
            "independent unsaved change\n"
        );
    }

    #[test]
    fn opt_in_skips_nested_linked_worktrees_but_keeps_repositories_and_submodules() {
        let fixture = Fixture::new();
        let source = fixture.repo("source");
        let parent = fixture.repo("parent");
        run(
            &parent,
            &[
                "-c",
                "protocol.file.allow=always",
                "submodule",
                "add",
                "--",
                source.to_str().unwrap(),
                "vendor",
            ],
        );
        fixture.repo("parent/mobile");
        let worktree = parent.join(".claude").join("worktrees").join("x");
        std::fs::create_dir_all(worktree.parent().unwrap()).unwrap();
        run(
            &parent,
            &["worktree", "add", "-qb", "x", worktree.to_str().unwrap()],
        );
        // A repository inside the worktree belongs to that worktree, not to this checkout.
        std::fs::create_dir_all(worktree.join("inner")).unwrap();
        run(&worktree.join("inner"), &["init", "-q"]);
        assert_eq!(
            list_options(&parent, true).unwrap(),
            vec!["mobile", "vendor"]
        );
    }

    #[test]
    fn vanished_paths_are_skipped_instead_of_failing_discovery() {
        let fixture = Fixture::new();
        let parent = fixture.repo("parent");
        let removed = parent.join("removed-worktree");
        assert_eq!(list_options(&removed, true).unwrap(), Vec::<String>::new());
        // A queued directory deleted before it is read, as when an agent cleans up mid-scan.
        let queued = parent.join("scratch");
        std::fs::create_dir_all(&queued).unwrap();
        let queued = queued.canonicalize().unwrap();
        std::fs::remove_dir_all(&queued).unwrap();
        let mut seen = HashSet::new();
        let mut paths = Vec::new();
        discover_repositories(
            &queued,
            Instant::now() + GIT_LOCAL_TIMEOUT,
            &LIMITS,
            &mut seen,
            &mut paths,
        )
        .unwrap();
        assert!(paths.is_empty());
        assert!(present(std::fs::symlink_metadata(&queued))
            .unwrap()
            .is_none());
        assert!(present::<()>(Err(std::io::Error::other("denied"))).is_err());
    }

    #[test]
    fn opt_in_keeps_found_repositories_and_names_the_depth_limit() {
        let fixture = Fixture::new();
        let parent = fixture.repo("parent");
        fixture.repo("parent/mobile");
        let mut nested = parent.clone();
        for _ in 0..66 {
            nested = nested.join("d");
        }
        std::fs::create_dir_all(nested).unwrap();
        let found = list_scan(&parent, true, &LIMITS).unwrap();
        assert_eq!(found.paths, vec!["mobile"]);
        assert_eq!(found.limit, Some("depth"));
    }

    #[test]
    fn opt_in_deadline_still_fails_instead_of_returning_a_partial_list() {
        let fixture = Fixture::new();
        let parent = fixture.repo("parent");
        let mut seen = HashSet::new();
        let mut paths = Vec::new();
        assert!(
            discover_repositories(&parent, Instant::now(), &LIMITS, &mut seen, &mut paths)
                .unwrap_err()
                .contains("timed out")
        );
    }

    #[test]
    fn opt_in_size_limits_keep_repositories_found_before_them() {
        let fixture = Fixture::new();
        // A plain folder keeps the entry count to the three repositories below.
        let plain = fixture.0.join("plain");
        std::fs::create_dir_all(&plain).unwrap();
        for name in ["a", "b", "c"] {
            fixture.repo(&format!("plain/{name}"));
        }
        let scan = |limits: Limits| {
            let root = plain.canonicalize().unwrap();
            let mut seen = HashSet::new();
            let mut paths = Vec::new();
            let limit = discover_repositories(
                &root,
                Instant::now() + GIT_LOCAL_TIMEOUT,
                &limits,
                &mut seen,
                &mut paths,
            )
            .unwrap();
            (limit, paths.len())
        };
        assert_eq!(scan(LIMITS), (None, 3));
        // The third entry crosses the bound; the two before it stay.
        let entries = Limits {
            entries: 2,
            ..LIMITS
        };
        assert_eq!(scan(entries), (Some("entries"), 2));
        // The root scan already found all three before the second queued directory.
        let directories = Limits {
            directories: 2,
            ..LIMITS
        };
        assert_eq!(scan(directories), (Some("directories"), 3));
        let repositories = Limits {
            repositories: 2,
            ..LIMITS
        };
        assert_eq!(scan(repositories), (Some("repositories"), 2));
    }

    #[test]
    fn opt_in_skips_generated_data_and_dependency_stores_but_keeps_ignored_sources() {
        let fixture = Fixture::new();
        let parent = fixture.repo("parent");
        let generated = [
            ".artifacts",
            ".local-data",
            ".pnpm-store",
            ".venv",
            "venv",
            "__pycache__",
        ];
        for name in generated {
            let mut nested = parent.join(name);
            for _ in 0..66 {
                nested = nested.join("d");
            }
            std::fs::create_dir_all(nested).unwrap();
        }
        fixture.repo("parent/mobile");
        let source = fixture.repo("source");
        run(
            &parent,
            &[
                "-c",
                "protocol.file.allow=always",
                "submodule",
                "add",
                "--",
                source.to_str().unwrap(),
                ".artifacts/pinned",
            ],
        );
        std::fs::write(
            parent.join(".gitignore"),
            format!("{}/\nmobile/\n", generated.join("/\n")),
        )
        .unwrap();
        let before = run(&parent, &["status", "--porcelain"]);
        assert_eq!(
            list_options(&parent, true).unwrap(),
            vec![".artifacts/pinned", "mobile"]
        );
        assert_eq!(run(&parent, &["status", "--porcelain"]), before);
    }

    #[test]
    fn opt_in_skips_invalid_or_dangling_nested_git_candidates() {
        let fixture = Fixture::new();
        let parent = fixture.repo("parent");
        fixture.repo("parent/mobile");
        let empty_git = parent.join("scratch-empty-git");
        std::fs::create_dir_all(empty_git.join(".git")).unwrap();
        let dangling = parent.join("dangling-gitfile");
        std::fs::create_dir_all(&dangling).unwrap();
        std::fs::write(dangling.join(".git"), "gitdir: ../does-not-exist\n").unwrap();
        assert_eq!(list_options(&parent, true).unwrap(), vec!["mobile"]);
    }

    #[test]
    fn error_classifiers_distinguish_transient_invalid_and_fatal() {
        assert!(is_transient_git_error(
            "fatal: Unable to create '/repo/.git/index.lock': File exists."
        ));
        assert!(is_transient_git_error("Git command failed (exit code 128)"));
        assert!(!is_transient_git_error("Git output timed out"));
        assert!(is_fatal_discovery_error("Git output timed out"));
        assert!(is_invalid_candidate_git_error(
            "fatal: not a git repository: ../missing"
        ));
        assert!(is_invalid_candidate_git_error(
            "fatal: detected dubious ownership in repository at '/repo'"
        ));
    }

    #[test]
    fn discovers_conflicted_gitlinks_once_with_nested_modules() {
        use std::io::Write;
        use std::process::Stdio;

        let fixture = Fixture::new();
        let source = fixture.repo("source");
        let parent = fixture.repo("parent");
        run(
            &parent,
            &[
                "-c",
                "protocol.file.allow=always",
                "submodule",
                "add",
                "--",
                source.to_str().unwrap(),
                "core pack",
            ],
        );
        let child = parent.join("core pack");
        run(
            &child,
            &[
                "-c",
                "protocol.file.allow=always",
                "submodule",
                "add",
                "--",
                source.to_str().unwrap(),
                "nested",
            ],
        );
        let sha = run(&child, &["rev-parse", "HEAD"]);
        let input = format!(
            "0 {}\tcore pack\n160000 {sha} 1\tcore pack\n160000 {sha} 2\tcore pack\n160000 {sha} 3\tcore pack\n",
            "0".repeat(40)
        );
        let mut command = crate::fs::git_cmd();
        let mut process = command
            .arg("-C")
            .arg(&parent)
            .args(["update-index", "--index-info"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        process
            .stdin
            .take()
            .unwrap()
            .write_all(input.as_bytes())
            .unwrap();
        let output = process.wait_with_output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let before = run(&parent, &["ls-files", "--stage"]);
        assert!(before.contains(&format!("160000 {sha} 1\tcore pack")));
        assert!(!before.contains(&format!("160000 {sha} 0\tcore pack")));
        assert_eq!(
            list(&parent).unwrap(),
            vec!["core pack", "core pack/nested"]
        );
        assert_eq!(run(&parent, &["ls-files", "--stage"]), before);
        run(&child, &["submodule", "deinit", "-f", "--", "nested"]);
        assert_eq!(list(&parent).unwrap(), vec!["core pack"]);
    }
}
