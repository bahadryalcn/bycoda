use super::*;

#[test]
fn desktop_removal_lease_refuses_existing_pty_and_fences_new_spawns() {
    use crate::worktree_lifecycle::{release_desktop_removal_lease, reserve_spawn};
    let root = tempfile::tempdir().unwrap();
    let target = root.path().join("target");
    let child = target.join("child");
    std::fs::create_dir_all(&child).unwrap();
    let host = PtyHost::new();
    let lease_id = uuid::Uuid::new_v4().to_string();
    let acquire = |ttl| {
        acquire_desktop_removal_lease(&host, &target, "desktop".into(), lease_id.clone(), ttl)
    };
    #[cfg(windows)]
    let pair = portable_pty::native_pty_system()
        .openpty(portable_pty::PtySize::default())
        .unwrap();
    host.insert(
        "existing".into(),
        Arc::new(LivePty {
            _jump_config: None,
            _http_proxy: None,
            ssh_identity: None,
            shell_integration: None,
            cwd: child.clone(),
            completion_shell: None,
            writer: Mutex::new(Box::new(std::io::sink())),
            #[cfg(unix)]
            master_fd: std::fs::File::open("/dev/null").unwrap(),
            #[cfg(unix)]
            child: None,
            #[cfg(windows)]
            master: Mutex::new(pair.master),
            pid: 0,
            owner: Arc::new(Mutex::new("main".into())),
            output: Arc::default(),
        }),
    );
    assert!(acquire(Duration::from_secs(30)).is_err());
    host.sessions.lock().unwrap().remove("existing");
    acquire(Duration::from_secs(30)).unwrap();
    assert!(reserve_spawn(&child).is_err());
    assert!(reserve_spawn(root.path()).is_ok());
    release_desktop_removal_lease("other", &lease_id);
    assert!(reserve_spawn(&child).is_err());
    release_desktop_removal_lease("desktop", &lease_id);
    assert!(reserve_spawn(&child).is_ok());
    acquire(Duration::ZERO).unwrap();
    assert!(reserve_spawn(&child).is_ok());
}

#[test]
fn cleanup_preview_check_refuses_a_terminal_under_the_folder_and_nothing_else() {
    let root = tempfile::tempdir().unwrap();
    let target = root.path().join("target");
    let child = target.join("child");
    let sibling = root.path().join("sibling");
    for dir in [&child, &sibling] {
        std::fs::create_dir_all(dir).unwrap();
    }
    let host = PtyHost::new();
    assert!(assert_no_desktop_terminals(&host, &target).is_ok());
    // A path the removal could not follow safely is refused before any terminal is looked at.
    assert!(assert_no_desktop_terminals(&host, std::path::Path::new("relative/path")).is_err());
    #[cfg(windows)]
    let pair = portable_pty::native_pty_system()
        .openpty(portable_pty::PtySize::default())
        .unwrap();
    host.insert(
        "open".into(),
        Arc::new(LivePty {
            _jump_config: None,
            _http_proxy: None,
            ssh_identity: None,
            shell_integration: None,
            cwd: child,
            completion_shell: None,
            writer: Mutex::new(Box::new(std::io::sink())),
            #[cfg(unix)]
            master_fd: std::fs::File::open("/dev/null").unwrap(),
            #[cfg(unix)]
            child: None,
            #[cfg(windows)]
            master: Mutex::new(pair.master),
            pid: 0,
            owner: Arc::new(Mutex::new("main".into())),
            output: Arc::default(),
        }),
    );
    assert!(assert_no_desktop_terminals(&host, &target).is_err());
    assert!(assert_no_desktop_terminals(&host, &sibling).is_ok());
}
