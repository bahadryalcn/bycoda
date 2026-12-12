use super::*;
use serde_json::json;

fn temp_root() -> PathBuf {
    let root = std::env::temp_dir().join(format!(
        "bycoda-inbox-cache-{}",
        uuid::Uuid::new_v4().simple()
    ));
    test_keys::set(&root, None);
    root
}

fn list() -> serde_json::Value {
    json!({ "items": [{ "provider": "jira", "title": "Fix login", "number": 42 }], "limited": [] })
}

fn files(root: &Path) -> Vec<PathBuf> {
    fs::read_dir(root)
        .map(|entries| entries.flatten().map(|entry| entry.path()).collect())
        .unwrap_or_default()
}

#[test]
fn external_account_switch_invalidates_reads_and_pending_writes() {
    let dir = temp_root();
    fs::create_dir_all(&dir).unwrap();
    let a = account_binding(&dir, Some("first")).unwrap();
    let b = account_binding(&dir, Some("second")).unwrap();
    assert_ne!(a, b);
    assert_ne!(write_ticket(0, &a), write_ticket(0, &b));
    assert_ne!(write_ticket(0, &a), write_ticket(1, &a));
    fs::write(dir.join("linear-token"), "changed").unwrap();
    assert_ne!(a, account_binding(&dir, Some("first")).unwrap());
    remove_dir(&dir);
}

#[test]
fn round_trips_only_for_the_same_identity_and_scope() {
    let root = temp_root();
    let fence = current_fence(&root);
    save(&root, "jira:site/a", "scope-1", fence, list());
    let cached = load(&root, "jira:site/a", "scope-1").expect("snapshot");
    assert_eq!(cached.value, list());
    assert!(cached.saved_at > 0);
    assert!(load(&root, "jira:site/a", "scope-2").is_none());
    // Another account never opens the record, which is then deleted.
    assert!(load(&root, "jira:site/b", "scope-1").is_none());
    assert!(files(&root).is_empty());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn only_ciphertext_reaches_the_disk() {
    let root = temp_root();
    save(
        &root,
        "identity",
        "secret-scope",
        current_fence(&root),
        list(),
    );
    let stored = files(&root);
    assert_eq!(stored.len(), 1);
    let bytes = fs::read(&stored[0]).unwrap();
    assert!(bytes.starts_with(MAGIC));
    let text = String::from_utf8_lossy(&bytes);
    assert!(!text.contains("Fix login"));
    assert!(!text.contains("identity"));
    assert!(!stored[0].to_string_lossy().contains("secret-scope"));
    let _ = fs::remove_dir_all(root);
}

#[test]
fn purge_deletes_records_and_drops_writes_that_started_before_it() {
    let root = temp_root();
    let before = current_fence(&root);
    save(&root, "identity", "scope", before, list());
    purge(&root);
    assert!(load(&root, "identity", "scope").is_none());
    save(&root, "identity", "scope", before, list());
    assert!(files(&root).is_empty(), "a late write must not land");
    save(&root, "identity", "scope", current_fence(&root), list());
    assert!(load(&root, "identity", "scope").is_some());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn unprotected_key_keeps_the_cache_memory_only() {
    let root = temp_root();
    test_keys::set(&root, Some(test_keys::State::Unavailable));
    save(&root, "identity", "scope", current_fence(&root), list());
    assert!(files(&root).is_empty());
    assert!(load(&root, "identity", "scope").is_none());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn a_lost_key_discards_records_that_can_never_open() {
    let root = temp_root();
    save(&root, "identity", "scope", current_fence(&root), list());
    assert_eq!(files(&root).len(), 1);
    test_keys::set(&root, None);
    assert!(load(&root, "identity", "scope").is_none());
    assert!(files(&root).is_empty());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn damaged_records_are_deleted_and_oversized_lists_are_skipped() {
    let root = temp_root();
    save(&root, "identity", "scope", current_fence(&root), list());
    let path = files(&root).remove(0);
    let mut bytes = fs::read(&path).unwrap();
    let last = bytes.len() - 1;
    bytes[last] ^= 0xff;
    fs::write(&path, bytes).unwrap();
    assert!(load(&root, "identity", "scope").is_none());
    assert!(!path.exists());
    let huge = json!({ "items": ["x".repeat(MAX_RECORD_BYTES)] });
    save(&root, "identity", "scope", current_fence(&root), huge);
    assert!(files(&root).is_empty());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn old_records_expire() {
    let now = now_ms();
    assert!(fresh(now, now));
    assert!(!fresh(now - MAX_AGE_MS, now));
    assert!(!fresh(now + 120_000, now));
}

#[test]
fn keeps_the_newest_lists_within_the_count_bound() {
    let root = temp_root();
    for index in 0..(MAX_LISTS + 3) {
        save(
            &root,
            "identity",
            &format!("scope-{index}"),
            current_fence(&root),
            list(),
        );
    }
    assert_eq!(files(&root).len(), MAX_LISTS);
    let newest = format!("scope-{}", MAX_LISTS + 2);
    assert!(load(&root, "identity", &newest).is_some());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn rejects_empty_or_oversized_identity_and_scope() {
    assert!(valid_input("", "scope").is_err());
    assert!(valid_input("identity", "").is_err());
    assert!(valid_input(&"x".repeat(MAX_IDENTITY_BYTES + 1), "scope").is_err());
    assert!(valid_input("identity", &"x".repeat(MAX_SCOPE_BYTES + 1)).is_err());
    assert!(valid_input("identity", "scope").is_ok());
}
