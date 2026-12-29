use super::*;

struct Repo(PathBuf);
impl Drop for Repo {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}
fn repo() -> Repo {
    let dir = std::env::temp_dir().join(format!("bycoda-worktree-test-{}", uuid::Uuid::new_v4()));
    let root = dir.join("repo");
    std::fs::create_dir_all(&root).unwrap();
    git_checked(&root, &["init", "-b", "main"]).unwrap();
    git_checked(
        &root,
        &[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.com",
            "commit",
            "--allow-empty",
            "-m",
            "initial",
        ],
    )
    .unwrap();
    Repo(dir)
}

fn journal() -> PathBuf {
    std::env::temp_dir()
        .join(format!("bycoda-worktree-journal-{}", uuid::Uuid::new_v4()))
        .join("worktree-removals.json")
}

#[test]
fn orphaned_orchestration_cleanup_preserves_unmerged_branch() {
    let repo = repo();
    let root = repo.0.join("repo");
    let branch = "mc/orch-retained";
    let path = repo.0.join("worker");
    git(
        &root,
        &["worktree", "add", "-b", branch, path.to_str().unwrap()],
    )
    .unwrap();
    git(
        &path,
        &[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.com",
            "commit",
            "--allow-empty",
            "-m",
            "unmerged worker result",
        ],
    )
    .unwrap();
    let tip = git(&path, &["rev-parse", "HEAD"]).unwrap();
    git(&root, &["worktree", "remove", path.to_str().unwrap()]).unwrap();
    // Retry the old cleanup endpoint after its directory has already gone.
    let result = tauri::async_runtime::block_on(git_orchestration_branch_remove(
        root.to_string_lossy().into_owned(),
        branch.into(),
    ));
    assert!(
        result.is_err(),
        "directory cleanup must not authorize branch deletion"
    );
    assert_eq!(git(&root, &["rev-parse", branch]).unwrap(), tip);
}

#[test]
fn reviewed_removal_detects_git_and_process_drift() {
    let repo = repo();
    let root = repo.0.join("repo");
    let tree = create(&root, "reviewed", "main", false).unwrap();
    let path = Path::new(&tree.path);
    // Publish the fixture HEAD locally; no network or owner repository is used.
    git_checked(&root, &["update-ref", "refs/remotes/fixture/main", "HEAD"]).unwrap();
    let before = removal_review(&root, path, false).unwrap();
    assert_removal_review(&before, &before).unwrap();
    std::fs::write(path.join("new-file"), "private fixture").unwrap();
    let dirty = removal_review(&root, path, false).unwrap();
    assert!(assert_removal_review(&before, &dirty).is_err());
    assert!(assert_removal_review(&dirty, &dirty).is_err());
    std::fs::remove_file(path.join("new-file")).unwrap();
    let processes = removal_review(&root, path, true).unwrap();
    assert!(assert_removal_review(&processes, &processes).is_err());
    assert!(removal_review(&root, &root, false).is_err());
    git_checked(&root, &["worktree", "lock", &tree.path]).unwrap();
    assert!(removal_review(&root, path, false).is_err());
    assert!(path.exists());
}

#[test]
fn parses_literal_paths_and_worktree_flags() {
    let trees = parse_worktrees("worktree /repo\0HEAD abc\0branch refs/heads/main\0\0worktree /a\nquoted\"path\0HEAD def\0detached\0locked reason\0prunable missing\0\0");
    assert!(trees[0].is_main);
    assert_eq!(trees[1].path, "/a\nquoted\"path");
    assert!(trees[1].locked && trees[1].prunable);
    assert!(!trees[1].is_main);
}

#[test]
fn bounded_map_keeps_order_and_never_exceeds_the_limit() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let active = AtomicUsize::new(0);
    let peak = AtomicUsize::new(0);
    let items: Vec<usize> = (0..12).collect();
    let results = map_bounded(&items, 3, |item| {
        let now = active.fetch_add(1, Ordering::SeqCst) + 1;
        peak.fetch_max(now, Ordering::SeqCst);
        std::thread::sleep(std::time::Duration::from_millis(15));
        active.fetch_sub(1, Ordering::SeqCst);
        item * 2
    })
    .unwrap();
    assert_eq!(
        results,
        items.iter().map(|item| item * 2).collect::<Vec<_>>()
    );
    assert!(peak.load(Ordering::SeqCst) <= 3);
    assert!(map_bounded(&Vec::<usize>::new(), 3, |item| *item)
        .unwrap()
        .is_empty());
}

#[test]
fn worktree_probes_report_dirty_clean_and_missing_in_order() {
    let repo = repo();
    let root = repo.0.join("repo");
    let dirty = create(&root, "probe-dirty", "main", false).unwrap();
    std::fs::write(Path::new(&dirty.path).join("untracked"), "fixture").unwrap();
    let missing = repo.0.join("never-created");
    // More entries than STATUS_PARALLELISM, so results must be reassembled.
    let mut paths = vec![root.clone(), PathBuf::from(&dirty.path), missing];
    paths.extend(std::iter::repeat_n(root.clone(), STATUS_PARALLELISM + 2));
    let probes = map_bounded(&paths, STATUS_PARALLELISM, |path| probe_worktree(path)).unwrap();
    assert_eq!(probes.len(), paths.len());
    assert!(!probes[0].missing && probes[0].dirty == Some(false));
    assert_eq!(probes[1].dirty, Some(true));
    assert!(probes[2].missing && probes[2].dirty.is_none() && probes[2].unpushed.is_none());
    assert!(probes[3..].iter().all(|probe| probe.dirty == Some(false)));
}

#[cfg(windows)]
#[test]
fn removal_deletes_long_paths_without_changing_repository_config() {
    let repo = repo();
    let root = repo.0.join("repo");
    git_checked(&root, &["config", "core.longpaths", "false"]).unwrap();
    let tree = create(&root, "feature/long-path", "main", false).unwrap();
    let path = Path::new(&tree.path);
    // Use an extended path to create the fixture independently of Git's
    // long-path setting, as package managers do for nested dependencies.
    let mut nested = path.canonicalize().unwrap();
    for _ in 0..8 {
        nested.push("nested-dependency-with-a-long-package-name");
    }
    std::fs::create_dir_all(&nested).unwrap();
    let file = nested.join("package.json");
    std::fs::write(&file, "{}").unwrap();
    assert!(file.as_os_str().len() > 260);

    assert!(check_removal(&root, path, false, false).is_err());
    assert!(remove(&root, path, false).is_err());
    assert!(file.exists());
    assert!(list(&root)
        .unwrap()
        .iter()
        .any(|entry| entry.path == tree.path));

    remove(&root, path, true).unwrap();
    assert!(!path.exists());
    assert!(!file.exists());
    assert_eq!(list(&root).unwrap().len(), 1);
    assert_eq!(
        git(&root, &["config", "--get", "core.longpaths"])
            .unwrap()
            .trim(),
        "false"
    );
    assert!(git(
        &root,
        &["rev-parse", "--verify", "refs/heads/feature/long-path"]
    )
    .is_ok());
}

#[test]
fn isolates_changes_and_preserves_branch_on_removal() {
    let repo = repo();
    let root = repo.0.join("repo");
    std::fs::write(root.join("main-only"), "main change").unwrap();
    git_checked(&root, &["add", "main-only"]).unwrap();
    let tree = create(&root, "feature/test", "main", false).unwrap();
    let path = Path::new(&tree.path);
    assert!(!path.join("main-only").exists());
    assert!(git(path, &["diff", "--cached", "--name-only"])
        .unwrap()
        .is_empty());
    std::fs::write(path.join("feature-only"), "feature change").unwrap();
    git_checked(path, &["add", "feature-only"]).unwrap();
    git_checked(
        path,
        &[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.com",
            "commit",
            "-m",
            "feature commit",
        ],
    )
    .unwrap();
    let commit = git(path, &["rev-parse", "HEAD"]).unwrap();
    git_checked(
        &root,
        &[
            "update-ref",
            "refs/bycoda/rewinds/native-removal/rescue-head",
            commit.trim(),
        ],
    )
    .unwrap();
    assert_ne!(commit, git(&root, &["rev-parse", "HEAD"]).unwrap());
    assert_eq!(
        git(&root, &["diff", "--cached", "--name-only"])
            .unwrap()
            .trim(),
        "main-only"
    );
    assert!(!root.join("feature-only").exists());
    std::fs::write(path.join("uncommitted"), "keep unless forced").unwrap();
    assert!(remove(&root, path, false).is_err());
    assert!(path.join("uncommitted").exists());
    assert!(remove(&root, &root, true).is_err());
    remove(&root, path, true).unwrap();
    assert!(root.join("main-only").exists());
    assert_eq!(
        git(&root, &["rev-parse", "--verify", "refs/heads/feature/test"]).unwrap(),
        commit
    );
    assert_eq!(
        git(
            &root,
            &[
                "rev-parse",
                "refs/bycoda/rewinds/native-removal/rescue-head"
            ]
        )
        .unwrap(),
        commit
    );
}

#[cfg(windows)]
fn directory_link(link: &Path, target: &Path) {
    let mut command = Command::new("cmd");
    crate::hide_window_console(&mut command);
    let output = command
        .args(["/c", "mklink", "/J"])
        .arg(link.to_string_lossy().replace('/', "\\"))
        .arg(target.to_string_lossy().replace('/', "\\"))
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
}

#[cfg(unix)]
fn directory_link(link: &Path, target: &Path) {
    std::os::unix::fs::symlink(target, link).unwrap();
}

#[test]
fn worktree_removal_allows_linked_ancestors_and_detaches_dependency_links() {
    let repo = repo();
    let alias = repo.0.join("ancestor");
    directory_link(&alias, &repo.0);
    let root = alias.join("repo");
    let tree = create(&root, "junction-sentinel", "main", false).unwrap();
    let aliased_path = alias.join("repo-worktrees/junction-sentinel");
    let path = aliased_path.as_path();
    assert!(same_path(path, Path::new(&tree.path)));
    let sentinel = repo.0.join("main-node-modules");
    std::fs::create_dir_all(sentinel.join("package")).unwrap();
    std::fs::write(sentinel.join("package/sentinel.txt"), "must survive").unwrap();
    // A Unix directory symlink is a file entry to Git, unlike a Windows
    // junction. Ignore either entry type so this fixture is clean on both.
    std::fs::write(path.join(".gitignore"), "node_modules\ntemp/\n").unwrap();
    git_checked(path, &["add", ".gitignore"]).unwrap();
    git_checked(
        path,
        &[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.com",
            "commit",
            "-m",
            "ignore generated directories",
        ],
    )
    .unwrap();
    directory_link(&path.join("node_modules"), &sentinel);
    std::fs::create_dir_all(path.join("temp/verification")).unwrap();
    std::fs::write(
        path.join("temp/verification/evidence.txt"),
        "retained evidence",
    )
    .unwrap();
    assert!(
        git(path, &["status", "--porcelain", "--untracked-files=all"])
            .unwrap()
            .is_empty()
    );
    remove(&root, path, false).unwrap();
    assert!(!path.exists());
    assert_eq!(
        std::fs::read_to_string(sentinel.join("package/sentinel.txt")).unwrap(),
        "must survive"
    );
    let archives = std::fs::read_dir(root.join(".git/bycoda-worktree-evidence"))
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .collect::<Vec<_>>();
    assert_eq!(archives.len(), 1);
    assert_eq!(
        std::fs::read_to_string(archives[0].join("verification/evidence.txt")).unwrap(),
        "retained evidence"
    );
    assert!(git(&root, &["rev-parse", "refs/heads/junction-sentinel"]).is_ok());
    #[cfg(windows)]
    std::fs::remove_dir(alias).unwrap();
    #[cfg(unix)]
    std::fs::remove_file(alias).unwrap();
}

#[test]
fn worktree_removal_rejects_linked_target_before_touching_external_directory() {
    let repo = repo();
    let sentinel = repo.0.join("sentinel");
    std::fs::create_dir_all(&sentinel).unwrap();
    std::fs::write(sentinel.join("keep"), "retained").unwrap();
    let alias = repo.0.join("alias");
    directory_link(&alias, &sentinel);
    assert!(crate::worktree_lifecycle::reserve_removal(&alias).is_err());
    assert!(remove(&repo.0.join("repo"), &alias, true).is_err());
    assert_eq!(
        std::fs::read_to_string(sentinel.join("keep")).unwrap(),
        "retained"
    );
    #[cfg(windows)]
    std::fs::remove_dir(alias).unwrap();
    #[cfg(unix)]
    std::fs::remove_file(alias).unwrap();
}

#[cfg(windows)]
#[test]
fn worktree_removal_retries_after_a_real_windows_handle_is_released() {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{FILE_SHARE_READ, FILE_SHARE_WRITE};
    let repo = repo();
    let root = repo.0.join("repo");
    let tree = create(&root, "locked-removal", "main", false).unwrap();
    let path = Path::new(&tree.path);
    std::fs::create_dir_all(path.join("generated")).unwrap();
    let locked = path.join("generated/locked.bin");
    std::fs::write(&locked, "handle blocks deletion").unwrap();
    let handle = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .open(&locked)
        .unwrap();
    let file = journal();
    assert!(remove_tracked(&file, &root, path, true).is_err());
    assert_eq!(pending_removals(&file).unwrap().len(), 1);
    assert!(locked.exists());
    assert!(crate::worktree_lifecycle::reserve_spawn(path).is_err());
    assert!(git(&root, &["rev-parse", "refs/heads/locked-removal"]).is_ok());
    // The durable retry journal and process-start fence persist across the failure.
    assert_eq!(pending_removals(&file).unwrap().len(), 1);
    assert!(crate::worktree_lifecycle::reserve_spawn(path).is_err());
    drop(handle);
    remove_tracked(&file, &root, path, true).unwrap();
    assert!(pending_removals(&file).unwrap().is_empty());
    assert!(!path.exists());
    assert!(git(&root, &["rev-parse", "refs/heads/locked-removal"]).is_ok());
}

#[test]
fn worktree_reserved_managed_directory_requires_host_without_native_session() {
    let repo = repo();
    let root = repo.0.join("repo");
    let tree = create(&root, "before-native-persist", "main", false).unwrap();
    let reserved = repo.0.join("wt-123456789abc");
    git(
        &root,
        &["worktree", "move", &tree.path, &path_to_js(&reserved)],
    )
    .unwrap();
    git(
        &reserved,
        &["branch", "-m", "renamed-before-native-persist"],
    )
    .unwrap();
    assert!(check_removal(&root, &reserved, true, false).is_err());
    assert!(remove(&root, &reserved, true).is_err());
    assert!(reserved.exists());
    assert!(git(
        &root,
        &["rev-parse", "refs/heads/renamed-before-native-persist"]
    )
    .is_ok());
}

#[test]
fn worktree_managed_branches_require_authoritative_host_cleanup_even_with_force() {
    let repo = repo();
    let root = repo.0.join("repo");
    for branch in ["by/managed-session", "by/managed-task-1a2b3c4d"] {
        let tree = create(&root, branch, "main", false).unwrap();
        git(
            &root,
            &[
                "config",
                &format!("branch.{branch}.bycodaWorkspace"),
                "ws-1",
            ],
        )
        .unwrap();
        let path = Path::new(&tree.path);
        std::fs::write(path.join("dirty-source"), "retained source").unwrap();
        let error = remove(&root, path, true).unwrap_err();
        assert!(error.contains("Host workspace cleanup plan/apply"));
        assert!(path.join("dirty-source").exists());
        assert!(check_removal(&root, path, true, false).is_err());
    }
}

#[test]
fn worktree_removal_reconciles_only_journaled_unregistered_remnants() {
    let repo = repo();
    let root = repo.0.join("repo");
    let tree = create(&root, "recover-remnants", "main", false).unwrap();
    let path = Path::new(&tree.path);
    let journal = removal_journal_directory(&root).unwrap();
    std::fs::create_dir_all(&journal).unwrap();
    let receipt = journal.join("interrupted.json");
    std::fs::create_dir_all(path.join("nested")).unwrap();
    std::fs::write(path.join("nested/remnant"), "generated").unwrap();
    let saved = NativeRemovalJournal {
        path: tree.path.clone(),
        branch: "recover-remnants".into(),
        head: tree.head.clone(),
        manifest: native_removal_manifest(path).unwrap(),
    };
    std::fs::write(&receipt, serde_json::to_vec(&saved).unwrap()).unwrap();
    git_checked(&root, &["worktree", "remove", "--force", "--", &tree.path]).unwrap();
    // Model Git having unregistered a directory while a Windows handle left
    // contents behind. A later retry must use the durable receipt, not adopt
    // any arbitrary unregistered directory under the managed root.
    std::fs::create_dir_all(path.join("nested")).unwrap();
    std::fs::write(path.join("nested/remnant"), "generated").unwrap();
    std::fs::write(path.join("new-source"), "must not be removed").unwrap();
    assert!(remove(&root, path, false).is_err());
    assert!(path.join("new-source").exists());
    std::fs::remove_file(path.join("new-source")).unwrap();
    remove(&root, path, false).unwrap();
    assert!(!path.exists());
    assert!(!receipt.exists());
    assert!(git(&root, &["rev-parse", "refs/heads/recover-remnants"]).is_ok());
    let unknown = repo.0.join("unknown");
    std::fs::create_dir_all(&unknown).unwrap();
    std::fs::write(unknown.join("keep"), "unknown source").unwrap();
    assert!(remove(&root, &unknown, true).is_err());
    assert!(unknown.join("keep").exists());
}

// Regression: a receipt whose recovery branch was later deleted failed
// `rev-parse --verify` on every launch ("Needed a single revision") although its
// folder was already gone, so the removal stayed pending forever.
#[test]
fn removal_recovery_finishes_a_gone_worktree_whose_branch_was_deleted() {
    let repo = repo();
    let root = repo.0.join("repo");
    let tree = create(&root, "gone-branch", "main", false).unwrap();
    let path = Path::new(&tree.path);
    let journal_dir = removal_journal_directory(&root).unwrap();
    std::fs::create_dir_all(&journal_dir).unwrap();
    let receipt = journal_dir.join("interrupted.json");
    let saved = NativeRemovalJournal {
        path: tree.path.clone(),
        branch: "gone-branch".into(),
        head: tree.head.clone(),
        manifest: native_removal_manifest(path).unwrap(),
    };
    std::fs::write(&receipt, serde_json::to_vec(&saved).unwrap()).unwrap();
    git_checked(&root, &["worktree", "remove", "--force", "--", &tree.path]).unwrap();
    git_checked(&root, &["branch", "-D", "gone-branch"]).unwrap();
    assert!(!path.exists());
    let file = journal();
    prepare_removal(&file, path, &path_to_js(&root)).unwrap();
    reconcile_removals(&file).unwrap();
    assert!(pending_removals(&file).unwrap().is_empty());
    let _ = std::fs::remove_dir_all(file.parent().unwrap());
    assert!(!receipt.exists());
}

#[test]
fn malformed_receipt_and_abandoned_temp_do_not_block_valid_tree_and_fail_closed_for_unresolved() {
    let repo = repo();
    let root = repo.0.join("repo");
    let valid_tree = create(&root, "valid-receipt", "main", false).unwrap();
    let broken_tree = create(&root, "broken-receipt", "main", false).unwrap();
    let valid_path = Path::new(&valid_tree.path);
    let broken_path = Path::new(&broken_tree.path);
    let main = list(&root).unwrap().remove(0).path;

    let journal_dir = removal_journal_directory(&root).unwrap();
    std::fs::create_dir_all(&journal_dir).unwrap();

    // Valid receipt for tree 1, truncated final receipt for tree 2, and abandoned temp file.
    let valid_receipt = journal_dir.join("valid.json");
    let valid_saved = NativeRemovalJournal {
        path: valid_tree.path.clone(),
        branch: "valid-receipt".into(),
        head: valid_tree.head.clone(),
        manifest: native_removal_manifest(valid_path).unwrap(),
    };
    std::fs::write(&valid_receipt, serde_json::to_vec(&valid_saved).unwrap()).unwrap();
    let truncated_receipt = journal_dir.join("truncated.json");
    std::fs::write(&truncated_receipt, "{\"path\":\"").unwrap();
    let abandoned_temp = journal_dir.join("abandoned.tmp-12345678");
    std::fs::write(&abandoned_temp, "{partial").unwrap();

    // Unregister both trees and leave remnants behind on disk.
    git_checked(
        &root,
        &["worktree", "remove", "--force", "--", &valid_tree.path],
    )
    .unwrap();
    git_checked(
        &root,
        &["worktree", "remove", "--force", "--", &broken_tree.path],
    )
    .unwrap();
    std::fs::create_dir_all(valid_path).unwrap();
    std::fs::create_dir_all(broken_path).unwrap();
    std::fs::write(broken_path.join("keep.txt"), "must survive").unwrap();

    let file = journal();
    prepare_removal(&file, valid_path, &main).unwrap();
    prepare_removal(&file, broken_path, &main).unwrap();
    crate::worktree_lifecycle::block_removal_recovery(valid_path);
    crate::worktree_lifecycle::block_removal_recovery(broken_path);

    reconcile_removals(&file).unwrap();

    // Valid tree recovered completely, its receipt removed, its journal row cleared.
    assert!(!valid_path.exists());
    assert!(!valid_receipt.exists());
    // Unresolved tree stays pending, fenced, untouched, and the malformed receipt is preserved.
    assert!(broken_path.join("keep.txt").exists());
    assert!(truncated_receipt.exists());
    assert_eq!(
        pending_removals(&file).unwrap(),
        [(broken_tree.path.clone(), main.clone())]
    );
    assert!(crate::worktree_lifecycle::reserve_spawn(broken_path).is_err());

    // Direct removal of the unresolved tree fails closed with diagnostics and deletes nothing.
    let err = remove_tracked(&file, &root, broken_path, true)
        .err()
        .expect("expected unreadable receipt failure");
    assert!(err.contains("truncated.json"), "expected diagnostic: {err}");
    assert!(broken_path.join("keep.txt").exists());
    assert!(truncated_receipt.exists());
    assert_eq!(
        pending_removals(&file).unwrap(),
        [(broken_tree.path.clone(), main)]
    );

    crate::worktree_lifecycle::finish_removal_recovery(broken_path);
    let _ = std::fs::remove_dir_all(file.parent().unwrap());
}

#[test]
fn abandoned_temp_receipt_alone_does_not_block_untouched_startup_reconciliation() {
    let repo = repo();
    let root = repo.0.join("repo");
    let tree = create(&root, "abandoned-temp-only", "main", false).unwrap();
    let path = Path::new(&tree.path);
    let main = list(&root).unwrap().remove(0).path;

    let journal_dir = removal_journal_directory(&root).unwrap();
    std::fs::create_dir_all(&journal_dir).unwrap();
    std::fs::write(journal_dir.join("in-flight.tmp-deadbeef"), "{partial").unwrap();

    let file = journal();
    prepare_removal(&file, path, &main).unwrap();
    crate::worktree_lifecycle::block_removal_recovery(path);
    reconcile_removals(&file).unwrap();

    // Untouched registered worktree stays on disk, journal and fence clear cleanly.
    assert!(path.exists());
    assert!(pending_removals(&file).unwrap().is_empty());
    assert!(crate::worktree_lifecycle::reserve_spawn(path).is_ok());
    let _ = std::fs::remove_dir_all(file.parent().unwrap());
}

#[test]
fn unregistered_retry_through_alias_or_case_variant_clears_journal_and_fence() {
    let repo = repo();
    let root = repo.0.join("repo");
    let target = create(&root, "retry-alias", "main", false).unwrap();
    let unrelated = create(&root, "keep-unrelated", "main", false).unwrap();
    let target_path = Path::new(&target.path);
    let unrelated_path = Path::new(&unrelated.path);
    let main = list(&root).unwrap().remove(0).path;

    let journal_dir = removal_journal_directory(&root).unwrap();
    std::fs::create_dir_all(&journal_dir).unwrap();
    let receipt = journal_dir.join("retry-alias.json");
    let saved = NativeRemovalJournal {
        path: target.path.clone(),
        branch: "retry-alias".into(),
        head: target.head.clone(),
        manifest: native_removal_manifest(target_path).unwrap(),
    };
    std::fs::write(&receipt, serde_json::to_vec(&saved).unwrap()).unwrap();
    git_checked(
        &root,
        &["worktree", "remove", "--force", "--", &target.path],
    )
    .unwrap();
    std::fs::create_dir_all(target_path).unwrap();

    let alias_parent = repo.0.join("trusted-parent-alias");
    directory_link(&alias_parent, target_path.parent().unwrap());
    let alias_target = alias_parent.join(target_path.file_name().unwrap());

    let file = journal();
    prepare_removal(&file, target_path, &main).unwrap();
    prepare_removal(&file, unrelated_path, &main).unwrap();
    crate::worktree_lifecycle::block_removal_recovery(target_path);

    remove_tracked(&file, &root, &alias_target, false).unwrap();
    assert!(!target_path.exists());
    assert!(!receipt.exists());
    assert_eq!(
        pending_removals(&file).unwrap(),
        [(unrelated.path.clone(), main.clone())]
    );
    // Recreate folder to verify the recovery fence was cleared and does not block spawns.
    std::fs::create_dir_all(target_path).unwrap();
    assert!(crate::worktree_lifecycle::reserve_spawn(target_path).is_ok());

    #[cfg(windows)]
    {
        let case_tree = create(&root, "retry-case", "main", false).unwrap();
        let case_path = Path::new(&case_tree.path);
        let case_receipt = journal_dir.join("retry-case.json");
        let case_saved = NativeRemovalJournal {
            path: case_tree.path.clone(),
            branch: "retry-case".into(),
            head: case_tree.head.clone(),
            manifest: native_removal_manifest(case_path).unwrap(),
        };
        std::fs::write(&case_receipt, serde_json::to_vec(&case_saved).unwrap()).unwrap();
        git_checked(
            &root,
            &["worktree", "remove", "--force", "--", &case_tree.path],
        )
        .unwrap();
        std::fs::create_dir_all(case_path).unwrap();

        let upper_name = case_path
            .file_name()
            .unwrap()
            .to_string_lossy()
            .to_ascii_uppercase();
        let case_variant = case_path.parent().unwrap().join(upper_name);
        prepare_removal(&file, case_path, &main).unwrap();
        crate::worktree_lifecycle::block_removal_recovery(case_path);

        remove_tracked(&file, &root, &case_variant, false).unwrap();
        assert!(!case_path.exists());
        assert!(!case_receipt.exists());
        assert_eq!(
            pending_removals(&file).unwrap(),
            [(unrelated.path.clone(), main)]
        );
        std::fs::create_dir_all(case_path).unwrap();
        assert!(crate::worktree_lifecycle::reserve_spawn(case_path).is_ok());
    }

    let _ = detach_removal_link(&repo.0, &alias_parent);
    let _ = std::fs::remove_dir_all(file.parent().unwrap());
}

#[test]
fn startup_reconciliation_keeps_registered_tree_intact_with_equivalent_alternate_key() {
    let repo = repo();
    let root = repo.0.join("repo");
    let tree = create(&root, "registered-alt-key", "main", false).unwrap();
    let path = Path::new(&tree.path);
    std::fs::write(path.join("keep.txt"), "must remain intact").unwrap();
    let main = list(&root).unwrap().remove(0).path;

    let journal_dir = removal_journal_directory(&root).unwrap();
    std::fs::create_dir_all(&journal_dir).unwrap();
    let receipt = journal_dir.join("registered.json");
    let saved = NativeRemovalJournal {
        path: tree.path.clone(),
        branch: "registered-alt-key".into(),
        head: tree.head.clone(),
        manifest: native_removal_manifest(path).unwrap(),
    };
    std::fs::write(&receipt, serde_json::to_vec(&saved).unwrap()).unwrap();

    let alias_parent = repo.0.join("startup-alias");
    directory_link(&alias_parent, path.parent().unwrap());
    let alt_key = alias_parent.join(path.file_name().unwrap());

    let file = journal();
    prepare_removal(&file, &alt_key, &main).unwrap();
    reconcile_removals(&file).unwrap();

    // Still registered: startup must leave files, registration, receipt and pending row intact.
    assert!(path.join("keep.txt").exists());
    assert!(receipt.exists());
    assert!(list(&root)
        .unwrap()
        .iter()
        .any(|entry| same_path(Path::new(&entry.path), path)));
    assert_eq!(
        pending_removals(&file).unwrap(),
        [(path_to_js(&alt_key), main)]
    );

    let _ = detach_removal_link(&repo.0, &alias_parent);
    let _ = std::fs::remove_dir_all(file.parent().unwrap());
}

#[test]
fn orchestration_worktree_starts_from_the_lead_checkout_contents() {
    let repo = repo();
    let root = repo.0.join("repo");
    std::fs::write(root.join("tracked.txt"), "head\n").unwrap();
    std::fs::write(root.join("deleted.txt"), "delete me\n").unwrap();
    git_checked(&root, &["add", "."]).unwrap();
    git_checked(
        &root,
        &[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.com",
            "commit",
            "-m",
            "files",
        ],
    )
    .unwrap();
    std::fs::write(root.join("tracked.txt"), "lead dirty\n").unwrap();
    std::fs::write(root.join("untracked.txt"), "lead new\n").unwrap();
    std::fs::remove_file(root.join("deleted.txt")).unwrap();

    let tree = create_seeded(&root, "mc/orch-testworker").unwrap();
    let worker = Path::new(&tree.path);
    assert_eq!(
        std::fs::read_to_string(worker.join("tracked.txt")).unwrap(),
        "lead dirty\n"
    );
    assert_eq!(
        std::fs::read_to_string(worker.join("untracked.txt")).unwrap(),
        "lead new\n"
    );
    assert!(!worker.join("deleted.txt").exists());
    assert_eq!(
        create_seeded(&root, "mc/orch-testworker").unwrap().path,
        tree.path
    );

    std::fs::write(root.join("tracked.txt"), "later lead edit\n").unwrap();
    assert!(create_seeded(&root, "mc/orch-testworker").is_err());
    assert_eq!(
        std::fs::read_to_string(worker.join("tracked.txt")).unwrap(),
        "lead dirty\n"
    );
    remove(&root, worker, true).unwrap();
}

#[test]
fn reuses_branches_and_rejects_locked_or_unregistered_paths() {
    let repo = repo();
    let root = repo.0.join("repo");
    git_checked(&root, &["branch", "existing"]).unwrap();
    let tree = create(&root, "existing", "HEAD", true).unwrap();
    assert!(create(&root, "existing", "HEAD", true).is_err());
    assert!(create(&root, "main", "HEAD", true).is_err());
    assert!(create(&root, "bad name", "HEAD", false).is_err());
    assert!(create(&root, "valid", "--help", false).is_err());
    git_checked(&root, &["worktree", "lock", &tree.path]).unwrap();
    assert!(remove(&root, Path::new(&tree.path), true).is_err());
    assert!(remove(&root, &repo.0, true).is_err());
}

#[test]
fn renames_only_temporary_worktree_branches() {
    let repo = repo();
    let root = repo.0.join("repo");
    let tree = create(&root, "by/12345678", "main", false).unwrap();
    let renamed = rename_branch(&root, Path::new(&tree.path), "by/faster-worktrees").unwrap();
    assert_eq!(renamed.branch.as_deref(), Some("by/faster-worktrees"));
    assert!(git(
        &root,
        &["rev-parse", "--verify", "refs/heads/by/faster-worktrees"]
    )
    .is_ok());
    assert!(rename_branch(&root, &root, "by/nope").is_err());

    let regular = create(&root, "feature/manual", "main", false).unwrap();
    assert!(rename_branch(&root, Path::new(&regular.path), "by/should-not-change").is_err());

    // A managed branch is renamed by Host only.
    let managed = create(&root, "by/87654321", "main", false).unwrap();
    git(
        &root,
        &["config", "branch.by/87654321.bycodaWorkspace", "ws-1"],
    )
    .unwrap();
    assert!(rename_branch(&root, Path::new(&managed.path), "by/stolen").is_err());
}

#[test]
fn removal_preflight_is_read_only_and_rejects_blockers() {
    let repo = repo();
    let root = repo.0.join("repo");
    let tree = create(&root, "feature", "main", false).unwrap();
    let path = Path::new(&tree.path);
    std::fs::write(path.join("keep-me"), "local changes").unwrap();
    assert!(check_removal(&root, path, true, true)
        .unwrap_err()
        .contains("terminals"));
    assert!(check_removal(&root, path, false, false).is_err());
    check_removal(&root, path, true, false).unwrap();
    assert!(path.join("keep-me").exists());
    assert_eq!(list(&root).unwrap().len(), 2);
    assert!(check_removal(&root, &root, true, false).is_err());
    assert!(check_removal(&root, &repo.0, true, false).is_err());
    git_checked(&root, &["worktree", "lock", &tree.path]).unwrap();
    assert!(check_removal(&root, path, true, false)
        .unwrap_err()
        .contains("locked"));
    assert!(path.join("keep-me").exists());
}

#[test]
fn startup_recovers_interruptions_before_and_after_git_removal() {
    for git_removed in [false, true] {
        let repo = repo();
        let root = repo.0.join("repo");
        let tree = create(&root, "feature", "main", false).unwrap();
        let main = list(&root).unwrap().remove(0).path;
        let file = journal();
        prepare_removal(&file, Path::new(&tree.path), &main).unwrap();
        if git_removed {
            remove(&root, Path::new(&tree.path), true).unwrap();
        }
        // The journal entry survives the interruption, as after process exit.
        assert_eq!(pending_removals(&file).unwrap().len(), 1);
        reconcile_removals(&file).unwrap();
        if git_removed {
            assert!(!Path::new(&tree.path).exists());
        } else {
            // An untouched, still registered worktree is left for an explicit retry.
            assert!(Path::new(&tree.path).exists());
        }
        assert!(pending_removals(&file).unwrap().is_empty());
        let _ = std::fs::remove_dir_all(file.parent().unwrap());
    }
}

#[test]
fn startup_keeps_unlistable_removals_pending() {
    let repo = repo();
    let missing_root = repo.0.join("moved-project");
    let blocked = repo.0.join("orphan-worktree");
    std::fs::create_dir_all(blocked.join(".git")).unwrap();
    let file = journal();
    prepare_removal(&file, &blocked, &path_to_js(&missing_root)).unwrap();
    assert_eq!(pending_removals(&file).unwrap().len(), 1);
    // The pass settles what it can and leaves an unreachable project for a retry.
    reconcile_removals(&file).unwrap();
    assert_eq!(
        pending_removals(&file).unwrap(),
        [(path_to_js(&blocked), path_to_js(&missing_root))]
    );
    let _ = std::fs::remove_dir_all(file.parent().unwrap());
}

fn branch_exists(root: &Path, branch: &str) -> bool {
    git(
        root,
        &[
            "rev-parse",
            "--verify",
            "--quiet",
            &format!("refs/heads/{branch}"),
        ],
    )
    .is_ok()
}

#[test]
fn delete_branch_removes_a_merged_branch_after_removal() {
    let repo = repo();
    let root = repo.0.join("repo");
    let tree = create(&root, "merged-branch", "main", false).unwrap();
    let removed = remove_with_branch(&journal(), &root, Path::new(&tree.path), true, true).unwrap();
    assert!(!Path::new(&tree.path).exists());
    assert!(!branch_exists(&root, "merged-branch"));
    assert!(removed.branch_notice.is_none());
}

#[test]
fn delete_branch_keeps_an_unmerged_branch_and_reports() {
    let repo = repo();
    let root = repo.0.join("repo");
    let tree = create(&root, "unmerged-branch", "main", false).unwrap();
    git_checked(
        Path::new(&tree.path),
        &[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.com",
            "commit",
            "--allow-empty",
            "-m",
            "unmerged work",
        ],
    )
    .unwrap();
    let removed = remove_with_branch(&journal(), &root, Path::new(&tree.path), true, true).unwrap();
    assert!(!Path::new(&tree.path).exists());
    assert!(branch_exists(&root, "unmerged-branch"));
    assert!(removed.branch_notice.is_some());
}

#[test]
fn removal_keeps_the_branch_by_default() {
    let repo = repo();
    let root = repo.0.join("repo");
    let tree = create(&root, "kept-branch", "main", false).unwrap();
    let removed =
        remove_with_branch(&journal(), &root, Path::new(&tree.path), true, false).unwrap();
    assert!(branch_exists(&root, "kept-branch"));
    assert!(removed.branch_notice.is_none());
}

#[test]
fn removal_journal_is_idempotent_removable_and_reports_corruption() {
    let file = journal();
    let dir = file.parent().unwrap().to_path_buf();
    let path = dir.join("worktree");
    prepare_removal(&file, &path, "/first-project").unwrap();
    prepare_removal(&file, &path, "/second-project").unwrap();
    assert_eq!(
        pending_removals(&file).unwrap(),
        [(path_to_js(&path), "/first-project".to_string())]
    );
    finish_removal(&file, &path).unwrap();
    assert!(pending_removals(&file).unwrap().is_empty());
    std::fs::write(&file, "not json").unwrap();
    assert!(pending_removals(&file).unwrap_err().contains("corrupt"));
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn light_probe_reports_missing_without_git_state() {
    let repo = repo();
    let present = light_probe(&repo.0.join("repo"));
    assert!(!present.missing);
    assert!(present.dirty.is_none() && present.unpushed.is_none());
    let gone = light_probe(&repo.0.join("nope"));
    assert!(gone.missing);
}

#[test]
fn worktree_missing_folder_is_not_mistaken_for_a_managed_workspace() {
    let repo = repo();
    let root = repo.0.join("repo");
    let tree = create(&root, "by/hand-made-gone", "main", false).unwrap();
    let path = std::path::PathBuf::from(&tree.path);
    std::fs::remove_dir_all(&path).unwrap();
    // The marker is read from the repository, so a deleted folder does not fail the check closed.
    assert!(!branch_is_managed(&root, "by/hand-made-gone"));
    if let Err(error) = removal_target(&root, &path) {
        assert!(
            !error.contains("Host workspace cleanup plan/apply"),
            "{error}"
        );
    }
}

#[test]
fn native_removal_refuses_unsaved_editors_and_an_unreadable_answer() {
    assert!(unsaved_editors_verdict(&serde_json::json!({ "openBuffers": [] })).is_ok());
    let unsaved = serde_json::json!({ "openBuffers": [{ "documentId": "a", "path": "/w/a.ts" }] });
    assert!(unsaved_editors_verdict(&unsaved)
        .unwrap_err()
        .contains("unsaved files"));
    // A Host that does not say fails closed instead of reading as "nothing unsaved".
    assert!(unsaved_editors_verdict(&serde_json::json!({})).is_err());
    assert!(unsaved_editors_verdict(&serde_json::json!({ "openBuffers": "none" })).is_err());
}
