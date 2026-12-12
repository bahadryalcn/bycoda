//! One cancellable read-only IMAP subscription per mailbox. Regular polling stays available.
use super::{blocking, email, with_account, AppHandle, Provider};
use std::collections::HashMap;
use std::net::{Shutdown, TcpStream};
use std::sync::{LazyLock, Mutex};

struct Watch {
    token: String,
    socket: Option<TcpStream>,
}

static WATCHES: LazyLock<Mutex<HashMap<String, Watch>>> = LazyLock::new(Default::default);

impl Drop for Watch {
    fn drop(&mut self) {
        if let Some(socket) = &self.socket {
            let _ = socket.shutdown(Shutdown::Both);
        }
    }
}

pub(super) fn forget(account_id: Option<&str>) {
    if let Ok(mut watches) = WATCHES.lock() {
        watches.retain(|id, _| account_id.is_some_and(|account| account != id));
    }
}

#[tauri::command]
pub fn messaging_stop_watch(account_id: String, token: String) {
    if let Ok(mut watches) = WATCHES.lock() {
        if watches
            .get(&account_id)
            .is_some_and(|watch| watch.token == token)
        {
            watches.remove(&account_id);
        }
    }
}

#[tauri::command]
pub async fn messaging_watch_inbox(
    app: AppHandle,
    account_id: String,
    revision: u64,
    token: String,
) -> Result<bool, String> {
    super::valid_id(&account_id)?;
    if token.is_empty() || token.len() > 80 {
        return Err("Invalid watch token.".into());
    }
    {
        let mut watches = WATCHES.lock().map_err(|_| "Mailbox watch unavailable.")?;
        if watches.len() >= 4 || watches.contains_key(&account_id) {
            return Err("Mailbox watch busy.".into());
        }
        watches.insert(
            account_id.clone(),
            Watch {
                token: token.clone(),
                socket: None,
            },
        );
    }
    let id = account_id.clone();
    let owner = token.clone();
    let result = blocking(move || {
        let watch = with_account(&app, &id, Some(revision), |account, secret| {
            if account.provider != Provider::Email {
                return Ok(None);
            }
            email::prepare_watch(account, secret)
        })?;
        let Some(watch) = watch else {
            return Ok(false);
        };
        {
            let mut watches = WATCHES.lock().map_err(|_| "Mailbox watch unavailable.")?;
            let Some(entry) = watches.get_mut(&id).filter(|entry| entry.token == owner) else {
                return Ok(false);
            };
            entry.socket = Some(watch.socket()?);
        }
        watch.wait()
    })
    .await;
    messaging_stop_watch(account_id, token);
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stale_cleanup_cannot_cancel_a_replacement_watch_but_account_removal_can() {
        let id = "watch-test".to_string();
        WATCHES.lock().unwrap().insert(
            id.clone(),
            Watch {
                token: "new".into(),
                socket: None,
            },
        );
        messaging_stop_watch(id.clone(), "old".into());
        assert!(WATCHES.lock().unwrap().contains_key(&id));
        forget(Some(&id));
        assert!(!WATCHES.lock().unwrap().contains_key(&id));
    }
}
