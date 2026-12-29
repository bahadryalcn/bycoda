//! Application-owned consent: native retains the request, source window and deadline.
use super::*;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

/// Largest owner-typed secret accepted from the webview (bytes, UTF-8).
pub(crate) const MAX_SECRET_BYTES: usize = 8192;

pub(crate) struct Prompt<'a> {
    pub title: &'a str,
    pub message: &'a str,
    pub confirm: &'a str,
    pub cancel: &'a str,
}

/// Where a request came from, so the owner can open the conversation or Room that asked.
/// Display and navigation only: authority stays with the source window and its checks.
#[derive(Clone, Copy, Default)]
pub(crate) struct Source<'a> {
    pub session: Option<&'a str>,
    pub thread: Option<&'a str>,
    pub cwd: Option<&'a str>,
}

/// What the webview shows: a yes/no approval, or a masked input whose reply is the owner's text.
#[derive(Clone, Copy)]
pub(crate) enum ApprovalChannel<'a> {
    Approval,
    Secret { field: &'a str },
}

pub(crate) fn ask_window(app: &AppHandle, window: &WebviewWindow, prompt: Prompt<'_>) -> bool {
    ask(app, window, Source::default(), prompt, || Ok(())).unwrap_or(false)
}
pub(crate) fn ask_window_checked(
    app: &AppHandle,
    window: &WebviewWindow,
    prompt: Prompt<'_>,
    check: impl Fn() -> Result<(), String>,
) -> bool {
    ask(app, window, Source::default(), prompt, check).unwrap_or(false)
}
/// Like `ask_window_checked` for a Room operation, with an optional project.
pub(crate) fn ask_room_checked(
    app: &AppHandle,
    window: &WebviewWindow,
    thread: &str,
    cwd: Option<&str>,
    prompt: Prompt<'_>,
    check: impl Fn() -> Result<(), String>,
) -> bool {
    let source = Source {
        thread: Some(thread),
        cwd,
        ..Source::default()
    };
    ask(app, window, source, prompt, check).unwrap_or(false)
}

pub(crate) fn ask_focused(app: &AppHandle, prompt: Prompt<'_>) -> bool {
    ask_focused_result(app, prompt).unwrap_or(false)
}
/// The application's own consent questions: the message is prose for the owner, not an exact
/// operation to inspect, so the webview shows it as text instead of on the code ground.
pub(crate) fn ask_focused_result(app: &AppHandle, prompt: Prompt<'_>) -> Result<bool, String> {
    let windows = crate::window::workspace_windows(app);
    let focused = windows.iter().find(|w| w.is_focused().unwrap_or(false));
    let window = focused.or_else(|| (windows.len() == 1).then(|| &windows[0]));
    ask_as(
        app,
        window.ok_or("Approval source window unavailable")?,
        Source::default(),
        ApprovalChannel::Approval,
        prompt,
        json!({ "presentation": "text" }),
        None,
        || Ok(()),
        decision,
    )
}

pub(crate) fn ask_conversation(
    app: &AppHandle,
    request: &Value,
    prompt: Prompt<'_>,
    check: impl Fn() -> Result<(), String>,
) -> Result<bool, String> {
    ask_conversation_detailed(app, request, prompt, Value::Null, check)
}

/// Like `ask_conversation`, plus a structured preview of the same content the message states.
pub(crate) fn ask_conversation_detailed(
    app: &AppHandle,
    request: &Value,
    prompt: Prompt<'_>,
    details: Value,
    check: impl Fn() -> Result<(), String>,
) -> Result<bool, String> {
    ask_conversation_as(
        app,
        request,
        ApprovalChannel::Approval,
        prompt,
        details,
        check,
        decision,
    )
}

/// Owner-typed secret for the conversation's source window. `None` means cancelled or expired.
pub(crate) fn ask_conversation_secret(
    app: &AppHandle,
    request: &Value,
    prompt: Prompt<'_>,
    field: &str,
    check: impl Fn() -> Result<(), String>,
) -> Result<Option<String>, String> {
    ask_conversation_as(
        app,
        request,
        ApprovalChannel::Secret { field },
        prompt,
        Value::Null,
        check,
        secret_decision,
    )
}

fn ask_conversation_as<T>(
    app: &AppHandle,
    request: &Value,
    channel: ApprovalChannel<'_>,
    prompt: Prompt<'_>,
    details: Value,
    check: impl Fn() -> Result<(), String>,
    decode: impl Fn(&Value) -> Result<T, String>,
) -> Result<T, String> {
    check()?;
    let environment = request["environmentId"]
        .as_str()
        .ok_or("Approval Host required")?;
    let session = request["sessionId"].as_str();
    let thread = request["threadId"].as_str();
    let (label, issuer, conversation) = if let Some(session) = session {
        let cwd = request["cwd"].as_str().ok_or("Approval project required")?;
        let state = app.state::<ControlHost>();
        let host = state
            .inner
            .lock()
            .map_err(|_| "Control service unavailable")?;
        let owner = ConversationWindow::resolve(&host, session, cwd, environment, false)?;
        (
            owner.claim.label.clone(),
            owner.claim.issuer.clone(),
            Some(owner),
        )
    } else {
        let (window, issuer) =
            validate_assistant_source(app, thread.ok_or("Approval source required")?, environment)?;
        (window, issuer, None)
    };
    let window = app
        .get_webview_window(&label)
        .ok_or("Approval window unavailable")?;
    ask_as(
        app,
        &window,
        conversation_source(request),
        channel,
        prompt,
        details,
        room_operation_id(request),
        || {
            check()?;
            let now = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(|_| "Clock unavailable")?
                .as_millis() as u64;
            if request["deadline"]
                .as_u64()
                .is_none_or(|deadline| deadline <= now)
            {
                return Err("Approval source expired".into());
            }
            if let Some(owner) = &conversation {
                owner.check_app(app)?;
            } else {
                let (current, current_issuer) = validate_assistant_source(
                    app,
                    thread.ok_or("Approval source required")?,
                    environment,
                )?;
                if current != label || !Arc::ptr_eq(&current_issuer, &issuer) {
                    return Err("Approval source changed".into());
                }
            }
            Ok(())
        },
        decode,
    )
}

/// The conversation that asked, or the Room when no conversation did, and the project it acts on.
fn conversation_source(request: &Value) -> Source<'_> {
    let session = request["sessionId"].as_str();
    Source {
        session,
        thread: if session.is_some() {
            None
        } else {
            request["threadId"].as_str()
        },
        cwd: request["cwd"].as_str(),
    }
}

fn room_operation_id(request: &Value) -> Option<&str> {
    if request["threadId"].as_str().is_none() || request["sessionId"].as_str().is_some() {
        return None;
    }
    let input = &request["input"];
    input["operation"]["input"]["requestId"]
        .as_str()
        .or_else(|| input["requestId"].as_str())
        .or_else(|| input["operationId"].as_str())
}

fn ask(
    app: &AppHandle,
    window: &WebviewWindow,
    source: Source<'_>,
    prompt: Prompt<'_>,
    check: impl Fn() -> Result<(), String>,
) -> Result<bool, String> {
    ask_as(
        app,
        window,
        source,
        ApprovalChannel::Approval,
        prompt,
        Value::Null,
        None,
        check,
        decision,
    )
}

fn ask_as<T>(
    app: &AppHandle,
    window: &WebviewWindow,
    source: Source<'_>,
    channel: ApprovalChannel<'_>,
    prompt: Prompt<'_>,
    details: Value,
    operation_id: Option<&str>,
    check: impl Fn() -> Result<(), String>,
    decode: impl Fn(&Value) -> Result<T, String>,
) -> Result<T, String> {
    let issuer = receipts::capture(window)?;
    let state = app.state::<ControlHost>();
    let id = uuid::Uuid::new_v4().to_string();
    let (reply, receive) = mpsc::channel();
    check()?;
    issuer.with_live(|| {
        let mut host = state
            .inner
            .lock()
            .map_err(|_| "Control service unavailable")?;
        if host.pending.len() >= 24 {
            return Err("Too many pending approvals".into());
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
    let (namespace, action) = match channel {
        ApprovalChannel::Approval => ("owner-approval", "owner.approval"),
        ApprovalChannel::Secret { .. } => ("owner-secret", "owner.secret"),
    };
    let result = (|| {
        let deadline = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| "Clock unavailable")?
            .as_millis() as u64
            + 240_000;
        let mut input = json!({"title":prompt.title,"message":prompt.message,"confirmLabel":prompt.confirm,"cancelLabel":prompt.cancel,"deadline":deadline});
        if !details.is_null() {
            input["details"] = details;
        }
        if let Some(operation_id) = operation_id {
            input["operationId"] = json!(operation_id);
        }
        if let ApprovalChannel::Secret { field } = channel {
            input["fieldLabel"] = json!(field);
        }
        let event = json!({
            "id":id, "namespace":namespace, "action":action, "sessionId":source.session,
            "threadId":source.thread, "cwd":source.cwd, "input":input,
        });
        let last_offer = std::cell::Cell::new(Instant::now() - Duration::from_secs(2));
        wait_for_decision(
            &receive,
            || {
                check()?;
                let current = receipts::capture(window)?;
                if !pending_window_issuer_matches(Some(&issuer), &current) {
                    return Err("Approval window changed".into());
                }
                if last_offer.get().elapsed() >= Duration::from_secs(1) {
                    app.emit_to(window.label(), "bycoda-control-request", &event)
                        .map_err(|_| "Approval window unavailable")?;
                    last_offer.set(Instant::now());
                }
                Ok(())
            },
            Duration::from_secs(240),
            &decode,
        )
    })();
    if let Ok(mut host) = state.inner.lock() {
        host.pending.remove(&id);
    }
    let _ = app.emit_to(window.label(), "bycoda-control-request", json!({"id":id,"namespace":format!("{namespace}-ended"),"action":format!("{action}.ended"),"input":{}}));
    result
}

fn wait_for_decision<T>(
    receive: &mpsc::Receiver<Value>,
    check: impl Fn() -> Result<(), String>,
    timeout: Duration,
    decode: impl Fn(&Value) -> Result<T, String>,
) -> Result<T, String> {
    let start = Instant::now();
    loop {
        check()?;
        if start.elapsed() >= timeout {
            return Err("Approval expired".into());
        }
        match receive
            .recv_timeout(Duration::from_millis(100).min(timeout.saturating_sub(start.elapsed())))
        {
            Ok(value) => {
                check()?;
                if start.elapsed() >= timeout {
                    return Err("Approval expired".into());
                }
                return decode(&value);
            }
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(_) => return Err("Approval window closed".into()),
        }
    }
}

/// The exact `{ok: true, result}` envelope written by `control_reply`.
fn envelope(value: &Value) -> Result<&Value, String> {
    value
        .as_object()
        .filter(|object| object.len() == 2 && value["ok"] == true)
        .and_then(|object| object.get("result"))
        .ok_or_else(|| "Approval unavailable".to_string())
}

fn decision(value: &Value) -> Result<bool, String> {
    envelope(value)?
        .as_bool()
        .ok_or_else(|| "Invalid approval decision".to_string())
}

/// `null` is the only cancellation; any non-string or oversized reply is refused.
fn secret_decision(value: &Value) -> Result<Option<String>, String> {
    match envelope(value)? {
        Value::Null => Ok(None),
        Value::String(text) if !text.is_empty() && text.len() <= MAX_SECRET_BYTES => {
            Ok(Some(text.clone()))
        }
        _ => Err("Invalid secret input".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn names_the_conversation_or_else_the_room_that_asked() {
        let coding = json!({ "sessionId": "s1", "threadId": "room", "cwd": "/repo" });
        let source = conversation_source(&coding);
        assert_eq!(
            (source.session, source.thread, source.cwd),
            (Some("s1"), None, Some("/repo"))
        );
        let room = json!({ "threadId": "room", "cwd": "/repo" });
        let source = conversation_source(&room);
        assert_eq!(
            (source.session, source.thread, source.cwd),
            (None, Some("room"), Some("/repo"))
        );
    }
    #[test]
    fn reports_the_reviewed_room_effect_id_instead_of_the_approval_id() {
        let request = json!({
            "id": "native-approval",
            "threadId": "room",
            "input": { "operation": { "input": { "requestId": "crew-save" } } }
        });
        assert_eq!(room_operation_id(&request), Some("crew-save"));
        let mut coding_approval = request;
        coding_approval["sessionId"] = json!("unrelated-session");
        assert_eq!(room_operation_id(&coding_approval), None);
    }
    #[test]
    fn exact_decisions_only_and_revocation_wins_over_a_queued_yes() {
        assert_eq!(decision(&json!({"ok":true,"result":true})), Ok(true));
        assert_eq!(decision(&json!({"ok":true,"result":false})), Ok(false));
        for value in [
            json!({"ok":true,"result":"true"}),
            json!({"ok":true,"result":true,"extra":true}),
            json!({"ok":false,"result":true}),
        ] {
            assert!(decision(&value).is_err());
        }
        let (send, receive) = mpsc::channel();
        send.send(json!({"ok":true,"result":true})).unwrap();
        assert!(wait_for_decision(
            &receive,
            || Err("revoked".into()),
            Duration::from_secs(1),
            decision
        )
        .is_err());
        assert!(wait_for_decision(&receive, || Ok(()), Duration::ZERO, decision).is_err());
        let checks = std::cell::Cell::new(0);
        assert!(wait_for_decision(
            &receive,
            || {
                checks.set(checks.get() + 1);
                if checks.get() == 2 {
                    Err("source retired before decision".into())
                } else {
                    Ok(())
                }
            },
            Duration::from_secs(1),
            decision,
        )
        .is_err());
    }

    #[test]
    fn wait_for_decision_exits_when_cancelled_during_wait() {
        let (_keep_open, receive) = mpsc::channel();
        let polls = std::cell::Cell::new(0);
        let started = Instant::now();
        let result = wait_for_decision(
            &receive,
            || {
                polls.set(polls.get() + 1);
                if polls.get() >= 2 {
                    Err("request cancelled while open".into())
                } else {
                    Ok(())
                }
            },
            Duration::from_secs(30),
            decision,
        );
        assert_eq!(result.unwrap_err(), "request cancelled while open");
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn secret_replies_are_exact_strings_or_null_cancellation() {
        assert_eq!(secret_decision(&json!({"ok":true,"result":null})), Ok(None));
        assert_eq!(
            secret_decision(&json!({"ok":true,"result":"token-value"})),
            Ok(Some("token-value".to_string()))
        );
        let oversized = "x".repeat(MAX_SECRET_BYTES + 1);
        for value in [
            json!({"ok":true}),
            json!({"ok":true,"result":""}),
            json!({"ok":true,"result":true}),
            json!({"ok":true,"result":{"value":"x"}}),
            json!({"ok":true,"result":oversized}),
            json!({"ok":true,"result":"x","extra":1}),
            json!({"ok":false,"result":"x"}),
        ] {
            let error = secret_decision(&value).expect_err("malformed secret reply");
            assert!(!error.contains('x'));
        }
    }
}
