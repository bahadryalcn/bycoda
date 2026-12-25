//! The last `ssh -G` answer for each address. Resolving an address can take
//! seconds (a cold ssh start, a `Match exec` script), and a dropped connection
//! must not pay that before it even tries the network again.
//!
//! Only a reconnect dials by a remembered answer, and only while the user's ssh
//! config is unchanged. Included files and `Match exec` can change without that
//! file changing, so a failed dial ends the reuse and the next one asks ssh again.
use super::SshTarget;
use std::collections::HashMap;
use std::sync::{Mutex, PoisonError};
use std::time::SystemTime;

/// More addresses than a person saves; past it the cache starts over.
const MAX_ENTRIES: usize = 256;

struct Entry {
    dump: String,
    config: Option<SystemTime>,
    /// Cleared by a failed dial. The answer then still names the address for display.
    dialable: bool,
}

type Key = (String, Option<u16>);
static CACHE: Mutex<Option<HashMap<Key, Entry>>> = Mutex::new(None);

fn key(target: &SshTarget) -> Key {
    (target.target.clone(), target.port)
}

fn config_modified() -> Option<SystemTime> {
    let home = std::path::PathBuf::from(crate::dirs_home()?);
    std::fs::metadata(home.join(".ssh").join("config"))
        .and_then(|metadata| metadata.modified())
        .ok()
}

fn with<T>(action: impl FnOnce(&mut HashMap<Key, Entry>) -> T) -> T {
    let mut guard = CACHE.lock().unwrap_or_else(PoisonError::into_inner);
    action(guard.get_or_insert_with(HashMap::new))
}

pub(super) fn remember(target: &SshTarget, dump: &str) {
    let entry = Entry {
        dump: dump.to_owned(),
        config: config_modified(),
        dialable: true,
    };
    with(|entries| {
        if entries.len() >= MAX_ENTRIES {
            entries.clear();
        }
        entries.insert(key(target), entry);
    });
}

/// The answer a reconnect may dial by without running ssh again.
pub(super) fn for_reconnect(target: &SshTarget) -> Option<String> {
    let config = config_modified();
    with(|entries| {
        entries
            .get(&key(target))
            .filter(|entry| entry.dialable && entry.config == config)
            .map(|entry| entry.dump.clone())
    })
}

/// The address ssh last resolved, however old: for ordering and display only.
pub(super) fn last(target: &SshTarget) -> Option<String> {
    with(|entries| entries.get(&key(target)).map(|entry| entry.dump.clone()))
}

/// A dial by these addresses failed: ask ssh again before the next one.
pub(super) fn forget<'a>(targets: impl IntoIterator<Item = &'a SshTarget>) {
    with(|entries| {
        for target in targets {
            if let Some(entry) = entries.get_mut(&key(target)) {
                entry.dialable = false;
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failed_dial_ends_reuse_but_keeps_the_address_for_display() {
        let target = SshTarget {
            target: "me@config-cache.invalid".into(),
            identity_file: None,
            port: Some(22),
            remote_port: 3776,
            alternate: None,
            host_key_alias: None,
        };
        assert_eq!(for_reconnect(&target), None);
        remember(&target, "hostname 100.64.0.9\nport 22\n");
        assert!(for_reconnect(&target).is_some());
        forget([&target]);
        assert_eq!(for_reconnect(&target), None);
        assert!(last(&target).is_some_and(|dump| dump.contains("100.64.0.9")));
        // Another port is another address.
        let other = SshTarget {
            port: Some(2222),
            ..target
        };
        assert_eq!(last(&other), None);
    }
}
