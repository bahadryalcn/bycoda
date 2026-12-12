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
fn restart_recovers_only_headers_and_previews_under_the_same_uid_validity() {
    let mut cache = Cache::new();
    let key = folder("work", 2, 9);
    let mail = Fetched {
        uid: 7,
        sections: vec![
            ("BODY[HEADER]".into(), vec![255, 0]),
            ("BODY[]".into(), vec![99]),
        ],
        ..Default::default()
    };
    cache.remember_headers(key.clone(), &[mail], 0);
    cache.put(key.clone(), previews("Hi"), 0);
    assert!(cache.checkpoint("work", 1).is_none());
    let bytes = serde_json::to_vec(&cache.checkpoint("work", 2).unwrap()).unwrap();
    let mut restarted = Cache::new();
    restarted.resume("work", 2, serde_json::from_slice(&bytes).unwrap(), 0);
    assert_eq!(restarted.get(&key), previews("Hi"));
    assert_eq!(
        restarted.headers(&key)[&7].sections,
        vec![("BODY[HEADER]".into(), vec![255, 0])]
    );
    assert!(restarted.headers(&folder("work", 2, 10)).is_empty());
    restarted.forget(None);
    restarted.resume("work", 2, serde_json::from_slice(&bytes).unwrap(), 0);
    assert!(restarted.headers(&key).is_empty());
}

#[test]
fn header_cache_is_scoped_bounded_and_fenced_on_clear() {
    let mut cache = Cache::new();
    let key = folder("a", 1, 1);
    let mail = Fetched {
        uid: 3,
        sections: vec![("BODY[HEADER]".into(), vec![1]), ("BODY[]".into(), vec![2])],
        ..Default::default()
    };
    cache.remember_headers(key.clone(), std::slice::from_ref(&mail), 0);
    assert_eq!(cache.headers(&key)[&3].sections.len(), 1);
    assert!(cache.headers(&folder("b", 1, 1)).is_empty());
    assert!(cache.headers(&folder("a", 2, 1)).is_empty());
    assert!(cache.headers(&folder("a", 1, 2)).is_empty());
    cache.forget(Some("a"));
    cache.remember_headers(key.clone(), &[mail], 0);
    assert!(cache.headers(&key).is_empty());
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
