//! Lets the Host read the work items a message names. The primary workspace window answers
//! (`main` while it exists, otherwise the oldest remaining one), because it knows the group
//! locks and the hidden Jira projects. The chat need not be open in a window.
use super::{pending_window_issuer_matches, receipts, ControlHost, Pending};
use serde_json::{json, Value};
use std::sync::mpsc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

/// Longer than the window's own limit, so items it already read still arrive.
const WINDOW_WAIT: Duration = Duration::from_secs(5);
const MAX_RESULT_BYTES: usize = 4 * 1024 * 1024;

fn admitted_result(response: &Value) -> Result<Value, String> {
    if response["ok"] != true {
        return Err("The app window could not read the work items".into());
    }
    let result = &response["result"];
    if !result.is_array()
        || serde_json::to_vec(result)
            .map_err(|_| "Invalid work item details")?
            .len()
            > MAX_RESULT_BYTES
    {
        return Err("Invalid work item details".into());
    }
    Ok(result.clone())
}

pub(crate) fn read(
    app: &AppHandle,
    action: &str,
    input: &Value,
    source: &crate::remote::NativeServiceReply,
) -> Result<Value, String> {
    let window = crate::window::primary_workspace_label(app)
        .and_then(|label| app.get_webview_window(&label))
        .ok_or("The app window is unavailable")?;
    let issuer = receipts::capture(&window)?;
    let state = app.state::<ControlHost>();
    let id = uuid::Uuid::new_v4().to_string();
    let (reply, receive) = mpsc::channel();
    source.project(|_| {
        let mut host = state
            .inner
            .lock()
            .map_err(|_| "Control service unavailable")?;
        if host.pending.len() >= 24 {
            return Err("Too many pending control requests".into());
        }
        host.pending.insert(
            id.clone(),
            Pending {
                window: window.label().to_owned(),
                reply,
                authority: None,
                assistant_source: None,
                conversation_source: None,
                window_issuer: Some(issuer.clone()),
                effect_started: false,
            },
        );
        Ok(())
    })?;
    let result = app
        .emit_to(
            window.label(),
            "bycoda-control-request",
            json!({ "id": id, "namespace": "work-items", "action": action, "input": input }),
        )
        .map_err(|_| "The app window is unavailable".to_string())
        .and_then(|()| {
            receive
                .recv_timeout(if action == "workItems.read" {
                    WINDOW_WAIT
                } else {
                    Duration::from_secs(14)
                })
                .map_err(|_| "The app window did not answer in time".to_string())
        });
    if let Ok(mut host) = state.inner.lock() {
        host.pending.remove(&id);
    }
    let response = result?;
    if !pending_window_issuer_matches(Some(&issuer), &receipts::capture(&window)?) {
        return Err("The app window changed".into());
    }
    source.project(|_| {
        let result = admitted_result(&response)?;
        if matches!(action, "sessionMail.search" | "sessionMail.read") {
            return result
                .get(0)
                .filter(|item| item.is_object())
                .cloned()
                .ok_or_else(|| "Mail unavailable".to_owned());
        }
        Ok(result)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_bounded_list_leaves_the_window() {
        let items = json!([null, { "kind": "issue", "body": "Text" }]);
        assert_eq!(
            admitted_result(&json!({ "ok": true, "result": items })).unwrap(),
            items
        );
        let refused = admitted_result(&json!({ "ok": false, "error": "secret detail" }));
        assert!(!refused.unwrap_err().contains("secret"));
        assert!(admitted_result(&json!({ "ok": true, "result": {} })).is_err());
        let large = "x".repeat(MAX_RESULT_BYTES);
        assert!(admitted_result(&json!({ "ok": true, "result": [large] })).is_err());
    }
}
