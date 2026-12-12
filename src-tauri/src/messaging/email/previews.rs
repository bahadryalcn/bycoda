//! Finished list previews, so that a refresh does not download the same mails again. They are
//! saved with the encrypted list. A UID always names the same mail, but only within one account, one
//! folder (always INBOX here) and one UIDVALIDITY.
use super::imap::Fetched;
use super::Account;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard, PoisonError};

/// Previews by UID; an empty one means that the mail has no text to show.
pub(super) type Previews = HashMap<u32, String>;

#[derive(Debug, PartialEq, Serialize, Deserialize)]
pub(in crate::messaging) struct Checkpoint {
    validity: u32,
    headers: Vec<Header>,
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
struct Header {
    uid: u32,
    date: Option<String>,
    size: Option<u64>,
    bytes: String,
    preview: Option<String>,
}

pub(in crate::messaging) fn checkpoint(account: &Account) -> Option<Checkpoint> {
    cache().checkpoint(&account.id, account.updated_at)
}

pub(in crate::messaging) fn resume(account: &Account, saved: Checkpoint, version: u64) {
    cache().resume(&account.id, account.updated_at, saved, version);
}

pub(in crate::messaging) fn cold(account: &Account) -> bool {
    !cache()
        .headers
        .iter()
        .any(|(key, _)| key.account_id == account.id && key.updated_at == account.updated_at)
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Folder {
    pub account_id: String,
    /// Changes when the account is saved, perhaps for another mailbox.
    pub updated_at: u64,
    pub uid_validity: u32,
}

/// Holds one folder per account, with the previews of its last load only.
pub(super) struct Cache {
    version: u64,
    folders: Vec<(Folder, Previews)>,
    headers: Vec<(Folder, HashMap<u32, Fetched>)>,
}

static CACHE: Mutex<Cache> = Mutex::new(Cache::new());

pub(super) fn cache() -> MutexGuard<'static, Cache> {
    CACHE.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Cache {
    fn checkpoint(&self, id: &str, revision: u64) -> Option<Checkpoint> {
        let (folder, rows) = self
            .headers
            .iter()
            .find(|(key, _)| key.account_id == id && key.updated_at == revision)?;
        let previews = self.get(folder);
        let headers = rows
            .values()
            .filter_map(|row| {
                Some(Header {
                    uid: row.uid,
                    date: row.internal_date.clone(),
                    size: row.size,
                    bytes: STANDARD.encode(row.section("BODY[HEADER")?),
                    preview: previews.get(&row.uid).cloned(),
                })
            })
            .collect();
        Some(Checkpoint {
            validity: folder.uid_validity,
            headers,
        })
    }

    fn resume(&mut self, id: &str, revision: u64, saved: Checkpoint, version: u64) {
        if self.version != version
            || saved.validity == 0
            || saved.headers.len() > super::SCAN_MAX as usize
            || self.headers.iter().any(|(key, _)| key.account_id == id)
        {
            return;
        }
        let folder = Folder {
            account_id: id.into(),
            updated_at: revision,
            uid_validity: saved.validity,
        };
        let mut rows = Vec::new();
        let mut previews = Previews::new();
        for header in saved.headers {
            let Ok(bytes) = STANDARD.decode(header.bytes) else {
                return;
            };
            rows.push(Fetched {
                uid: header.uid,
                internal_date: header.date,
                size: header.size,
                sections: vec![("BODY[HEADER]".into(), bytes)],
                ..Default::default()
            });
            if let Some(text) = header.preview {
                previews.insert(header.uid, text);
            }
        }
        self.remember_headers(folder.clone(), &rows, version);
        self.put(folder, previews, version);
    }

    const fn new() -> Self {
        Cache {
            version: 0,
            folders: Vec::new(),
            headers: Vec::new(),
        }
    }

    /// Changes whenever previews are forgotten. A load reads it before it starts.
    pub(super) fn version(&self) -> u64 {
        self.version
    }

    pub(super) fn get(&self, folder: &Folder) -> Previews {
        self.folders
            .iter()
            .find(|(cached, _)| cached == folder)
            .map(|(_, previews)| previews.clone())
            .unwrap_or_default()
    }

    /// Replaces the account's previews, unless some were forgotten since the load started:
    /// a late load must not bring them back.
    pub(super) fn put(&mut self, folder: Folder, previews: Previews, version: u64) {
        if version == self.version {
            self.remove(&folder.account_id);
            self.folders.push((folder, previews));
        }
    }

    /// Forgets the previews of one account, or of all accounts.
    pub(super) fn forget(&mut self, account_id: Option<&str>) {
        self.version += 1;
        self.headers
            .retain(|(folder, _)| account_id.is_some_and(|id| id != folder.account_id));
        match account_id {
            Some(account_id) => self.remove(account_id),
            None => self.folders.clear(),
        }
    }

    pub(super) fn headers(&self, folder: &Folder) -> HashMap<u32, Fetched> {
        self.headers
            .iter()
            .find(|(key, _)| key == folder)
            .map(|(_, headers)| headers.clone())
            .unwrap_or_default()
    }

    pub(super) fn remember_headers(&mut self, folder: Folder, fetched: &[Fetched], version: u64) {
        if self.version != version {
            return;
        }
        self.headers
            .retain(|(key, _)| key.account_id != folder.account_id);
        // Cache only the requested header section, never a body or attachment.
        let mut bytes_left = 2 * 1024 * 1024;
        let mut headers = HashMap::new();
        for mail in fetched.iter().rev().take(super::SCAN_MAX as usize) {
            let Some(header) = mail.section("BODY[HEADER") else {
                continue;
            };
            if mail.uid == 0 || header.len() > bytes_left {
                continue;
            }
            bytes_left -= header.len();
            headers.insert(
                mail.uid,
                Fetched {
                    uid: mail.uid,
                    internal_date: mail.internal_date.clone(),
                    size: mail.size,
                    sections: vec![("BODY[HEADER]".into(), header.to_vec())],
                    ..Default::default()
                },
            );
        }
        self.headers.push((folder, headers));
    }

    fn remove(&mut self, account_id: &str) {
        self.folders
            .retain(|(folder, _)| folder.account_id != account_id);
    }
}

#[cfg(test)]
#[path = "previews_tests.rs"]
mod tests;
