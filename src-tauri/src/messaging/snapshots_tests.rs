use super::*;
use crate::messaging::types::Secret;
use serde_json::json;

struct Fixture {
    _dir: tempfile::TempDir,
    store: Store,
    account: Account,
}

fn fixture() -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::new(dir.path());
    let account = Account {
        id: "mail-1".into(),
        provider: Provider::Email,
        label: "Mail".into(),
        identity: "me@example.test".into(),
        config: json!({"imapHost": "imap.example.test"}),
        created_at: 1,
        updated_at: 10,
    };
    store
        .write_accounts(std::slice::from_ref(&account))
        .unwrap();
    let mut secret = Secret::new();
    secret.insert("password".into(), json!("app-password"));
    store.write_secret(&account.id, &secret).unwrap();
    test_keys::set(&root(&store), Some(test_keys::State::Present(vec![7; 32])));
    Fixture {
        _dir: dir,
        store,
        account,
    }
}

fn thread(id: &str) -> Thread {
    Thread {
        id: id.into(),
        account_id: "mail-1".into(),
        provider: Provider::Email,
        title: "Quarterly private subject".into(),
        participants: vec!["Ada".into()],
        preview: "secret preview text".into(),
        updated_at: 5,
        unread: true,
        url: None,
    }
}

fn message(id: &str, html: &str) -> Message {
    Message {
        id: id.into(),
        thread_id: "t1".into(),
        author: "Ada".into(),
        author_address: Some("ada@example.test".into()),
        body: "private body text".into(),
        email_content: Some(EmailContent {
            html: html.into(),
            inline_images: vec![super::super::types::EmailInlineImage {
                content_id: "logo".into(),
                data_url: "data:image/png;base64,AAAA".into(),
            }],
        }),
        reply_to: Vec::new(),
        at: 3,
        outbound: false,
        attachments: vec![Attachment {
            name: "report.pdf".into(),
            size: Some(12),
        }],
    }
}

fn files(dir: &Path) -> Vec<Vec<u8>> {
    let mut found = Vec::new();
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        if entry.path().is_dir() {
            found.extend(files(&entry.path()));
        } else {
            found.push(fs::read(entry.path()).unwrap());
        }
    }
    found
}

fn contains(haystack: &[u8], needle: &str) -> bool {
    haystack
        .windows(needle.len())
        .any(|window| window == needle.as_bytes())
}

#[test]
fn list_and_page_round_trip_without_plaintext_or_inline_images() {
    let fx = fixture();
    let fence = fence(&fx.store, &fx.account.id);
    save_threads(&fx.store, &fx.account, fence, &[thread("t1")]);
    let page = MessagePage {
        messages: vec![message("m1", "<p>private html</p>")],
        earlier: Some("41".into()),
    };
    save_page(&fx.store, &fx.account, fence, "t1", &page);

    let threads = cached_threads(&fx.store, "mail-1", 10).unwrap();
    assert_eq!(threads.threads, vec![thread("t1")]);
    let cached = cached_page(&fx.store, "mail-1", 10, "t1").unwrap();
    assert_eq!(cached.page.earlier.as_deref(), Some("41"));
    let restored = &cached.page.messages[0];
    assert_eq!(restored.body, "private body text");
    assert_eq!(restored.attachments[0].name, "report.pdf");
    let content = restored.email_content.as_ref().unwrap();
    assert_eq!(content.html, "<p>private html</p>");
    assert!(content.inline_images.is_empty());

    let stored = files(&root(&fx.store));
    assert_eq!(stored.len(), 2);
    for bytes in stored {
        assert!(bytes.starts_with(MAGIC));
        for plain in [
            "private",
            "secret preview",
            "Quarterly",
            "ada@example",
            "AAAA",
        ] {
            assert!(
                !contains(&bytes, plain),
                "plaintext {plain} reached the disk"
            );
        }
    }
    assert!(cached_page(&fx.store, "mail-1", 10, "other").is_none());
}

#[test]
fn changed_revision_identity_or_missing_credentials_never_open() {
    let fx = fixture();
    save_threads(
        &fx.store,
        &fx.account,
        fence(&fx.store, &fx.account.id),
        &[thread("t1")],
    );
    assert!(cached_threads(&fx.store, "mail-1", 9).is_none());

    // Same revision but another verified identity: the binding no longer matches.
    let mut other = fx.account.clone();
    other.identity = "someone@example.test".into();
    fx.store.write_accounts(&[other]).unwrap();
    assert!(cached_threads(&fx.store, "mail-1", 10).is_none());

    let fx = fixture();
    save_threads(
        &fx.store,
        &fx.account,
        fence(&fx.store, &fx.account.id),
        &[thread("t1")],
    );
    fx.store.delete_secret("mail-1").unwrap();
    assert!(cached_threads(&fx.store, "mail-1", 10).is_none());
}

#[test]
fn purge_fences_late_writes_and_removes_files() {
    let fx = fixture();
    let early = fence(&fx.store, &fx.account.id);
    save_threads(&fx.store, &fx.account, early, &[thread("t1")]);
    purge(&fx.store, Some(&fx.account.id));
    assert!(cached_threads(&fx.store, "mail-1", 10).is_none());
    // A read that started before the purge lands afterwards: dropped.
    save_threads(&fx.store, &fx.account, early, &[thread("t1")]);
    assert!(cached_threads(&fx.store, "mail-1", 10).is_none());

    let before_lock = fence(&fx.store, &fx.account.id);
    save_threads(&fx.store, &fx.account, before_lock, &[thread("t1")]);
    purge(&fx.store, None);
    assert!(files(&root(&fx.store)).is_empty());
    save_page(
        &fx.store,
        &fx.account,
        before_lock,
        "t1",
        &MessagePage {
            messages: vec![message("m1", "")],
            earlier: None,
        },
    );
    assert!(cached_page(&fx.store, "mail-1", 10, "t1").is_none());

    let after = fence(&fx.store, &fx.account.id);
    save_threads(&fx.store, &fx.account, after, &[thread("t1")]);
    assert!(cached_threads(&fx.store, "mail-1", 10).is_some());
}

#[test]
fn a_write_from_an_older_revision_is_dropped() {
    let fx = fixture();
    let fence = fence(&fx.store, &fx.account.id);
    let mut newer = fx.account.clone();
    newer.updated_at = 11;
    fx.store.write_accounts(&[newer]).unwrap();
    save_threads(&fx.store, &fx.account, fence, &[thread("t1")]);
    assert!(files(&root(&fx.store)).is_empty());
}

#[test]
fn unavailable_key_stays_memory_only_and_lost_key_discards_records() {
    let fx = fixture();
    test_keys::set(&root(&fx.store), Some(test_keys::State::Unavailable));
    save_threads(
        &fx.store,
        &fx.account,
        fence(&fx.store, &fx.account.id),
        &[thread("t1")],
    );
    assert!(files(&root(&fx.store)).is_empty());

    test_keys::set(
        &root(&fx.store),
        Some(test_keys::State::Present(vec![1; 32])),
    );
    save_threads(
        &fx.store,
        &fx.account,
        fence(&fx.store, &fx.account.id),
        &[thread("t1")],
    );
    assert!(cached_threads(&fx.store, "mail-1", 10).is_some());

    // The credential store lost the key: the records can never open and are deleted.
    test_keys::set(&root(&fx.store), None);
    assert!(cached_threads(&fx.store, "mail-1", 10).is_none());
    assert!(files(&root(&fx.store)).is_empty());

    // A new key is created on the next write, and that first write is kept.
    save_threads(
        &fx.store,
        &fx.account,
        fence(&fx.store, &fx.account.id),
        &[thread("t1")],
    );
    assert!(cached_threads(&fx.store, "mail-1", 10).is_some());
}

#[test]
fn corrupt_wrong_key_or_expired_records_are_deleted() {
    let fx = fixture();
    save_threads(
        &fx.store,
        &fx.account,
        fence(&fx.store, &fx.account.id),
        &[thread("t1")],
    );
    let path = root(&fx.store).join("mail-1").join(LIST_FILE);
    let mut bytes = fs::read(&path).unwrap();
    let last = bytes.len() - 1;
    bytes[last] ^= 1;
    fs::write(&path, &bytes).unwrap();
    assert!(cached_threads(&fx.store, "mail-1", 10).is_none());
    assert!(!path.exists());

    let key = make_key(&[7; 32]).unwrap();
    let aad = binding(&fx.account, LIST_FILE).unwrap();
    let expired = Record::Threads {
        checkpoint: None,
        saved_at: now_ms() - MAX_AGE_MS - 1,
        threads: stored_threads(&[thread("t1")]),
    };
    fs::write(
        &path,
        seal(&key, &aad, serde_json::to_vec(&expired).unwrap()).unwrap(),
    )
    .unwrap();
    assert!(cached_threads(&fx.store, "mail-1", 10).is_none());
    assert!(!path.exists());
}

#[test]
fn pages_are_bounded_by_count_and_oversized_html_is_dropped() {
    let fx = fixture();
    let fence = fence(&fx.store, &fx.account.id);
    for index in 0..(MAX_PAGES + 3) {
        let id = format!("t{index}");
        save_page(
            &fx.store,
            &fx.account,
            fence,
            &id,
            &MessagePage {
                messages: vec![message("m", "")],
                earlier: None,
            },
        );
    }
    assert!(files(&root(&fx.store).join("mail-1")).len() <= MAX_PAGES);
    let last = format!("t{}", MAX_PAGES + 2);
    assert!(cached_page(&fx.store, "mail-1", 10, &last).is_some());

    let huge = "x".repeat(MAX_RECORD_BYTES);
    save_page(
        &fx.store,
        &fx.account,
        fence,
        "big",
        &MessagePage {
            messages: vec![message("m", &huge)],
            earlier: None,
        },
    );
    let big = cached_page(&fx.store, "mail-1", 10, "big").unwrap();
    assert!(big.page.messages[0].email_content.is_none());
    assert_eq!(big.page.messages[0].body, "private body text");
}

#[test]
fn orphaned_account_folders_are_removed() {
    let fx = fixture();
    save_threads(
        &fx.store,
        &fx.account,
        fence(&fx.store, &fx.account.id),
        &[thread("t1")],
    );
    purge_orphans(&fx.store, &[]);
    assert!(files(&root(&fx.store)).is_empty());
}

#[test]
fn slack_is_encrypted_and_cannot_be_opened_as_mail() {
    let fx = fixture();
    let mut slack = fx.account.clone();
    slack.provider = Provider::Slack;
    fx.store
        .write_accounts(std::slice::from_ref(&slack))
        .unwrap();
    let mut channel = thread("C123");
    channel.provider = Provider::Slack;
    channel.title = "#private-design".into();
    save_threads(&fx.store, &slack, fence(&fx.store, &slack.id), &[channel]);
    let saved = cached_threads(&fx.store, &slack.id, 10).unwrap();
    assert_eq!(saved.threads[0].provider, Provider::Slack);
    assert!(!files(&root(&fx.store))
        .iter()
        .any(|bytes| contains(bytes, "#private-design")));
    fx.store.write_accounts(&[fx.account]).unwrap();
    assert!(cached_threads(&fx.store, &slack.id, 10).is_none());
}

#[test]
fn other_providers_are_never_saved() {
    let fx = fixture();
    let mut slack = fx.account.clone();
    slack.provider = Provider::Teams;
    save_threads(
        &fx.store,
        &slack,
        fence(&fx.store, &slack.id),
        &[thread("t1")],
    );
    assert!(files(&root(&fx.store)).is_empty());
}

#[test]
fn an_owner_change_updates_the_saved_list_but_keeps_newer_mail() {
    let fx = fixture();
    let fence = fence(&fx.store, &fx.account.id);
    let mut newer = thread("newer");
    newer.updated_at = 9;
    save_threads(&fx.store, &fx.account, fence, &[thread("old"), newer]);
    let changed: Vec<ThreadTarget> = ["old", "newer"]
        .map(|id| ThreadTarget {
            thread_id: id.into(),
            through: 5,
        })
        .to_vec();
    let saved = || {
        cached_threads(&fx.store, &fx.account.id, 10)
            .unwrap()
            .threads
            .into_iter()
            .map(|thread| (thread.id, thread.unread))
            .collect::<Vec<_>>()
    };
    settle_threads(&fx.store, &fx.account, fence, &changed, false);
    assert_eq!(saved(), [("old".into(), false), ("newer".into(), true)]);
    settle_threads(&fx.store, &fx.account, fence, &changed, true);
    assert_eq!(saved(), [("newer".into(), true)]);
}
