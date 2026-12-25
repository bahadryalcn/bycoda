//! Explicit owner changes to INBOX: mark read, archive and undo. No list, page, watch or reply
//! path calls these; those keep EXAMINE and BODY.PEEK, which never change the mailbox.
use super::super::types::{AccountActions, ArchiveResult, ThreadTarget};
use super::imap::Imap;
use super::threads::{self, Summary};
use super::{gone, incoming, scan, signed_in, uid_set, Account, Secret, SCAN_MAX};
use std::collections::HashMap;
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

/// How long an archive can be undone, well past the toast that offers it.
const UNDO_WINDOW: Duration = Duration::from_secs(600);
const MAX_UNDOS: usize = 64;

/// Learned capabilities by account id, for one account revision.
static ACTIONS: std::sync::LazyLock<Mutex<HashMap<String, (u64, AccountActions)>>> =
    std::sync::LazyLock::new(Default::default);

#[derive(Clone)]
struct Undo {
    token: String,
    account_id: String,
    revision: u64,
    mailbox: String,
    uid_validity: u32,
    uids: Vec<u32>,
    at: Instant,
}

static UNDOS: Mutex<Vec<Undo>> = Mutex::new(Vec::new());

/// Capabilities seen by the last list load of this account revision; none before one.
pub(in crate::messaging) fn actions(account: &Account) -> AccountActions {
    ACTIONS
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .get(&account.id)
        .filter(|(revision, _)| *revision == account.updated_at)
        .map(|(_, actions)| *actions)
        .unwrap_or_default()
}

/// Asks a signed-in session once per account revision. Best effort: the list does not fail.
pub(super) fn learn_actions(account: &Account, imap: &mut Imap) {
    let known = ACTIONS
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .get(&account.id)
        .is_some_and(|(revision, _)| *revision == account.updated_at);
    if known {
        return;
    }
    if let Ok(actions) = read_actions(imap) {
        ACTIONS
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(account.id.clone(), (account.updated_at, actions));
    }
}

fn read_actions(imap: &mut Imap) -> Result<AccountActions, String> {
    let archive = imap.has_capability("MOVE") && imap.archive_mailbox()?.is_some();
    Ok(AccountActions {
        mark_read: true,
        archive,
        undo_archive: archive && imap.has_capability("UIDPLUS"),
    })
}

/// UIDs of the targets' messages the owner could see, and the targets that are in the inbox.
fn select_messages(
    summaries: &[Summary],
    targets: &[ThreadTarget],
    wanted: impl Fn(&Summary) -> bool,
) -> (Vec<u32>, Vec<String>) {
    let mut uids = Vec::new();
    let mut found = Vec::new();
    for target in targets {
        let members = threads::members_of(summaries, &target.thread_id);
        if members.is_empty() {
            continue;
        }
        found.push(target.thread_id.clone());
        uids.extend(
            members
                .into_iter()
                .map(|index| &summaries[index])
                .filter(|summary| summary.at <= target.through && wanted(summary))
                .map(|summary| summary.uid),
        );
    }
    uids.sort_unstable();
    uids.dedup();
    (uids, found)
}

fn select_inbox(imap: &mut Imap, scanned: Option<u32>) -> Result<(), String> {
    // UIDs name the same messages only within one UIDVALIDITY.
    if imap.select("INBOX")? != scanned {
        return Err("The inbox changed. Refresh the list and try again.".into());
    }
    Ok(())
}

fn mark_read_in(
    imap: &mut Imap,
    account: &Account,
    targets: &[ThreadTarget],
) -> Result<Vec<String>, String> {
    let scan = scan(imap, SCAN_MAX, Some(account), None)?;
    let (uids, found) = select_messages(&scan.summaries, targets, |summary| !summary.seen);
    if found.is_empty() {
        return Err(gone());
    }
    if !uids.is_empty() {
        select_inbox(imap, scan.uid_validity)?;
        imap.mark_seen(&uid_set(&uids))?;
    }
    Ok(found)
}

pub(in crate::messaging) fn mark_read(
    account: &Account,
    secret: &mut Secret,
    targets: &[ThreadTarget],
) -> Result<Vec<String>, String> {
    let (_, mut imap) = signed_in(account, secret)?;
    let result = mark_read_in(&mut imap, account, targets);
    imap.logout();
    result.map_err(incoming)
}

fn archive_in(
    imap: &mut Imap,
    account: &Account,
    targets: &[ThreadTarget],
) -> Result<ArchiveResult, String> {
    if !imap.has_capability("MOVE") {
        return Err("This mail server cannot archive messages.".into());
    }
    let mailbox = imap
        .archive_mailbox()?
        .ok_or("This mail account has no archive folder.")?;
    let scan = scan(imap, SCAN_MAX, Some(account), None)?;
    let (uids, thread_ids) = select_messages(&scan.summaries, targets, |_| true);
    if uids.is_empty() {
        return Err(gone());
    }
    select_inbox(imap, scan.uid_validity)?;
    let moved = imap.move_to(&uid_set(&uids), &mailbox)?;
    // Undo is offered only when every message can be brought back.
    let undo = moved
        .filter(|moved| moved.uids.len() == uids.len())
        .map(|moved| {
            remember(Undo {
                token: uuid::Uuid::new_v4().to_string(),
                account_id: account.id.clone(),
                revision: account.updated_at,
                mailbox,
                uid_validity: moved.uid_validity,
                uids: moved.uids,
                at: Instant::now(),
            })
        });
    Ok(ArchiveResult { thread_ids, undo })
}

pub(in crate::messaging) fn archive(
    account: &Account,
    secret: &mut Secret,
    targets: &[ThreadTarget],
) -> Result<ArchiveResult, String> {
    let (_, mut imap) = signed_in(account, secret)?;
    let result = archive_in(&mut imap, account, targets);
    imap.logout();
    result.map_err(incoming)
}

fn remember(undo: Undo) -> String {
    let token = undo.token.clone();
    let mut undos = UNDOS.lock().unwrap_or_else(PoisonError::into_inner);
    undos.retain(|kept| kept.at.elapsed() < UNDO_WINDOW);
    if undos.len() >= MAX_UNDOS {
        undos.remove(0);
    }
    undos.push(undo);
    token
}

fn find_undo(account: &Account, token: &str) -> Result<Undo, String> {
    UNDOS
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .iter()
        .find(|undo| {
            undo.token == token
                && undo.account_id == account.id
                && undo.revision == account.updated_at
                && undo.at.elapsed() < UNDO_WINDOW
        })
        .cloned()
        .ok_or_else(|| "This archive can no longer be undone.".into())
}

fn unarchive_in(imap: &mut Imap, undo: &Undo) -> Result<(), String> {
    if imap.select(&undo.mailbox)? != Some(undo.uid_validity) {
        return Err("The archive changed, so this cannot be undone.".into());
    }
    imap.move_to(&uid_set(&undo.uids), "INBOX")?;
    UNDOS
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .retain(|kept| kept.token != undo.token);
    Ok(())
}

pub(in crate::messaging) fn unarchive(
    account: &Account,
    secret: &mut Secret,
    token: &str,
) -> Result<(), String> {
    let undo = find_undo(account, token)?;
    let (_, mut imap) = signed_in(account, secret)?;
    let result = unarchive_in(&mut imap, &undo);
    imap.logout();
    result.map_err(incoming)
}

#[cfg(test)]
#[path = "owner_tests.rs"]
mod tests;
