use super::*;

fn folder(account_id: &str, updated_at: u64, uid_validity: u32) -> Folder {
    Folder {
        account_id: account_id.into(),
        updated_at,
        uid_validity,
    }
}

fn previews(text: &str) -> Previews {
    Previews::from([(7, text.to_string())])
}

#[test]
fn previews_of_different_accounts_and_folders_never_mix() {
    let mut cache = Cache::new();
    cache.put(folder("a", 1, 1), previews("Shop A"), 0);
    cache.put(folder("b", 1, 1), previews("Shop B"), 0);
    assert_eq!(cache.get(&folder("a", 1, 1)), previews("Shop A"));
    assert_eq!(cache.get(&folder("b", 1, 1)), previews("Shop B"));
    // Another UIDVALIDITY, or another mailbox saved for the same account.
    assert!(cache.get(&folder("a", 1, 2)).is_empty());
    assert!(cache.get(&folder("a", 2, 1)).is_empty());
}

#[test]
fn an_account_keeps_only_its_last_load() {
    let mut cache = Cache::new();
    for uid_validity in 0..1_000 {
        cache.put(folder("a", 1, uid_validity), previews("Shop"), 0);
    }
    assert_eq!(cache.folders.len(), 1);
}

#[test]
fn forgotten_previews_do_not_come_back_from_a_late_load() {
    let mut cache = Cache::new();
    let started = cache.version();
    cache.put(folder("a", 1, 1), previews("Shop A"), started);
    cache.put(folder("b", 1, 1), previews("Shop B"), started);
    cache.forget(Some("a"));
    assert!(cache.get(&folder("a", 1, 1)).is_empty());
    assert_eq!(cache.get(&folder("b", 1, 1)), previews("Shop B"));
    cache.put(folder("a", 1, 1), previews("Shop A"), started);
    assert!(cache.get(&folder("a", 1, 1)).is_empty());
    // A lock forgets every account, also for loads of accounts without previews yet.
    let started = cache.version();
    cache.forget(None);
    assert!(cache.folders.is_empty());
    cache.put(folder("c", 1, 1), previews("Shop C"), started);
    assert!(cache.folders.is_empty());
}
