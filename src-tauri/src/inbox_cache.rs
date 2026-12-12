//! Protected local snapshots of Inbox work item lists (GitHub, Jira, Linear, GitLab, Azure DevOps).
//!
//! The renderer owns the shape of a list and validates it on load; this module only keeps it
//! sealed. Each record is sealed with AES-256-GCM under a key kept in the OS credential store and
//! bound to the provider identity and the list scope (projects and filters) the renderer names,
//! so a record never opens for another account, site or scope. Only ciphertext reaches the disk;
//! the identity and scope never appear in plain text. Records are bounded by age, count and
//! bytes. When the key cannot be protected the cache stays memory-only. A purge (lock, sign-out,
//! account change) deletes every record and advances a fence, so a write from a read that started
//! earlier is dropped. `BYCODA_INBOX_CACHE=off` switches the cache off and deletes it on use.
//! Credentials, comments, drafts and attachments never enter: only list summaries do.

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use ring::{
    aead,
    rand::{SecureRandom, SystemRandom},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager};

const MAGIC: &[u8] = b"BYIC1";
const MAX_AGE_MS: u64 = 7 * 24 * 60 * 60 * 1000;
const MAX_RECORD_BYTES: usize = 1024 * 1024;
const MAX_TOTAL_BYTES: u64 = 12 * 1024 * 1024;
const MAX_LISTS: usize = 24;
const MAX_IDENTITY_BYTES: usize = 4096;
const MAX_SCOPE_BYTES: usize = 8192;
const LIST_EXTENSION: &str = "list";

/// Purge generation per cache folder. The mutex also serializes every write, purge and
/// stale-record removal.
static FENCES: std::sync::LazyLock<Mutex<HashMap<PathBuf, u64>>> =
    std::sync::LazyLock::new(Default::default);

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or(0)
}

fn enabled() -> bool {
    std::env::var("BYCODA_INBOX_CACHE")
        .map(|value| {
            !matches!(
                value.trim().to_ascii_lowercase().as_str(),
                "0" | "off" | "false"
            )
        })
        .unwrap_or(true)
}

type Fences = std::sync::MutexGuard<'static, HashMap<PathBuf, u64>>;

fn lock_fences() -> Fences {
    FENCES.lock().unwrap_or_else(|error| error.into_inner())
}

fn fence_in(fences: &Fences, root: &Path) -> u64 {
    fences.get(root).copied().unwrap_or(0)
}

/// Read before provider work starts; a purge after this point drops the resulting write.
pub(crate) fn current_fence(root: &Path) -> u64 {
    fence_in(&lock_fences(), root)
}

fn remove_dir(dir: &Path) {
    match fs::remove_dir_all(dir) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        // A locked file is retried on the next purge; reads still verify every record.
        Err(_) => log::warn!("Could not delete the Inbox cache."),
    }
}

/// Deletes every record and fences in-flight writes.
pub(crate) fn purge(root: &Path) {
    let mut fences = lock_fences();
    *fences.entry(root.to_path_buf()).or_insert(0) += 1;
    remove_dir(root);
}

// ---------- Keys ----------

enum KeyLookup {
    Key(Arc<aead::LessSafeKey>),
    Missing,
}

static KEY: Mutex<Option<(PathBuf, Arc<aead::LessSafeKey>)>> = Mutex::new(None);

fn make_key(bytes: &[u8]) -> Option<aead::LessSafeKey> {
    aead::UnboundKey::new(&aead::AES_256_GCM, bytes)
        .ok()
        .map(aead::LessSafeKey::new)
}

fn cached_key(root: &Path) -> Option<Arc<aead::LessSafeKey>> {
    let key = KEY.lock().unwrap_or_else(|error| error.into_inner());
    key.as_ref()
        .filter(|(path, _)| path == root)
        .map(|(_, key)| key.clone())
}

fn remember_key(root: &Path, key: aead::LessSafeKey) -> Arc<aead::LessSafeKey> {
    let key = Arc::new(key);
    *KEY.lock().unwrap_or_else(|error| error.into_inner()) =
        Some((root.to_path_buf(), key.clone()));
    key
}

#[cfg(not(test))]
fn entry(root: &Path) -> Option<keyring::Entry> {
    let user = URL_SAFE_NO_PAD.encode(Sha256::digest(root.as_os_str().as_encoded_bytes()));
    keyring::Entry::new("codes.bycoda.inbox-cache", &user).ok()
}

/// None when the credential store cannot be used; the cache then stays memory-only.
#[cfg(not(test))]
fn stored_key(root: &Path) -> Option<KeyLookup> {
    match entry(root)?.get_password() {
        Ok(value) => {
            let bytes = URL_SAFE_NO_PAD.decode(value).ok()?;
            make_key(&bytes).map(|key| KeyLookup::Key(remember_key(root, key)))
        }
        Err(keyring::Error::NoEntry) => Some(KeyLookup::Missing),
        Err(_) => None,
    }
}

#[cfg(not(test))]
fn store_key(root: &Path, bytes: &[u8]) -> bool {
    entry(root).is_some_and(|entry| entry.set_password(&URL_SAFE_NO_PAD.encode(bytes)).is_ok())
}

#[cfg(test)]
pub(crate) mod test_keys {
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

    pub(crate) fn set(root: &Path, state: Option<State>) {
        let mut keys = KEYS.lock().unwrap_or_else(|error| error.into_inner());
        match state {
            Some(state) => keys.insert(root.to_path_buf(), state),
            None => keys.remove(root),
        };
        super::KEY
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .take();
    }
}

#[cfg(test)]
fn stored_key(root: &Path) -> Option<KeyLookup> {
    match test_keys::KEYS
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .get(root)
        .cloned()
    {
        Some(test_keys::State::Unavailable) => None,
        Some(test_keys::State::Present(bytes)) => {
            make_key(&bytes).map(|key| KeyLookup::Key(remember_key(root, key)))
        }
        None => Some(KeyLookup::Missing),
    }
}

#[cfg(test)]
fn store_key(root: &Path, bytes: &[u8]) -> bool {
    let mut keys = test_keys::KEYS
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    if matches!(keys.get(root), Some(test_keys::State::Unavailable)) {
        return false;
    }
    keys.insert(
        root.to_path_buf(),
        test_keys::State::Present(bytes.to_vec()),
    );
    true
}

/// Records sealed under a lost key can never open again. Unlike a purge this keeps the fence,
/// so the write that creates the new key is not dropped.
fn discard_unopenable(root: &Path) {
    let _fences = lock_fences();
    remove_dir(root);
}

fn read_key(root: &Path) -> Option<Arc<aead::LessSafeKey>> {
    if let Some(key) = cached_key(root) {
        return Some(key);
    }
    match stored_key(root)? {
        KeyLookup::Key(key) => Some(key),
        KeyLookup::Missing => {
            discard_unopenable(root);
            None
        }
    }
}

fn write_key(root: &Path) -> Option<Arc<aead::LessSafeKey>> {
    if let Some(key) = cached_key(root) {
        return Some(key);
    }
    match stored_key(root)? {
        KeyLookup::Key(key) => Some(key),
        KeyLookup::Missing => {
            discard_unopenable(root);
            let mut bytes = [0u8; 32];
            SystemRandom::new().fill(&mut bytes).ok()?;
            let key = make_key(&bytes)?;
            store_key(root, &bytes).then(|| remember_key(root, key))
        }
    }
}

// ---------- Records ----------

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Record {
    saved_at: u64,
    value: serde_json::Value,
}

/// A list snapshot as the renderer receives it. The renderer checks its shape before use.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CachedList {
    pub value: serde_json::Value,
    /// Milliseconds since the Unix epoch when the list was fetched.
    pub saved_at: u64,
}

fn valid_input(identity: &str, scope: &str) -> Result<(), String> {
    if identity.is_empty() || identity.len() > MAX_IDENTITY_BYTES {
        return Err("Invalid Inbox cache identity.".into());
    }
    if scope.is_empty() || scope.len() > MAX_SCOPE_BYTES {
        return Err("Invalid Inbox cache scope.".into());
    }
    Ok(())
}

fn list_file(root: &Path, scope: &str) -> PathBuf {
    root.join(format!(
        "{}.{LIST_EXTENSION}",
        URL_SAFE_NO_PAD.encode(Sha256::digest(scope.as_bytes()))
    ))
}

fn binding(identity: &str, scope: &str) -> Vec<u8> {
    serde_json::to_vec(&("inbox-cache", identity, scope)).unwrap_or_default()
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

fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| std::io::Error::other("Invalid Inbox cache path."))?;
    fs::create_dir_all(parent)?;
    let temp = path.with_extension(format!("tmp-{}", uuid::Uuid::new_v4().simple()));
    let result = (|| {
        let mut options = fs::OpenOptions::new();
        options.create_new(true).write(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

/// Seals and writes one list when no purge happened since `fence` was read.
pub(crate) fn save(root: &Path, identity: &str, scope: &str, fence: u64, value: serde_json::Value) {
    if !enabled() || valid_input(identity, scope).is_err() {
        return;
    }
    let record = Record {
        saved_at: now_ms(),
        value,
    };
    let Some(plain) = serde_json::to_vec(&record)
        .ok()
        .filter(|plain| plain.len() <= MAX_RECORD_BYTES)
    else {
        return;
    };
    if current_fence(root) != fence {
        return;
    }
    let Some(key) = write_key(root) else {
        return;
    };
    let Some(sealed) = seal(&key, &binding(identity, scope), plain) else {
        return;
    };
    let fences = lock_fences();
    if fence_in(&fences, root) != fence {
        return;
    }
    let path = list_file(root, scope);
    if write_atomic(&path, &sealed).is_err() {
        log::warn!("Could not save an Inbox snapshot.");
        return;
    }
    prune(root, &path);
    drop(fences);
}

/// Keeps the newest lists within the count and byte bounds; `keep` is the record just written.
fn prune(root: &Path, keep: &Path) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    let mut files: Vec<(PathBuf, std::time::SystemTime, u64)> = entries
        .flatten()
        .filter_map(|entry| {
            let metadata = entry.metadata().ok()?;
            metadata.is_file().then_some(())?;
            let path = entry.path();
            if path.extension().is_none_or(|ext| ext != LIST_EXTENSION) {
                // Leftover temp files hold only ciphertext; clear them with the rest.
                let _ = fs::remove_file(&path);
                return None;
            }
            Some((
                path,
                metadata.modified().unwrap_or(std::time::UNIX_EPOCH),
                metadata.len(),
            ))
        })
        .collect();
    files.sort_by_key(|file| std::cmp::Reverse(file.1));
    let mut total = 0u64;
    let mut count = 0usize;
    for (path, _, size) in files {
        count += 1;
        total += size;
        if path != keep && (total > MAX_TOTAL_BYTES || count > MAX_LISTS) {
            let _ = fs::remove_file(&path);
            total -= size;
            count -= 1;
        }
    }
}

/// Opens one list. A record that fails to open (another identity or scope, lost key, damage)
/// or is too old is deleted; any other failure reads as empty and leaves the disk as is.
pub(crate) fn load(root: &Path, identity: &str, scope: &str) -> Option<CachedList> {
    if !enabled() {
        purge(root);
        return None;
    }
    valid_input(identity, scope).ok()?;
    let path = list_file(root, scope);
    let bytes = fs::read(&path).ok()?;
    let key = read_key(root)?;
    let record = open(&key, &binding(identity, scope), &bytes)
        .filter(|record| fresh(record.saved_at, now_ms()));
    if record.is_none() {
        // Fenced like a write so a concurrent replacement is not deleted by mistake.
        let _fences = lock_fences();
        if fs::read(&path).is_ok_and(|current| current == bytes) {
            let _ = fs::remove_file(&path);
        }
    }
    record.map(|record| CachedList {
        value: record.value,
        saved_at: record.saved_at,
    })
}

// ---------- Commands ----------

fn root(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("inbox-cache"))
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| error.to_string())?
}

// Local provider status alone cannot distinguish two accounts on the same site.
// Keep credential hashes inside native code and bind them to the encrypted record.
fn account_binding(dir: &Path, github: Option<&str>) -> Result<String, String> {
    let mut hash = Sha256::new();
    hash.update(Sha256::digest(github.unwrap_or_default().as_bytes()));
    for name in [
        "linear-token",
        "gitlab-config.json",
        "azure-devops-config.json",
        "jira-config.json",
    ] {
        match fs::read(dir.join(name)) {
            Ok(data) => hash.update(Sha256::digest(data)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => hash.update([0; 32]),
            Err(_) => return Err("Inbox account unavailable.".into()),
        }
    }
    Ok(URL_SAFE_NO_PAD.encode(hash.finalize()))
}

fn accounts(root: &Path) -> Result<(String, bool), String> {
    let token = crate::inbox_media::github_auth_token_fresh()?;
    let dir = root.parent().ok_or("Invalid Inbox cache folder.")?;
    Ok((account_binding(dir, token.as_deref())?, token.is_some()))
}

fn write_ticket(generation: u64, binding: &str) -> u64 {
    use std::hash::BuildHasher;
    static SESSION: std::sync::LazyLock<std::collections::hash_map::RandomState> =
        std::sync::LazyLock::new(Default::default);
    SESSION.hash_one((generation, binding)) & ((1 << 53) - 1)
}

#[tauri::command]
pub async fn inbox_cache_fence(app: AppHandle) -> Result<u64, String> {
    let root = root(&app)?;
    let generation = current_fence(&root);
    blocking(move || Ok(write_ticket(generation, &accounts(&root)?.0))).await
}

/// The protected list for this identity and scope; None when absent, changed or unprotected.
#[tauri::command]
pub async fn inbox_cached_list(
    app: AppHandle,
    identity: String,
    scope: String,
) -> Result<Option<CachedList>, String> {
    valid_input(&identity, &scope)?;
    let root = root(&app)?;
    blocking(move || {
        if !enabled() {
            purge(&root);
            return Ok(None);
        }
        let (binding, _) = accounts(&root)?;
        Ok(load(&root, &format!("{binding}:{identity}"), &scope))
    })
    .await
}

#[tauri::command]
pub async fn inbox_save_list(
    app: AppHandle,
    identity: String,
    scope: String,
    fence: u64,
    value: serde_json::Value,
) -> Result<(), String> {
    valid_input(&identity, &scope)?;
    let root = root(&app)?;
    blocking(move || {
        let generation = current_fence(&root);
        let (binding, github) = accounts(&root)?;
        if write_ticket(generation, &binding) != fence
            || (!github
                && value["items"]
                    .as_array()
                    .is_some_and(|items| items.iter().any(|item| item["provider"] == "github")))
        {
            return Ok(());
        }
        save(
            &root,
            &format!("{binding}:{identity}"),
            &scope,
            generation,
            value,
        );
        Ok(())
    })
    .await
}

/// Deletes every Inbox snapshot; called on lock, sign-out and account changes.
#[tauri::command]
pub async fn inbox_purge_cache(app: AppHandle) -> Result<(), String> {
    let root = root(&app)?;
    blocking(move || {
        purge(&root);
        Ok(())
    })
    .await
}

#[cfg(test)]
#[path = "inbox_cache_tests.rs"]
mod tests;
