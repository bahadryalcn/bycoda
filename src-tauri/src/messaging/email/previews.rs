//! Finished list previews, so that a refresh does not download the same mails again. They are
//! kept in memory only. A UID always names the same mail, but only within one account, one
//! folder (always INBOX here) and one UIDVALIDITY.
use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard, PoisonError};

/// Previews by UID; an empty one means that the mail has no text to show.
pub(super) type Previews = HashMap<u32, String>;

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
}

static CACHE: Mutex<Cache> = Mutex::new(Cache::new());

pub(super) fn cache() -> MutexGuard<'static, Cache> {
    CACHE.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Cache {
    const fn new() -> Self {
        Cache {
            version: 0,
            folders: Vec::new(),
        }
    }

    /// Changes whenever previews are forgotten. A load reads it before it connects.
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
        match account_id {
            Some(account_id) => self.remove(account_id),
            None => self.folders.clear(),
        }
    }

    fn remove(&mut self, account_id: &str) {
        self.folders
            .retain(|(folder, _)| folder.account_id != account_id);
    }
}

#[cfg(test)]
#[path = "previews_tests.rs"]
mod tests;
