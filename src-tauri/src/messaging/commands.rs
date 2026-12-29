use super::oauth::{self, BrowserPoll, BrowserStart};
use super::snapshots::{self, CachedPage, CachedThreads};
use super::store::{valid_id, Store, STORE_LOCK};
use super::types::{
    now_ms, Account, AccountActions, AccountView, ArchiveResult, DevicePoll, DeviceStart,
    MailDraft, Message, MessagePage, Provider, SaveAccountInput, Secret, ThreadList, ThreadTarget,
};
use super::{discord, email, microsoft, slack, teams};
use serde_json::Value;
use std::collections::HashSet;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

#[path = "idle.rs"]
pub(crate) mod idle;

const DEFAULT_THREAD_LIMIT: usize = 50;
const MAX_THREAD_LIMIT: usize = 200;
const MAX_REPLY_CHARS: usize = 20_000;
/// Longest older-page cursor accepted; a Graph next link is the longest kind.
const MAX_CURSOR_BYTES: usize = 2048;
const REPLY_DEDUPE_WINDOW: Duration = Duration::from_secs(600);

#[derive(Default)]
struct Sends {
    in_flight: HashSet<String>,
    recent: Vec<(String, Instant, Message)>,
}

static SENDS: std::sync::LazyLock<Mutex<Sends>> = std::sync::LazyLock::new(Default::default);

fn store(app: &AppHandle) -> Result<Store, String> {
    let root = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?;
    Ok(Store::new(&root))
}

fn view(account: &Account, connected: bool) -> AccountView {
    AccountView {
        id: account.id.clone(),
        provider: account.provider,
        label: account.label.clone(),
        identity: account.identity.clone(),
        config: account.config.clone(),
        connected,
        created_at: account.created_at,
        updated_at: account.updated_at,
    }
}

fn normalize_config(provider: Provider, config: &Value) -> Result<Value, String> {
    match provider {
        Provider::Email => email::normalize_config(config),
        Provider::Slack => slack::normalize_config(config),
        Provider::Discord => discord::normalize_config(config),
        Provider::Teams => teams::normalize_config(config),
    }
}

fn verify(provider: Provider, config: &Value, secret: &mut Secret) -> Result<String, String> {
    match provider {
        Provider::Email => email::verify(config, secret),
        Provider::Slack => slack::verify(config, secret),
        Provider::Discord => discord::verify(config, secret),
        Provider::Teams => teams::verify(config, secret),
    }
}

fn same_mailbox(left: &Account, right: &Account) -> bool {
    left.provider == Provider::Email
        && right.provider == Provider::Email
        && left.identity.eq_ignore_ascii_case(&right.identity)
        && left.config.get("imapHost") == right.config.get("imapHost")
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| error.to_string())?
}

/// Loads one account and its secret together, runs provider work, and persists a
/// refreshed secret only for the same account revision.
fn with_account<T>(
    app: &AppHandle,
    account_id: &str,
    expected_revision: Option<u64>,
    work: impl FnOnce(&Account, &mut Secret) -> Result<T, String>,
) -> Result<T, String> {
    valid_id(account_id)?;
    with_stored_account(&store(app)?, account_id, expected_revision, work)
}

fn with_stored_account<T>(
    store: &Store,
    account_id: &str,
    expected_revision: Option<u64>,
    work: impl FnOnce(&Account, &mut Secret) -> Result<T, String>,
) -> Result<T, String> {
    let (account, original) = {
        let _guard = STORE_LOCK.lock().map_err(|_| "Messaging store is busy.")?;
        let account = store
            .accounts()?
            .into_iter()
            .find(|account| account.id == account_id)
            .ok_or("This account is no longer connected.")?;
        if expected_revision.is_some_and(|revision| account.updated_at != revision) {
            return Err("This account is no longer connected.".into());
        }
        let secret = store
            .secret(account_id)?
            .ok_or("Credentials are missing. Reconnect this account.")?;
        (account, secret)
    };
    let mut secret = original.clone();
    let result = work(&account, &mut secret);
    if secret != original || expected_revision.is_some() {
        let _guard = STORE_LOCK.lock().map_err(|_| "Messaging store is busy.")?;
        let same_revision = store
            .accounts()?
            .iter()
            .any(|stored| stored.id == account_id && stored.updated_at == account.updated_at);
        if expected_revision.is_some() && !same_revision {
            return Err("This account is no longer connected.".into());
        }
        if same_revision && secret != original {
            store.write_secret(account_id, &secret)?;
        }
    }
    result
}

#[cfg(test)]
mod linked_message_tests {
    use super::*;

    #[test]
    fn distinguishes_mailboxes_by_address_and_server() {
        let first = Account {
            id: "one".into(),
            provider: Provider::Email,
            label: "Work".into(),
            identity: "one@example.test".into(),
            config: serde_json::json!({"imapHost": "imap.example.test"}),
            created_at: 1,
            updated_at: 1,
        };
        let mut second = first.clone();
        second.id = "two".into();
        second.identity = "ONE@example.test".into();
        assert!(same_mailbox(&first, &second));
        second.identity = "two@example.test".into();
        assert!(!same_mailbox(&first, &second));
        second.identity.clone_from(&first.identity);
        second.config = serde_json::json!({"imapHost": "mail.example.test"});
        assert!(!same_mailbox(&first, &second));
    }

    #[test]
    fn linked_reads_reject_a_changed_account_before_and_after_provider_work() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::new(dir.path());
        let account = Account {
            id: "mail".into(),
            provider: Provider::Email,
            label: "Mail".into(),
            identity: "first@example.test".into(),
            config: serde_json::json!({}),
            created_at: 1,
            updated_at: 42,
        };
        store.write_accounts(&[account]).unwrap();
        store.write_secret("mail", &Secret::default()).unwrap();

        let stale = with_stored_account(&store, "mail", Some(41), |_, _| {
            panic!("must not read a different account revision")
        });
        assert_eq!(
            stale,
            Err::<(), _>("This account is no longer connected.".into())
        );

        let in_flight = with_stored_account(&store, "mail", Some(42), |account, _| {
            let mut updated = account.clone();
            updated.updated_at = 43;
            store.write_accounts(&[updated])?;
            Ok("private message")
        });
        assert_eq!(
            in_flight,
            Err("This account is no longer connected.".into())
        );
    }
}

#[tauri::command]
pub async fn messaging_list_accounts(app: AppHandle) -> Result<Vec<AccountView>, String> {
    blocking(move || {
        let store = store(&app)?;
        let _guard = STORE_LOCK.lock().map_err(|_| "Messaging store is busy.")?;
        let accounts = store.accounts()?;
        snapshots::purge_orphans(&store, &accounts);
        accounts
            .iter()
            .map(|account| Ok(view(account, store.secret(&account.id)?.is_some())))
            .collect()
    })
    .await
}

#[tauri::command]
pub async fn messaging_discover_email_settings(domain: String) -> Result<Option<Value>, String> {
    email::discover_email_settings(domain).await
}

#[tauri::command]
pub async fn messaging_save_account(
    app: AppHandle,
    input: SaveAccountInput,
) -> Result<AccountView, String> {
    blocking(move || {
        let store = store(&app)?;
        let config = normalize_config(input.provider, &input.config)?;
        let existing = match &input.id {
            Some(id) => {
                valid_id(id)?;
                let _guard = STORE_LOCK.lock().map_err(|_| "Messaging store is busy.")?;
                let account = store
                    .accounts()?
                    .into_iter()
                    .find(|account| &account.id == id)
                    .ok_or("This account is no longer connected.")?;
                if account.provider != input.provider {
                    return Err("The account provider cannot change.".into());
                }
                Some(account)
            }
            None => None,
        };
        // Start from the stored secret on edit; supplied fields replace it, empty fields keep it.
        let mut secret = match &existing {
            Some(account) => store.secret(&account.id)?.unwrap_or_default(),
            None => Secret::new(),
        };
        let sign_in = match &input.auth_handle {
            Some(handle) if oauth::owns(handle) => {
                let (purpose, tokens) = oauth::tokens(handle)?;
                Some((purpose.secret_key(), tokens))
            }
            Some(handle) => Some(("microsoft", microsoft::device_tokens(handle)?)),
            None => None,
        };
        merge_credentials(&mut secret, input.secret.as_ref(), sign_in);
        // Validate before saving; a failure leaves the previous account and secret untouched.
        let identity = verify(input.provider, &config, &mut secret)?;
        let label = input
            .label
            .as_deref()
            .map(str::trim)
            .filter(|label| !label.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| identity.clone());
        let now = now_ms();
        let account = Account {
            id: existing
                .as_ref()
                .map(|account| account.id.clone())
                .unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
            provider: input.provider,
            label,
            identity,
            config,
            created_at: existing
                .as_ref()
                .map(|account| account.created_at)
                .unwrap_or(now),
            updated_at: now,
        };
        let _guard = STORE_LOCK.lock().map_err(|_| "Messaging store is busy.")?;
        let mut accounts = store.accounts()?;
        if existing.is_some() && !accounts.iter().any(|stored| stored.id == account.id) {
            return Err("This account was removed while saving.".into());
        }
        if account.provider == Provider::Email
            && !existing
                .as_ref()
                .is_some_and(|saved| same_mailbox(saved, &account))
            && accounts
                .iter()
                .any(|saved| saved.id != account.id && same_mailbox(saved, &account))
        {
            return Err("This mailbox is already connected. Edit its existing account.".into());
        }
        // Before the first write, so previews are gone even if a later write fails.
        idle::forget(Some(&account.id));
        email::forget_previews(Some(&account.id));
        snapshots::purge(&store, Some(&account.id));
        store.write_secret(&account.id, &secret)?;
        accounts.retain(|stored| stored.id != account.id);
        accounts.push(account.clone());
        store.write_accounts(&accounts)?;
        if let Some(handle) = &input.auth_handle {
            oauth::forget(handle);
            microsoft::forget_device_flow(handle);
        }
        Ok(view(&account, true))
    })
    .await
}

/// Applies supplied secret fields (empty ones keep the stored value) and a finished sign-in.
/// A new Slack bot token replaces a browser sign-in and vice versa, so the latest choice wins.
fn merge_credentials(secret: &mut Secret, fields: Option<&Secret>, sign_in: Option<(&str, Value)>) {
    for (key, value) in fields.into_iter().flatten() {
        if value.as_str().is_some_and(|text| text.trim().is_empty()) {
            continue;
        }
        if key == "botToken" {
            secret.remove("slack");
        }
        secret.insert(key.clone(), value.clone());
    }
    if let Some((key, tokens)) = sign_in {
        if key == "slack" {
            secret.remove("botToken");
        }
        secret.insert(key.into(), tokens);
    }
}

#[tauri::command]
pub async fn messaging_remove_account(app: AppHandle, account_id: String) -> Result<(), String> {
    blocking(move || {
        valid_id(&account_id)?;
        let store = store(&app)?;
        let _guard = STORE_LOCK.lock().map_err(|_| "Messaging store is busy.")?;
        let mut accounts = store.accounts()?;
        accounts.retain(|account| account.id != account_id);
        idle::forget(Some(&account_id));
        email::forget_previews(Some(&account_id));
        snapshots::purge(&store, Some(&account_id));
        store.write_accounts(&accounts)?;
        store.delete_secret(&account_id)
    })
    .await
}

/// Forgets the list previews and protected snapshots of one account, or of all accounts (for
/// example after a lock). Both fences advance before this returns, so late writes are dropped.
#[tauri::command]
pub async fn messaging_forget_previews(
    app: AppHandle,
    account_id: Option<String>,
) -> Result<(), String> {
    if let Some(id) = &account_id {
        valid_id(id)?;
    }
    idle::forget(account_id.as_deref());
    email::forget_previews(account_id.as_deref());
    blocking(move || {
        snapshots::purge(&store(&app)?, account_id.as_deref());
        Ok(())
    })
    .await
}

/// The protected snapshot of an email account's list, shown while the network read runs or
/// when it fails. None when there is none, the account changed or protection is unavailable.
#[tauri::command]
pub async fn messaging_cached_threads(
    app: AppHandle,
    account_id: String,
    account_revision: u64,
) -> Result<Option<CachedThreads>, String> {
    valid_id(&account_id)?;
    blocking(move || {
        Ok(snapshots::cached_threads(
            &store(&app)?,
            &account_id,
            account_revision,
        ))
    })
    .await
}

/// The protected snapshot of a conversation's newest page, under the same rules as the list.
#[tauri::command]
pub async fn messaging_cached_thread(
    app: AppHandle,
    account_id: String,
    account_revision: u64,
    thread_id: String,
) -> Result<Option<CachedPage>, String> {
    valid_id(&account_id)?;
    if thread_id.is_empty() || thread_id.len() > MAX_CURSOR_BYTES {
        return Ok(None);
    }
    blocking(move || {
        Ok(snapshots::cached_page(
            &store(&app)?,
            &account_id,
            account_revision,
            &thread_id,
        ))
    })
    .await
}

#[tauri::command]
pub async fn messaging_list_threads(
    app: AppHandle,
    account_id: String,
    limit: Option<usize>,
    account_revision: Option<u64>,
    with_warning: Option<bool>,
) -> Result<Value, String> {
    let limit = limit
        .unwrap_or(DEFAULT_THREAD_LIMIT)
        .clamp(1, MAX_THREAD_LIMIT);
    // Before any waiting: a clear from now on must keep this load from saving its previews.
    let previews_version = email::previews_version();
    let store = store(&app)?;
    let fence = snapshots::fence(&store, &account_id);
    blocking(move || {
        valid_id(&account_id)?;
        let (list, account) =
            with_stored_account(&store, &account_id, account_revision, |account, secret| {
                let list = match account.provider {
                    Provider::Email => {
                        snapshots::resume_mailbox(&store, account, previews_version);
                        ThreadList {
                            threads: email::list_threads(account, secret, limit, previews_version)?,
                            warning: None,
                        }
                    }
                    Provider::Slack => {
                        let cached =
                            snapshots::cached_threads(&store, &account.id, account.updated_at);
                        ThreadList {
                            threads: slack::refresh_threads(
                                account,
                                secret,
                                limit,
                                cached.as_ref().map_or(&[], |list| list.threads.as_slice()),
                            )?,
                            warning: None,
                        }
                    }
                    Provider::Discord => discord::list_threads(account, secret, limit)?,
                    Provider::Teams => ThreadList {
                        threads: teams::list_threads(account, secret, limit)?,
                        warning: None,
                    },
                };
                Ok((list, account.clone()))
            })?;
        // Never persist a partial result as a complete offline snapshot.
        if list.warning.is_none() {
            snapshots::save_threads(&store, &account, fence, &list.threads);
        }
        if with_warning == Some(true) {
            serde_json::to_value(&list).map_err(|_| "Could not encode threads.".to_string())
        } else {
            serde_json::to_value(&list.threads).map_err(|_| "Could not encode threads.".to_string())
        }
    })
    .await
}

#[tauri::command]
pub async fn messaging_thread_messages(
    app: AppHandle,
    account_id: String,
    thread_id: String,
    before: Option<String>,
    account_revision: Option<u64>,
) -> Result<MessagePage, String> {
    // The cursor is provider-opaque; each provider validates it before it reaches a URL or command.
    if before
        .as_ref()
        .is_some_and(|cursor| cursor.len() > MAX_CURSOR_BYTES)
    {
        return Err("This conversation page is invalid. Reload the conversation.".into());
    }
    let store = store(&app)?;
    let fence = snapshots::fence(&store, &account_id);
    blocking(move || {
        valid_id(&account_id)?;
        let (page, account) =
            with_stored_account(&store, &account_id, account_revision, |account, secret| {
                let before = before.as_deref();
                let page = match account.provider {
                    Provider::Email => email::thread_messages(account, secret, &thread_id, before),
                    Provider::Slack => slack::thread_messages(account, secret, &thread_id, before),
                    Provider::Discord => {
                        discord::thread_messages(account, secret, &thread_id, before)
                    }
                    Provider::Teams => teams::thread_messages(account, secret, &thread_id, before),
                }?;
                Ok((page, account.clone()))
            })?;
        // Only the newest page is kept: it is what a reopened conversation shows first.
        if before.is_none() {
            snapshots::save_page(&store, &account, fence, &thread_id, &page);
        }
        Ok(page)
    })
    .await
}

/// Most conversations one owner action may change.
const MAX_ACTION_THREADS: usize = 50;

fn valid_targets(threads: &[ThreadTarget]) -> Result<(), String> {
    let valid = (1..=MAX_ACTION_THREADS).contains(&threads.len())
        && threads.iter().all(|target| {
            target.through > 0
                && !target.thread_id.is_empty()
                && target.thread_id.len() <= MAX_CURSOR_BYTES
        });
    if valid {
        Ok(())
    } else {
        Err("Invalid conversation selection.".into())
    }
}

fn changed_targets(threads: Vec<ThreadTarget>, ids: &[String]) -> Vec<ThreadTarget> {
    threads
        .into_iter()
        .filter(|target| ids.contains(&target.thread_id))
        .collect()
}

/// What the owner may change on this account. Email capabilities are learned while its list
/// loads, so this never connects; an account whose list was not read yet offers nothing.
#[tauri::command]
pub async fn messaging_account_actions(
    app: AppHandle,
    account_id: String,
    account_revision: u64,
) -> Result<AccountActions, String> {
    blocking(move || {
        with_account(
            &app,
            &account_id,
            Some(account_revision),
            |account, secret| {
                Ok(match account.provider {
                    Provider::Email => email::owner::actions(account),
                    Provider::Slack => AccountActions {
                        mark_read: slack::can_mark_read(secret),
                        ..AccountActions::default()
                    },
                    Provider::Discord | Provider::Teams => AccountActions::default(),
                })
            },
        )
    })
    .await
}

/// Explicit owner action; no read path calls it. Returns the conversations that are now read.
#[tauri::command]
pub async fn messaging_mark_read(
    app: AppHandle,
    account_id: String,
    account_revision: u64,
    threads: Vec<ThreadTarget>,
) -> Result<Vec<String>, String> {
    valid_targets(&threads)?;
    let store = store(&app)?;
    let fence = snapshots::fence(&store, &account_id);
    blocking(move || {
        valid_id(&account_id)?;
        let (ids, account) = with_stored_account(
            &store,
            &account_id,
            Some(account_revision),
            |account, secret| {
                let ids = match account.provider {
                    Provider::Email => email::owner::mark_read(account, secret, &threads),
                    Provider::Slack => slack::mark_read(secret, &threads),
                    Provider::Discord | Provider::Teams => {
                        Err("This account cannot mark messages as read.".into())
                    }
                }?;
                Ok((ids, account.clone()))
            },
        )?;
        let changed = changed_targets(threads, &ids);
        snapshots::settle_threads(&store, &account, fence, &changed, false);
        Ok(ids)
    })
    .await
}

/// Explicit owner action: moves conversations out of the inbox.
#[tauri::command]
pub async fn messaging_archive_threads(
    app: AppHandle,
    account_id: String,
    account_revision: u64,
    threads: Vec<ThreadTarget>,
) -> Result<ArchiveResult, String> {
    valid_targets(&threads)?;
    let store = store(&app)?;
    let fence = snapshots::fence(&store, &account_id);
    blocking(move || {
        valid_id(&account_id)?;
        let (result, account) = with_stored_account(
            &store,
            &account_id,
            Some(account_revision),
            |account, secret| {
                if account.provider != Provider::Email {
                    return Err("This account cannot archive conversations.".into());
                }
                let result = email::owner::archive(account, secret, &threads)?;
                Ok((result, account.clone()))
            },
        )?;
        let changed = changed_targets(threads, &result.thread_ids);
        snapshots::settle_threads(&store, &account, fence, &changed, true);
        Ok(result)
    })
    .await
}

/// Moves the conversations of one earlier archive back to the inbox.
#[tauri::command]
pub async fn messaging_unarchive_threads(
    app: AppHandle,
    account_id: String,
    account_revision: u64,
    undo: String,
) -> Result<(), String> {
    blocking(move || {
        with_account(
            &app,
            &account_id,
            Some(account_revision),
            |account, secret| {
                if account.provider != Provider::Email {
                    return Err("This account cannot archive conversations.".into());
                }
                email::owner::unarchive(account, secret, &undo)
            },
        )
    })
    .await
}

#[tauri::command]
pub async fn messaging_reply(
    app: AppHandle,
    account_id: String,
    account_revision: Option<u64>,
    thread_id: String,
    body: String,
    request_id: String,
    mail: Option<MailDraft>,
) -> Result<Message, String> {
    blocking(move || {
        let body = validate_body(&body, mail.as_ref())?;
        let key = format!("reply\u{0}{account_id}\u{0}{thread_id}\u{0}{request_id}");
        with_account(&app, &account_id, account_revision, |account, secret| {
            send_once(key, &request_id, || {
                if mail.is_some() && account.provider != Provider::Email {
                    return Err("Choose an email account for this message.".into());
                }
                match account.provider {
                    Provider::Email => email::send(
                        account,
                        secret,
                        Some(&thread_id),
                        body,
                        &mail.unwrap_or_default(),
                    ),
                    Provider::Slack => slack::reply(account, secret, &thread_id, body),
                    Provider::Discord => discord::reply(account, secret, &thread_id, body),
                    Provider::Teams => teams::reply(account, secret, &thread_id, body),
                }
            })
        })
    })
    .await
}

#[tauri::command]
pub async fn messaging_send_mail(
    app: AppHandle,
    account_id: String,
    body: String,
    request_id: String,
    mail: MailDraft,
) -> Result<Message, String> {
    blocking(move || {
        let body = validate_body(&body, Some(&mail))?;
        let key = format!("mail\u{0}{account_id}\u{0}{request_id}");
        with_account(&app, &account_id, None, |account, secret| {
            send_once(key, &request_id, || {
                if account.provider != Provider::Email {
                    return Err("Choose an email account for this message.".into());
                }
                email::send(account, secret, None, body, &mail)
            })
        })
    })
    .await
}

fn validate_body<'a>(body: &'a str, mail: Option<&MailDraft>) -> Result<&'a str, String> {
    let body = body.trim();
    if body.is_empty() && mail.is_none_or(|mail| mail.attachments.is_empty()) {
        return Err("Write a message before sending.".into());
    }
    if body.chars().count() > MAX_REPLY_CHARS {
        return Err("This message is too long.".into());
    }
    Ok(body)
}

struct InFlightSend(String);

impl Drop for InFlightSend {
    fn drop(&mut self) {
        if let Ok(mut sends) = SENDS.lock() {
            sends.in_flight.remove(&self.0);
        }
    }
}

fn send_once(
    key: String,
    request_id: &str,
    send: impl FnOnce() -> Result<Message, String>,
) -> Result<Message, String> {
    if request_id.is_empty() || request_id.len() > 128 || request_id.chars().any(char::is_control) {
        return Err("Invalid message request.".into());
    }
    let pending = {
        let mut sends = SENDS.lock().map_err(|_| "Messaging is busy.")?;
        sends
            .recent
            .retain(|(_, at, _)| at.elapsed() < REPLY_DEDUPE_WINDOW);
        if let Some((_, _, message)) = sends.recent.iter().find(|(stored, _, _)| stored == &key) {
            return Ok(message.clone());
        }
        if !sends.in_flight.insert(key.clone()) {
            return Err("This message is already being sent.".into());
        }
        InFlightSend(key)
    };
    let message = send()?;
    if let Ok(mut sends) = SENDS.lock() {
        sends
            .recent
            .push((pending.0.clone(), Instant::now(), message.clone()));
    }
    Ok(message)
}

#[tauri::command]
pub async fn messaging_microsoft_device_start(
    client_id: Option<String>,
    tenant: Option<String>,
    purpose: String,
) -> Result<DeviceStart, String> {
    blocking(move || microsoft::device_start(client_id.as_deref(), tenant.as_deref(), &purpose))
        .await
}

#[tauri::command]
pub async fn messaging_microsoft_device_poll(handle: String) -> Result<DevicePoll, String> {
    blocking(move || microsoft::device_poll(&handle)).await
}

#[tauri::command]
pub async fn messaging_browser_sign_in_start(
    purpose: String,
    client_id: Option<String>,
    client_secret: Option<String>,
    login_hint: Option<String>,
) -> Result<BrowserStart, String> {
    blocking(move || {
        oauth::start(
            oauth::Purpose::parse(&purpose)?,
            client_id.as_deref(),
            client_secret.as_deref(),
            login_hint.as_deref(),
        )
    })
    .await
}

#[tauri::command]
pub async fn messaging_browser_sign_in_poll(handle: String) -> Result<BrowserPoll, String> {
    blocking(move || oauth::poll(&handle)).await
}

#[tauri::command]
pub async fn messaging_browser_sign_in_cancel(handle: String) -> Result<(), String> {
    oauth::cancel(&handle);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn secret(value: Value) -> Secret {
        value.as_object().unwrap().clone()
    }

    #[test]
    fn send_request_rejects_concurrent_duplicates_and_reuses_the_success() {
        let key = "test-send-once".to_string();
        let message = Message {
            id: "message".into(),
            thread_id: "thread".into(),
            author: "Sender".into(),
            author_address: None,
            body: "Sent".into(),
            email_content: None,
            reply_to: Vec::new(),
            at: 0,
            outbound: true,
            attachments: Vec::new(),
        };
        let sent = send_once(key.clone(), "id", || {
            let duplicate = send_once(key.clone(), "id", || unreachable!());
            assert_eq!(
                duplicate.unwrap_err(),
                "This message is already being sent."
            );
            Ok(message.clone())
        });
        assert_eq!(sent.unwrap(), message);
        assert_eq!(send_once(key, "id", || unreachable!()).unwrap(), message);
    }

    #[test]
    fn send_request_can_retry_after_validation_or_transport_failure() {
        let key = "test-send-retry".to_string();
        assert_eq!(
            send_once(key.clone(), "id", || Err("First failure.".into())).unwrap_err(),
            "First failure."
        );
        assert_eq!(
            send_once(key, "id", || Err("Retry ran.".into())).unwrap_err(),
            "Retry ran."
        );
    }

    #[test]
    fn empty_fields_keep_stored_values() {
        let mut stored = secret(json!({ "password": "old" }));
        merge_credentials(&mut stored, Some(&secret(json!({ "password": " " }))), None);
        assert_eq!(stored["password"], "old");
    }

    #[test]
    fn latest_slack_credential_wins() {
        let mut stored = secret(json!({ "slack": { "accessToken": "xoxp" } }));
        merge_credentials(
            &mut stored,
            Some(&secret(json!({ "botToken": "xoxb-1" }))),
            None,
        );
        assert!(!stored.contains_key("slack"));
        merge_credentials(
            &mut stored,
            None,
            Some(("slack", json!({ "accessToken": "xoxp-2" }))),
        );
        assert!(!stored.contains_key("botToken"));
        assert_eq!(stored["slack"]["accessToken"], "xoxp-2");
    }
}
