//! Protected Mail and Slack lists and newest pages of opened conversations.
//!
//! Each record is sealed with AES-256-GCM under a key kept in the OS credential store and bound
//! to the account id, revision, identity, record kind and thread, so a record never opens for a
//! changed account. Only ciphertext reaches the disk. Attachment content and inline images are
//! skipped; credentials and drafts never enter. Records are bounded by age, count and bytes. When
//! the key cannot be protected the cache stays memory-only. Removal, reconnection and lock purge
//! an account (or all accounts) and advance a fence, so a write from a read that started earlier
//! is dropped. `BYCODA_MESSAGING_SNAPSHOTS=off` switches the cache off and deletes it on use.

use super::email::previews;
use super::store::{valid_id, write_atomic, Store, STORE_LOCK};
use super::types::{
    now_ms, Account, Attachment, EmailContent, Message, MessagePage, Provider, Thread, ThreadTarget,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use ring::{
    aead,
    rand::{SecureRandom, SystemRandom},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

const MAGIC: &[u8] = b"BYMS1";
const MAX_AGE_MS: u64 = 14 * 24 * 60 * 60 * 1000;
const MAX_THREADS: usize = 200;
const MAX_PAGES: usize = 50;
const MAX_RECORD_BYTES: usize = 2 * 1024 * 1024;
const MAX_ACCOUNT_BYTES: u64 = 16 * 1024 * 1024;
const MAX_CURSOR_BYTES: usize = 2048;
const LIST_FILE: &str = "threads.list";
const PAGE_EXTENSION: &str = "page";

/// Purge generations per data folder. The mutex also serializes every snapshot write and purge.
#[derive(Default)]
struct Fences {
    global: HashMap<PathBuf, u64>,
    accounts: HashMap<(PathBuf, String), u64>,
}

impl Fences {
    fn current(&self, scope: &Path, account_id: &str) -> Fence {
        let scope = scope.to_path_buf();
        Fence {
            global: self.global.get(&scope).copied().unwrap_or(0),
            account: self
                .accounts
                .get(&(scope, account_id.to_owned()))
                .copied()
                .unwrap_or(0),
        }
    }
}

static FENCES: std::sync::LazyLock<Mutex<Fences>> = std::sync::LazyLock::new(Default::default);

/// Read before provider work starts; a purge after this point drops the resulting write.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Fence {
    global: u64,
    account: u64,
}

pub(crate) fn fence(store: &Store, account_id: &str) -> Fence {
    FENCES
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .current(&root(store), account_id)
}

fn enabled() -> bool {
    std::env::var("BYCODA_MESSAGING_SNAPSHOTS")
        .map(|value| {
            !matches!(
                value.trim().to_ascii_lowercase().as_str(),
                "0" | "off" | "false"
            )
        })
        .unwrap_or(true)
}

fn root(store: &Store) -> PathBuf {
    store.root().join("snapshots")
}

fn account_dir(store: &Store, account_id: &str) -> Result<PathBuf, String> {
    valid_id(account_id)?;
    Ok(root(store).join(account_id))
}

/// Deletes the snapshots of one account, or of all accounts, and fences in-flight writes.
pub(crate) fn purge(store: &Store, account_id: Option<&str>) {
    let mut fences = FENCES.lock().unwrap_or_else(|error| error.into_inner());
    let scope = root(store);
    match account_id {
        Some(id) => {
            *fences.accounts.entry((scope, id.to_owned())).or_insert(0) += 1;
            if let Ok(dir) = account_dir(store, id) {
                remove_dir(&dir);
            }
        }
        None => {
            *fences.global.entry(scope.clone()).or_insert(0) += 1;
            remove_dir(&scope);
        }
    }
}

/// Removes snapshot folders whose account is gone, such as after an interrupted removal.
/// Call with `STORE_LOCK` held and the current account ids.
pub(crate) fn purge_orphans(store: &Store, accounts: &[Account]) {
    let Ok(entries) = fs::read_dir(root(store)) else {
        return;
    };
    let _fences = FENCES.lock().unwrap_or_else(|error| error.into_inner());
    for entry in entries.flatten() {
        let name = entry.file_name();
        if !accounts.iter().any(|account| name == account.id.as_str()) {
            remove_dir(&entry.path());
        }
    }
}

fn remove_dir(dir: &Path) {
    match fs::remove_dir_all(dir) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => {
            // A locked file is retried on the next purge; reads still verify every record.
            log::warn!("Could not delete messaging snapshots.");
        }
    }
}

// ---------- Keys ----------

enum KeyLookup {
    Key(Arc<aead::LessSafeKey>),
    Missing,
}

type ScopedKey = (PathBuf, Arc<aead::LessSafeKey>);
static KEY: std::sync::LazyLock<Mutex<Option<ScopedKey>>> =
    std::sync::LazyLock::new(Default::default);

fn make_key(bytes: &[u8]) -> Option<aead::LessSafeKey> {
    aead::UnboundKey::new(&aead::AES_256_GCM, bytes)
        .ok()
        .map(aead::LessSafeKey::new)
}

fn cached_key(scope: &Path) -> Option<Arc<aead::LessSafeKey>> {
    let key = KEY.lock().unwrap_or_else(|error| error.into_inner());
    key.as_ref()
        .filter(|(path, _)| path == scope)
        .map(|(_, key)| key.clone())
}

fn remember_key(scope: &Path, key: aead::LessSafeKey) -> Arc<aead::LessSafeKey> {
    let key = Arc::new(key);
    *KEY.lock().unwrap_or_else(|error| error.into_inner()) =
        Some((scope.to_path_buf(), key.clone()));
    key
}

#[cfg(not(test))]
fn entry(scope: &Path) -> Option<keyring::Entry> {
    let user = URL_SAFE_NO_PAD.encode(Sha256::digest(scope.as_os_str().as_encoded_bytes()));
    keyring::Entry::new("codes.bycoda.messaging-snapshots", &user).ok()
}

/// None when the credential store cannot be used; the cache then stays memory-only.
#[cfg(not(test))]
fn stored_key(scope: &Path) -> Option<KeyLookup> {
    match entry(scope)?.get_password() {
        Ok(value) => {
            let bytes = URL_SAFE_NO_PAD.decode(value).ok()?;
            make_key(&bytes).map(|key| KeyLookup::Key(remember_key(scope, key)))
        }
        Err(keyring::Error::NoEntry) => Some(KeyLookup::Missing),
        Err(_) => None,
    }
}

#[cfg(not(test))]
fn store_key(scope: &Path, bytes: &[u8]) -> bool {
    entry(scope).is_some_and(|entry| entry.set_password(&URL_SAFE_NO_PAD.encode(bytes)).is_ok())
}

#[cfg(test)]
pub(super) mod test_keys {
    use std::collections::HashMap;
    use std::path::{Path, PathBuf};
    use std::sync::Mutex;

    #[derive(Clone)]
    pub(crate) enum State {
        Unavailable,
        Present(Vec<u8>),
    }

    pub(super) static KEYS: std::sync::LazyLock<Mutex<HashMap<PathBuf, State>>> =
        std::sync::LazyLock::new(Default::default);

    pub(crate) fn set(scope: &Path, state: Option<State>) {
        let mut keys = KEYS.lock().unwrap_or_else(|error| error.into_inner());
        match state {
            Some(state) => keys.insert(scope.to_path_buf(), state),
            None => keys.remove(scope),
        };
        super::KEY
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .take();
    }
}

#[cfg(test)]
fn stored_key(scope: &Path) -> Option<KeyLookup> {
    match test_keys::KEYS
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .get(scope)
        .cloned()
    {
        Some(test_keys::State::Unavailable) => None,
        Some(test_keys::State::Present(bytes)) => {
            make_key(&bytes).map(|key| KeyLookup::Key(remember_key(scope, key)))
        }
        None => Some(KeyLookup::Missing),
    }
}

#[cfg(test)]
fn store_key(scope: &Path, bytes: &[u8]) -> bool {
    let mut keys = test_keys::KEYS
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    if matches!(keys.get(scope), Some(test_keys::State::Unavailable)) {
        return false;
    }
    keys.insert(
        scope.to_path_buf(),
        test_keys::State::Present(bytes.to_vec()),
    );
    true
}

/// Records sealed under a lost key can never open again. Unlike a purge this keeps the fences,
/// so the write that creates the new key is not dropped.
fn discard_unopenable(store: &Store) {
    let _fences = FENCES.lock().unwrap_or_else(|error| error.into_inner());
    remove_dir(&root(store));
}

/// The key for reading. A missing key means existing records can never open: they are deleted.
fn read_key(store: &Store) -> Option<Arc<aead::LessSafeKey>> {
    let scope = root(store);
    if let Some(key) = cached_key(&scope) {
        return Some(key);
    }
    match stored_key(&scope)? {
        KeyLookup::Key(key) => Some(key),
        KeyLookup::Missing => {
            discard_unopenable(store);
            None
        }
    }
}

/// The key for writing, created on first use. None keeps the cache memory-only.
fn write_key(store: &Store) -> Option<Arc<aead::LessSafeKey>> {
    let scope = root(store);
    if let Some(key) = cached_key(&scope) {
        return Some(key);
    }
    match stored_key(&scope)? {
        KeyLookup::Key(key) => Some(key),
        KeyLookup::Missing => {
            discard_unopenable(store);
            let mut bytes = [0u8; 32];
            SystemRandom::new().fill(&mut bytes).ok()?;
            let key = make_key(&bytes)?;
            store_key(&scope, &bytes).then(|| remember_key(&scope, key))
        }
    }
}

// ---------- Records ----------

#[derive(Serialize, Deserialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StoredThread {
    id: String,
    title: String,
    participants: Vec<String>,
    preview: String,
    updated_at: u64,
    unread: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    url: Option<String>,
}

#[derive(Serialize, Deserialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StoredAttachment {
    name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    size: Option<u64>,
}

#[derive(Serialize, Deserialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StoredMessage {
    id: String,
    thread_id: String,
    author: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    author_address: Option<String>,
    body: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    html: Option<String>,
    at: u64,
    outbound: bool,
    attachments: Vec<StoredAttachment>,
}

#[derive(Serialize, Deserialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
enum Record {
    Threads {
        saved_at: u64,
        threads: Vec<StoredThread>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        checkpoint: Option<previews::Checkpoint>,
    },
    Page {
        saved_at: u64,
        thread_id: String,
        messages: Vec<StoredMessage>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        earlier: Option<String>,
    },
}

impl Record {
    fn saved_at(&self) -> u64 {
        match self {
            Record::Threads { saved_at, .. } | Record::Page { saved_at, .. } => *saved_at,
        }
    }
}

/// Snapshot of an account's email list, as the renderer receives it.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CachedThreads {
    pub threads: Vec<Thread>,
    /// Milliseconds since the Unix epoch when the list was fetched.
    pub saved_at: u64,
}

/// Snapshot of a conversation's newest page.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CachedPage {
    pub page: MessagePage,
    pub saved_at: u64,
}

fn page_file(thread_id: &str) -> String {
    format!(
        "{}.{PAGE_EXTENSION}",
        URL_SAFE_NO_PAD.encode(Sha256::digest(thread_id.as_bytes()))
    )
}

/// Every field that decides whose data this is. A changed revision or identity never opens.
fn binding(account: &Account, name: &str) -> Result<Vec<u8>, String> {
    serde_json::to_vec(&(
        if account.provider == Provider::Slack {
            "slack-snapshot"
        } else {
            "messaging-snapshot"
        },
        &account.id,
        account.updated_at,
        &account.identity,
        account.config.get("imapHost"),
        name,
    ))
    .map_err(|error| error.to_string())
}

fn seal(key: &aead::LessSafeKey, aad: &[u8], plain: Vec<u8>) -> Option<Vec<u8>> {
    let mut nonce = [0u8; aead::NONCE_LEN];
    SystemRandom::new().fill(&mut nonce).ok()?;
    let mut sealed = plain;
    key.seal_in_place_append_tag(
        aead::Nonce::assume_unique_for_key(nonce),
        aead::Aad::from(aad),
        &mut sealed,
    )
    .ok()?;
    let mut bytes = Vec::with_capacity(MAGIC.len() + nonce.len() + sealed.len());
    bytes.extend_from_slice(MAGIC);
    bytes.extend_from_slice(&nonce);
    bytes.extend(sealed);
    Some(bytes)
}

fn open(key: &aead::LessSafeKey, aad: &[u8], bytes: &[u8]) -> Option<Record> {
    let rest = bytes.strip_prefix(MAGIC)?;
    let (nonce, sealed) = rest.split_at_checked(aead::NONCE_LEN)?;
    let nonce = aead::Nonce::try_assume_unique_for_key(nonce).ok()?;
    let mut sealed = sealed.to_vec();
    let plain = key
        .open_in_place(nonce, aead::Aad::from(aad), &mut sealed)
        .ok()?;
    serde_json::from_slice(plain).ok()
}

fn fresh(saved_at: u64, now: u64) -> bool {
    saved_at <= now.saturating_add(60_000) && now.saturating_sub(saved_at) < MAX_AGE_MS
}

fn stored_threads(threads: &[Thread]) -> Vec<StoredThread> {
    threads
        .iter()
        .take(MAX_THREADS)
        .map(|thread| StoredThread {
            id: thread.id.clone(),
            title: thread.title.clone(),
            participants: thread.participants.clone(),
            preview: thread.preview.clone(),
            updated_at: thread.updated_at,
            unread: thread.unread,
            url: thread.url.clone(),
        })
        .collect()
}

/// Attachment content and inline images stay out; an oversized page drops its HTML first.
fn stored_messages(messages: &[Message], keep_html: bool) -> Vec<StoredMessage> {
    messages
        .iter()
        .map(|message| StoredMessage {
            id: message.id.clone(),
            thread_id: message.thread_id.clone(),
            author: message.author.clone(),
            author_address: message.author_address.clone(),
            body: message.body.clone(),
            html: keep_html
                .then(|| {
                    message
                        .email_content
                        .as_ref()
                        .map(|content| content.html.clone())
                })
                .flatten(),
            at: message.at,
            outbound: message.outbound,
            attachments: message
                .attachments
                .iter()
                .map(|attachment| StoredAttachment {
                    name: attachment.name.clone(),
                    size: attachment.size,
                })
                .collect(),
        })
        .collect()
}

fn encode_within_limit(record: &Record) -> Option<Vec<u8>> {
    serde_json::to_vec(record)
        .ok()
        .filter(|plain| plain.len() <= MAX_RECORD_BYTES)
}

fn page_record(page: &MessagePage, thread_id: &str, saved_at: u64) -> Option<Record> {
    let earlier = page
        .earlier
        .clone()
        .filter(|cursor| cursor.len() <= MAX_CURSOR_BYTES);
    let build = |keep_html| Record::Page {
        saved_at,
        thread_id: thread_id.to_owned(),
        messages: stored_messages(&page.messages, keep_html),
        earlier: earlier.clone(),
    };
    let full = build(true);
    if encode_within_limit(&full).is_some() {
        return Some(full);
    }
    let plain = build(false);
    encode_within_limit(&plain).map(|_| plain)
}

/// The stored account while connected at the requested revision.
fn current_account(store: &Store, account_id: &str, revision: u64) -> Option<Account> {
    let account = store
        .accounts()
        .ok()?
        .into_iter()
        .find(|account| account.id == account_id)?;
    (matches!(account.provider, Provider::Email | Provider::Slack)
        && account.updated_at == revision
        && store.secret(account_id).ok().flatten().is_some())
    .then_some(account)
}

/// Seals and writes one record when the account and fence are unchanged since the read began.
fn save(store: &Store, account: &Account, fence: Fence, name: &str, record: &Record) {
    if !enabled() || !matches!(account.provider, Provider::Email | Provider::Slack) {
        return;
    }
    let Some(plain) = encode_within_limit(record) else {
        return;
    };
    let Some(key) = write_key(store) else {
        return;
    };
    let Ok(aad) = binding(account, name) else {
        return;
    };
    let Some(sealed) = seal(&key, &aad, plain) else {
        return;
    };
    let Ok(dir) = account_dir(store, &account.id) else {
        return;
    };
    let _store = STORE_LOCK.lock().unwrap_or_else(|error| error.into_inner());
    let Some(current) = current_account(store, &account.id, account.updated_at) else {
        return;
    };
    if current.identity != account.identity || current.provider != account.provider {
        return;
    }
    let fences = FENCES.lock().unwrap_or_else(|error| error.into_inner());
    if fences.current(&root(store), &account.id) != fence {
        return;
    }
    if write_atomic(&dir.join(name), &sealed, true).is_err() {
        log::warn!("Could not save a messaging snapshot.");
        return;
    }
    prune(&dir, name);
    drop(fences);
}

/// Keeps the newest pages within the count and byte bounds; `keep` is the record just written.
fn prune(dir: &Path, keep: &str) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut files: Vec<(PathBuf, std::time::SystemTime, u64, bool)> = entries
        .flatten()
        .filter_map(|entry| {
            let metadata = entry.metadata().ok()?;
            metadata.is_file().then_some(())?;
            let path = entry.path();
            let is_page = path.extension().is_some_and(|ext| ext == PAGE_EXTENSION);
            let is_list = entry.file_name() == LIST_FILE;
            if !is_page && !is_list {
                // Leftover temp files hold only ciphertext; clear them with the rest.
                let _ = fs::remove_file(&path);
                return None;
            }
            Some((
                path,
                metadata.modified().unwrap_or(std::time::UNIX_EPOCH),
                metadata.len(),
                is_page,
            ))
        })
        .collect();
    files.sort_by_key(|file| std::cmp::Reverse(file.1));
    let mut total = 0u64;
    let mut pages = 0usize;
    for (path, _, size, is_page) in files {
        let kept = path.file_name().is_some_and(|name| name == keep);
        pages += usize::from(is_page);
        total += size;
        if !kept && (total > MAX_ACCOUNT_BYTES || (is_page && pages > MAX_PAGES)) {
            let _ = fs::remove_file(&path);
            total -= size;
            pages -= usize::from(is_page);
        }
    }
}

/// Reads and opens one record. A record that fails to open, has the wrong shape or is too old
/// is deleted; any other failure leaves the disk as is and reads as empty.
fn load(store: &Store, account_id: &str, revision: u64, name: &str) -> Option<(Account, Record)> {
    let dir = account_dir(store, account_id).ok()?;
    if !enabled() {
        purge(store, None);
        return None;
    }
    let account = {
        let _store = STORE_LOCK.lock().unwrap_or_else(|error| error.into_inner());
        current_account(store, account_id, revision)?
    };
    let path = dir.join(name);
    let bytes = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(_) => return None,
    };
    let key = read_key(store)?;
    let record = binding(&account, name)
        .ok()
        .and_then(|aad| open(&key, &aad, &bytes))
        .filter(|record| fresh(record.saved_at(), now_ms()));
    if record.is_none() {
        // Fenced like a write so a concurrent replacement is not deleted by mistake.
        let _fences = FENCES.lock().unwrap_or_else(|error| error.into_inner());
        if fs::read(&path).is_ok_and(|current| current == bytes) {
            let _ = fs::remove_file(&path);
        }
    }
    Some((account, record?))
}

pub(crate) fn save_threads(store: &Store, account: &Account, fence: Fence, threads: &[Thread]) {
    let mut record = Record::Threads {
        saved_at: now_ms(),
        threads: stored_threads(threads),
        checkpoint: if account.provider == Provider::Email && !threads.is_empty() {
            previews::checkpoint(account)
        } else {
            None
        },
    };
    if encode_within_limit(&record).is_none() {
        if let Record::Threads { checkpoint, .. } = &mut record {
            *checkpoint = None;
        }
    }
    save(store, account, fence, LIST_FILE, &record);
}

/// Applies an owner's change to the saved list, so that a read that falls back to it does not
/// bring the old state back. A conversation with a newer message than the owner saw is kept.
pub(crate) fn settle_threads(
    store: &Store,
    account: &Account,
    fence: Fence,
    changed: &[ThreadTarget],
    archived: bool,
) {
    let Some((_, mut record)) = load(store, &account.id, account.updated_at, LIST_FILE) else {
        return;
    };
    let Record::Threads { threads, .. } = &mut record else {
        return;
    };
    let settled = |thread: &StoredThread| {
        changed
            .iter()
            .any(|target| target.thread_id == thread.id && thread.updated_at <= target.through)
    };
    if archived {
        threads.retain(|thread| !settled(thread));
    } else {
        for thread in threads.iter_mut() {
            thread.unread &= !settled(thread);
        }
    }
    save(store, account, fence, LIST_FILE, &record);
}

pub(crate) fn resume_mailbox(store: &Store, account: &Account, version: u64) {
    if !previews::cold(account) {
        return;
    }
    if let Some((
        current,
        Record::Threads {
            checkpoint: Some(saved),
            ..
        },
    )) = load(store, &account.id, account.updated_at, LIST_FILE)
    {
        if current.provider == Provider::Email && current.identity == account.identity {
            previews::resume(account, saved, version);
        }
    }
}

pub(crate) fn save_page(
    store: &Store,
    account: &Account,
    fence: Fence,
    thread_id: &str,
    page: &MessagePage,
) {
    if let Some(record) = page_record(page, thread_id, now_ms()) {
        save(store, account, fence, &page_file(thread_id), &record);
    }
}

pub(crate) fn cached_threads(
    store: &Store,
    account_id: &str,
    revision: u64,
) -> Option<CachedThreads> {
    let (account, record) = load(store, account_id, revision, LIST_FILE)?;
    let Record::Threads {
        saved_at, threads, ..
    } = record
    else {
        return None;
    };
    Some(CachedThreads {
        threads: threads
            .into_iter()
            .map(|thread| Thread {
                id: thread.id,
                account_id: account.id.clone(),
                provider: account.provider,
                title: thread.title,
                participants: thread.participants,
                preview: thread.preview,
                updated_at: thread.updated_at,
                unread: thread.unread,
                url: thread.url,
            })
            .collect(),
        saved_at,
    })
}

pub(crate) fn cached_page(
    store: &Store,
    account_id: &str,
    revision: u64,
    thread_id: &str,
) -> Option<CachedPage> {
    let (_, record) = load(store, account_id, revision, &page_file(thread_id))?;
    let Record::Page {
        saved_at,
        thread_id: stored_thread,
        messages,
        earlier,
    } = record
    else {
        return None;
    };
    (stored_thread == thread_id).then_some(())?;
    Some(CachedPage {
        page: MessagePage {
            messages: messages
                .into_iter()
                .map(|message| Message {
                    id: message.id,
                    thread_id: message.thread_id,
                    author: message.author,
                    author_address: message.author_address,
                    body: message.body,
                    email_content: message.html.map(|html| EmailContent {
                        html,
                        inline_images: Vec::new(),
                    }),
                    reply_to: Vec::new(),
                    at: message.at,
                    outbound: message.outbound,
                    attachments: message
                        .attachments
                        .into_iter()
                        .map(|attachment| Attachment {
                            name: attachment.name,
                            size: attachment.size,
                        })
                        .collect(),
                })
                .collect(),
            earlier,
        },
        saved_at,
    })
}

#[cfg(test)]
#[path = "snapshots_tests.rs"]
mod tests;
