use super::*;

/// The Host prefixes up to 24 project characters to the agent's 80-character name.
fn secret_input_fields(input: &Value) -> Result<(String, String), String> {
    let text = |key: &str, max: usize| -> Result<String, String> {
        let value = input[key].as_str().ok_or("Secret request required")?;
        if value.trim().is_empty()
            || value.chars().count() > max
            || value.chars().any(char::is_control)
        {
            return Err("Invalid secret request".into());
        }
        Ok(value.to_owned())
    };
    Ok((text("name", 105)?, text("purpose", 300)?))
}

/// Structured preview of an operation `inbox_approval_message` already validated; the text stays the record.
fn inbox_approval_details(operation: &Value, cwd: &str, thread: &str) -> Result<Value, String> {
    if cwd.chars().any(char::is_control) {
        return Err("Invalid project directory".into());
    }
    let item = &operation["item"];
    let key = item["identifier"]
        .as_str()
        .or_else(|| item["id"].as_str())
        .unwrap_or("");
    let target = format!(
        "{} #{} {key}",
        item["repo"].as_str().unwrap_or(""),
        item["number"]
            .as_u64()
            .ok_or("Inbox item number required")?
    );
    let mut details = json!({
        "kind": "inbox",
        "action": operation["action"],
        "project": cwd,
        "provider": item["provider"],
        "target": target.trim(),
        "replyTo": operation["inReplyTo"].as_str().filter(|id| !id.is_empty()),
        "thread": (!thread.is_empty()).then_some(thread),
    });
    match operation["action"].as_str() {
        Some("review") => {
            details["review"] = crate::github_review::ReviewInput::approval_details(operation)?
        }
        Some("comment") => details["body"] = operation["body"].clone(),
        Some("jira-comment-images") => {
            details["action"] = json!("comment");
            details["body"] = operation["body"].clone();
        }
        _ => {
            details["prAction"] = operation["prAction"].clone();
            details["headSha"] = operation["expectedHeadOid"].clone();
        }
    }
    Ok(escape_approval_value(&details))
}

/// A Global assistant thread has no project folder; every other source must name one.
fn mcp_approval_project(request: &Value) -> Result<&str, String> {
    if request.get("cwd").is_none()
        && request.get("sessionId").is_none()
        && request.get("projectId").is_none()
        && request["threadId"].as_str().is_some()
    {
        return Ok("(none, Global assistant)");
    }
    request["cwd"]
        .as_str()
        .filter(|value| !value.trim().is_empty() && !value.chars().any(char::is_control))
        .ok_or_else(|| "Project directory required".into())
}

/// Agent-supplied MCP call text is bounded and control-free before the owner sees it.
fn mcp_call_approval_message(request: &Value) -> Result<String, String> {
    let input = &request["input"];
    let text = |key: &str, max: usize| -> Result<String, String> {
        let value = input[key].as_str().ok_or("MCP call details required")?;
        if value.trim().is_empty()
            || value.chars().count() > max
            || value.chars().any(char::is_control)
        {
            return Err("Invalid MCP call details".into());
        }
        Ok(escape_approval_direction(value))
    };
    // A delegated conversation's call names it, so the owner knows which conversation asks.
    let requester = match input.get("requester") {
        None => String::new(),
        Some(_) => format!("Requested by: {}\n", text("requester", 200)?),
    };
    let notice = if input["privateReadOnce"].as_bool() == Some(true) {
        "Allow this read once? The requested private data will be shared with the model in this conversation. Each new read requires your approval."
    } else {
        "This MCP tool may change data outside bycoda. Approving allows this tool for the rest of this conversation."
    };
    Ok(format!(
        "{}Project: {}\nServer: {}\nTool: {}\nArguments: {}\n\n{notice}",
        requester,
        escape_approval_direction(mcp_approval_project(request)?),
        text("server", 100)?,
        text("tool", 200)?,
        text("arguments", 2000)?,
    ))
}

fn mcp_connection_approval_message(request: &Value) -> Result<String, String> {
    let input = &request["input"];
    let project = mcp_approval_project(request)?;
    let server = input["server"]
        .as_str()
        .filter(|name| {
            !name.trim().is_empty()
                && name.chars().count() <= 100
                && !name.chars().any(char::is_control)
        })
        .ok_or("Invalid MCP connection name")?;
    let scope = match input["scope"].as_str() {
        Some("project") => "Project",
        Some("user") => "User. This change affects every project.",
        _ => return Err("Invalid MCP connection scope".into()),
    };
    let operation = match input["operation"].as_str() {
        Some("reimport") => "Apply the current provider-file settings to this connection",
        Some("remove") => "Forget this connection whose provider-file entry was removed",
        Some("enable") => "Enable this connection",
        Some("disable") => "Disable this connection",
        _ => return Err("Invalid MCP connection operation".into()),
    };
    Ok(format!(
        "Project: {}\nConnection: {}\nScope: {scope}\nOperation: {operation}",
        escape_approval_direction(project),
        escape_approval_direction(server),
    ))
}

/// Whether a Full access coding session admits this request without a prompt. The Host answers
/// from its own session record and the owner's exclusions, never from tool input; any other
/// reply, an older Host's included, keeps the prompt.
fn session_full_access(
    request: &Value,
    issuer: &Arc<crate::remote::NativeServiceChannel>,
    action: &str,
) -> Result<bool, String> {
    let admitted = issuer.project(
        "conversation.desktop.authorize",
        json!({"id": request["id"], "action": format!("{action}.permission")}),
        |reply| Ok(session_full_access_reply(reply)),
    )?;
    if admitted {
        log::info!("{action} admitted by the session's Full access mode");
    }
    Ok(admitted)
}

fn session_full_access_reply(reply: &Value) -> bool {
    reply.as_object().is_some_and(|reply| {
        reply.len() == 2
            && reply.get("authorized") == Some(&Value::Bool(true))
            && reply.get("fullAccess") == Some(&Value::Bool(true))
    })
}

fn approval_project_cwd(request: &Value) -> Result<String, String> {
    let cwd = request["cwd"]
        .as_str()
        .filter(|value| !value.trim().is_empty() && !value.chars().any(char::is_control))
        .ok_or("Project directory required")?;
    Ok(escape_approval_direction(cwd))
}

fn secret_approval_message(request: &Value) -> Result<(String, String), String> {
    let (name, purpose) = secret_input_fields(&request["input"])?;
    let message = format!(
        "Project: {}\nName: {}\nPurpose: {}",
        approval_project_cwd(request)?,
        escape_approval_direction(&name),
        escape_approval_direction(&purpose),
    );
    Ok((name, message))
}

fn mail_request_message(action: &str, input: &Value) -> Result<String, String> {
    let fields = input.as_object().ok_or("Invalid mail request")?;
    match action {
        "sessionMail.search" if fields.is_empty() => Ok("Share recent email subjects, participants and mailbox addresses with this session's AI provider?".into()),
        "sessionMail.search" if fields.len() == 1 => {
            let query = input["query"]
                .as_str()
                .filter(|q| q.chars().count() <= 512 && !q.chars().any(char::is_control))
                .ok_or("Invalid mail request")?;
            Ok(format!(
                "Share matching email subjects, participants and mailbox addresses with this session's AI provider?\nSearch: {}",
                escape_approval_direction(query)
            ))
        }
        "sessionMail.read" if fields.len() == 1 => {
            let reference = input["ref"]
                .as_str()
                .filter(|r| !r.is_empty() && r.len() <= 2048 && !r.chars().any(char::is_control))
                .ok_or("Invalid mail request")?;
            Ok(format!(
                "Share recent plain-text messages from this mail thread with this session's AI provider?\nReference: {}",
                escape_approval_direction(reference)
            ))
        }
        _ => Err("Invalid mail request".into()),
    }
}

fn mail_approval_message(action: &str, request: &Value) -> Result<String, String> {
    let cwd = approval_project_cwd(request)?;
    Ok(format!(
        "{}\nProject: {cwd}",
        mail_request_message(action, &request["input"])?
    ))
}

pub(super) fn read_mail(
    app: &AppHandle,
    request: &Value,
    issuer: &Arc<crate::remote::NativeServiceChannel>,
    taken: &crate::remote::NativeServiceReply,
    action: &str,
) -> Result<Value, String> {
    let message = mail_approval_message(action, request)?;
    let check = || {
        taken.check()?;
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(|_| "Clock unavailable")?
            .as_millis() as u64;
        if !issuer.is_current()
            || request["deadline"]
                .as_u64()
                .is_none_or(|deadline| deadline <= now)
        {
            return Err("Mail request expired".to_string());
        }
        Ok(())
    };
    let recheck = |full: bool| -> Result<(), String> {
        check()?;
        let authorized = issuer.project(
            "conversation.desktop.authorize",
            json!({"id": request["id"], "action": action}),
            |reply| Ok(reply == &json!({"authorized":true})),
        )?;
        if !authorized || (full && !session_full_access(request, issuer, action)?) {
            return Err("Mail access revoked".into());
        }
        check()
    };
    recheck(false)?;
    let full = session_full_access(request, issuer, action)?;
    if !full
        && !crate::control::owner_approval::ask_conversation(
            app,
            request,
            crate::control::owner_approval::Prompt {
                title: "Bycoda — Mail access",
                message: &message,
                confirm: "Allow once",
                cancel: "Cancel",
            },
            check,
        )?
    {
        return Err("Mail access declined".into());
    }
    recheck(full)?;
    let result = crate::control::work_items::read(app, action, &request["input"], taken)?;
    // A session can lose authority while the desktop waits for the IMAP server.
    recheck(full)?;
    Ok(result)
}

struct ApprovalErrors {
    issuer_changed: &'static str,
    expired: &'static str,
    revoked: &'static str,
}

const APPROVAL_POLL_INTERVAL: std::time::Duration = std::time::Duration::from_secs(1);

fn verify_approval_liveness(
    deadline: Option<u64>,
    now_ms: u64,
    errors: &ApprovalErrors,
    check_taken: impl Fn() -> Result<(), String>,
    issuer_current: impl Fn() -> bool,
    authorize: impl Fn() -> Result<bool, String>,
) -> Result<(), String> {
    check_taken()?;
    if !issuer_current() {
        return Err(errors.issuer_changed.into());
    }
    if deadline.is_none_or(|deadline| deadline <= now_ms) {
        return Err(errors.expired.into());
    }
    if !authorize()? {
        return Err(errors.revoked.into());
    }
    check_taken()
}

fn check_relay_approval(
    request: &Value,
    issuer: &Arc<crate::remote::NativeServiceChannel>,
    taken: &crate::remote::NativeServiceReply,
    action: &str,
    errors: &ApprovalErrors,
) -> Result<(), String> {
    let at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| "Clock unavailable")?
        .as_millis() as u64;
    verify_approval_liveness(
        request["deadline"].as_u64(),
        at,
        errors,
        || taken.check(),
        || issuer.is_current(),
        || {
            issuer.project(
                "conversation.desktop.authorize",
                json!({"id": request["id"], "action": action}),
                |result| Ok(result["authorized"] == true),
            )
        },
    )
}

fn dialog_liveness_check(
    last_check: &std::cell::Cell<std::time::Instant>,
    interval: std::time::Duration,
    check_taken: impl Fn() -> Result<(), String>,
    check_live: impl Fn() -> Result<(), String>,
) -> Result<(), String> {
    check_taken()?;
    if last_check.get().elapsed() >= interval {
        check_live()?;
        last_check.set(std::time::Instant::now());
    }
    Ok(())
}

fn run_checked_approval(
    check_live: impl Fn() -> Result<(), String>,
    full_access: impl Fn() -> Result<bool, String>,
    ask: impl FnOnce(&dyn Fn() -> Result<(), String>) -> Result<bool, String>,
    check_taken: impl Fn() -> Result<(), String>,
) -> Result<bool, String> {
    check_live()?;
    let full = full_access()?;
    let approved = if full {
        true
    } else {
        let last_check = std::cell::Cell::new(std::time::Instant::now());
        let keep_alive = || {
            dialog_liveness_check(
                &last_check,
                APPROVAL_POLL_INTERVAL,
                &check_taken,
                &check_live,
            )
        };
        ask(&keep_alive)?
    };
    check_live()?;
    if full && !full_access()? {
        return Err("Approval authority revoked".into());
    }
    Ok(approved)
}

struct TargetQueue {
    active: Option<u64>,
    waiting: std::collections::VecDeque<u64>,
}

struct TargetGateState {
    next_ticket: u64,
    queues: std::collections::HashMap<String, TargetQueue>,
}

/// Bounded per-target FIFO admission for native prompts so independent conversations do not block
/// each other while same-target prompts stay ordered and respect cancellation while queued.
struct TargetApprovalGate {
    state: Mutex<TargetGateState>,
    changed: std::sync::Condvar,
    max_targets: usize,
    max_waiters_per_target: usize,
}

struct TargetApprovalGuard<'a> {
    gate: &'a TargetApprovalGate,
    key: String,
    ticket: u64,
}

impl TargetApprovalGate {
    fn new(max_targets: usize, max_waiters_per_target: usize) -> Self {
        Self {
            state: Mutex::new(TargetGateState {
                next_ticket: 1,
                queues: std::collections::HashMap::new(),
            }),
            changed: std::sync::Condvar::new(),
            max_targets,
            max_waiters_per_target,
        }
    }

    fn acquire(
        &self,
        key: String,
        check: impl Fn() -> Result<(), String>,
    ) -> Result<TargetApprovalGuard<'_>, String> {
        check()?;
        let ticket = {
            let mut state = self
                .state
                .lock()
                .map_err(|_| "Approval queue is unavailable")?;
            if !state.queues.contains_key(&key) && state.queues.len() >= self.max_targets {
                return Err("Too many concurrent approvals".into());
            }
            let ticket = state.next_ticket;
            state.next_ticket = state.next_ticket.wrapping_add(1).max(1);
            let queue = state
                .queues
                .entry(key.clone())
                .or_insert_with(|| TargetQueue {
                    active: None,
                    waiting: std::collections::VecDeque::new(),
                });
            if queue.active.is_none() && queue.waiting.is_empty() {
                queue.active = Some(ticket);
                return Ok(TargetApprovalGuard {
                    gate: self,
                    key,
                    ticket,
                });
            }
            if queue.waiting.len() >= self.max_waiters_per_target {
                return Err("Too many pending approvals for this target".into());
            }
            queue.waiting.push_back(ticket);
            ticket
        };

        loop {
            let ready = {
                let mut state = self
                    .state
                    .lock()
                    .map_err(|_| "Approval queue is unavailable")?;
                let is_turn = state.queues.get(&key).is_some_and(|queue| {
                    queue.active.is_none() && queue.waiting.front() == Some(&ticket)
                });
                if is_turn {
                    if let Some(queue) = state.queues.get_mut(&key) {
                        queue.waiting.pop_front();
                        queue.active = Some(ticket);
                    }
                    true
                } else {
                    let _ = self
                        .changed
                        .wait_timeout(state, std::time::Duration::from_millis(50));
                    false
                }
            };
            if ready {
                let guard = TargetApprovalGuard {
                    gate: self,
                    key,
                    ticket,
                };
                check()?;
                return Ok(guard);
            }
            if let Err(error) = check() {
                if let Ok(mut state) = self.state.lock() {
                    if let Some(queue) = state.queues.get_mut(&key) {
                        queue.waiting.retain(|entry| *entry != ticket);
                        if queue.active.is_none() && queue.waiting.is_empty() {
                            state.queues.remove(&key);
                        }
                    }
                    self.changed.notify_all();
                }
                return Err(error);
            }
        }
    }
}

impl Drop for TargetApprovalGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut state) = self.gate.state.lock() {
            if let Some(queue) = state.queues.get_mut(&self.key) {
                if queue.active == Some(self.ticket) {
                    queue.active = None;
                }
                if queue.active.is_none() && queue.waiting.is_empty() {
                    state.queues.remove(&self.key);
                }
            }
            self.gate.changed.notify_all();
        }
    }
}

fn approval_target_key(family: &str, request: &Value) -> String {
    let environment = request["environmentId"].as_str().unwrap_or("");
    if let Some(session) = request["sessionId"].as_str().filter(|id| !id.is_empty()) {
        format!("{family}\0{environment}\0session:{session}")
    } else if let Some(thread) = request["threadId"].as_str().filter(|id| !id.is_empty()) {
        format!("{family}\0{environment}\0thread:{thread}")
    } else {
        format!(
            "{family}\0{environment}\0request:{}",
            request["id"].as_str().unwrap_or("")
        )
    }
}

/// Returns the serialization key for relay-delivered approvals that must remain ordered per target.
pub(super) fn relay_target_key(request: &Value) -> Option<String> {
    match request["action"].as_str()? {
        "desktop.act.authorize" => Some(approval_target_key("desktop", request)),
        "inbox.write.authorize"
            if !matches!(
                request["input"]["operation"]["action"].as_str(),
                Some("jira-board-transition" | "jira-board-move")
            ) =>
        {
            Some(approval_target_key("inbox", request))
        }
        _ => None,
    }
}

pub(super) fn call(
    app: &AppHandle,
    request: &Value,
    issuer: &Arc<crate::remote::NativeServiceChannel>,
    taken: &crate::remote::NativeServiceReply,
    now: u64,
) -> Result<Value, String> {
    let action = request["action"]
        .as_str()
        .ok_or("Approval action required")?;
    let input = &request["input"];
    if action == "desktop.act.authorize" {
        let approval = desktop_action_approval(request, now)?;
        static DESKTOP_APPROVAL_GATE: OnceLock<TargetApprovalGate> = OnceLock::new();
        let check = || -> Result<(), String> {
            taken.check()?;
            if !issuer.is_current() {
                return Err("Desktop approval issuer changed".into());
            }
            let at = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_err(|_| "Clock unavailable")?
                .as_millis() as u64;
            if approval.deadline <= at {
                return Err("Desktop approval expired; no action was authorized".into());
            }
            let authorized = issuer.project(
                "conversation.desktop.authorize",
                json!({"id": approval.relay_id, "action": "desktop.act.authorize"}),
                |result| {
                    Ok(result.as_object().is_some_and(|value| {
                        value.len() == 1 && value.get("authorized") == Some(&Value::Bool(true))
                    }))
                },
            )?;
            if !authorized {
                return Err("The original desktop action authority was revoked".into());
            }
            taken.check()?;
            Ok(())
        };
        let last_check = std::cell::Cell::new(std::time::Instant::now());
        let wait_check =
            || dialog_liveness_check(&last_check, APPROVAL_POLL_INTERVAL, || taken.check(), check);
        let _gate = DESKTOP_APPROVAL_GATE
            .get_or_init(|| TargetApprovalGate::new(24, 8))
            .acquire(approval_target_key("desktop", request), wait_check)?;
        return desktop_approval_decision(&approval, check, || {
            let dialog_last_check = std::cell::Cell::new(std::time::Instant::now());
            crate::control::owner_approval::ask_conversation_detailed(
                app,
                request,
                crate::control::owner_approval::Prompt {
                    title: "bycoda — Desktop action approval",
                    message: &approval.message,
                    confirm: approval.confirm,
                    cancel: "Cancel",
                },
                approval.details.clone(),
                || {
                    dialog_liveness_check(
                        &dialog_last_check,
                        APPROVAL_POLL_INTERVAL,
                        || taken.check(),
                        check,
                    )
                },
            )
        });
    }
    if action == "management.write.authorize" {
        const MANAGEMENT_ERRORS: ApprovalErrors = ApprovalErrors {
            issuer_changed: "Management approval issuer changed",
            expired: "Management approval expired",
            revoked: "Management authority revoked",
        };
        let (message, operation_hash) = management_approval_message(request)?;
        let details = management_approval_details(request)?;
        let check = || check_relay_approval(request, issuer, taken, action, &MANAGEMENT_ERRORS);
        check()?;
        let standing = crate::assistant_standing_consent::decision(app, request, issuer)?;
        check()?;
        let approved = match standing {
            Some(approved) => approved,
            None => {
                // Stop, a closed voice session or a cancelled request ends the wait on the Host.
                // Ask it about once a second, so the dialog closes with it.
                let last_check = std::cell::Cell::new(std::time::Instant::now());
                crate::control::owner_approval::ask_conversation_detailed(
                    app,
                    request,
                    crate::control::owner_approval::Prompt {
                        title: "bycoda — Application operation approval",
                        message: &(message),
                        confirm: "Approve this exact operation",
                        cancel: "Cancel",
                    },
                    details,
                    || {
                        dialog_liveness_check(
                            &last_check,
                            APPROVAL_POLL_INTERVAL,
                            || taken.check(),
                            check,
                        )
                    },
                )?
            }
        };
        check()?;
        let current_standing = crate::assistant_standing_consent::decision(app, request, issuer)?;
        if (approved && current_standing == Some(false))
            || (standing.is_some() && current_standing != standing)
        {
            return Err("Native assistant consent changed".into());
        }
        // The Host receipt records who admitted the operation.
        return Ok(if approved && standing == Some(true) {
            json!({ "approved": true, "operationHash": operation_hash, "approvedBy": "standingConsent" })
        } else {
            json!({ "approved": approved, "operationHash": operation_hash })
        });
    }
    if matches!(action, "mcp.call.authorize" | "mcp.connection.authorize") {
        let (message, title, confirm) = if action == "mcp.call.authorize" {
            (
                mcp_call_approval_message(request)?,
                "bycoda — MCP tool approval",
                if request["input"]["privateReadOnce"].as_bool() == Some(true) {
                    "Allow this read once"
                } else {
                    "Approve this tool"
                },
            )
        } else {
            (
                mcp_connection_approval_message(request)?,
                "bycoda — MCP connection approval",
                "Approve this change",
            )
        };
        let check = || -> Result<(), String> {
            taken.check()?;
            if !issuer.is_current() {
                return Err("MCP approval issuer changed".into());
            }
            let at = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_err(|_| "Clock unavailable")?
                .as_millis() as u64;
            if request["deadline"]
                .as_u64()
                .is_none_or(|deadline| deadline <= at)
            {
                return Err(if action == "mcp.call.authorize" {
                    "MCP approval expired; the tool was not called".into()
                } else {
                    "MCP approval expired; the connection was not changed".into()
                });
            }
            let allowed = issuer.project(
                "conversation.desktop.authorize",
                json!({"id": request["id"], "action": action}),
                |result| Ok(result["authorized"] == true),
            )?;
            if !allowed {
                return Err("MCP approval authority revoked".into());
            }
            taken.check()
        };
        check()?;
        let approved = crate::control::owner_approval::ask_conversation(
            app,
            request,
            crate::control::owner_approval::Prompt {
                title,
                message: &message,
                confirm,
                cancel: "Cancel",
            },
            || taken.check(),
        )?;
        check()?;
        return Ok(json!({ "approved": approved }));
    }
    if action == "secrets.input.authorize" {
        // The owner-typed value returns only as this relay reply; native neither stores nor logs it.
        let (name, message) = secret_approval_message(request)?;
        let check = || -> Result<(), String> {
            taken.check()?;
            if !issuer.is_current() {
                return Err("Secret approval issuer changed".into());
            }
            let at = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_err(|_| "Clock unavailable")?
                .as_millis() as u64;
            if request["deadline"]
                .as_u64()
                .is_none_or(|deadline| deadline <= at)
            {
                return Err("Secret request expired".into());
            }
            let allowed = issuer.project(
                "conversation.desktop.authorize",
                json!({"id": request["id"], "action": action}),
                |result| Ok(result["authorized"] == true),
            )?;
            if !allowed {
                return Err("Secret request authority revoked".into());
            }
            taken.check()
        };
        check()?;
        let last_check = std::cell::Cell::new(std::time::Instant::now());
        let value = crate::control::owner_approval::ask_conversation_secret(
            app,
            request,
            crate::control::owner_approval::Prompt {
                title: "bycoda — Secret request",
                message: &message,
                confirm: "Save secret",
                cancel: "Cancel",
            },
            &name,
            || {
                taken.check()?;
                // The phone can settle the relay while this native prompt is open.
                if last_check.get().elapsed() >= std::time::Duration::from_secs(1) {
                    check()?;
                    last_check.set(std::time::Instant::now());
                }
                Ok(())
            },
        )?;
        // A request revoked while the owner typed drops the value here instead of returning it.
        check()?;
        return Ok(match value {
            Some(value) => json!({ "value": value }),
            None => json!({ "cancelled": true }),
        });
    }
    if action == "tasks.write.authorize" {
        const TASK_ERRORS: ApprovalErrors = ApprovalErrors {
            issuer_changed: "Task approval issuer changed",
            expired: "Task approval expired",
            revoked: "Task approval authority revoked",
        };
        let operation = &input["operation"];
        let message = task_approval_message(operation)?;
        let check = || check_relay_approval(request, issuer, taken, action, &TASK_ERRORS);
        let approved = run_checked_approval(
            check,
            || session_full_access(request, issuer, action),
            |keep_alive| {
                crate::control::owner_approval::ask_conversation(
                    app,
                    request,
                    crate::control::owner_approval::Prompt {
                        title: "bycoda — Task operation approval",
                        message: &(message),
                        confirm: "Approve this operation",
                        cancel: "Cancel",
                    },
                    keep_alive,
                )
            },
            || taken.check(),
        )?;
        return Ok(json!({ "approved": approved }));
    }
    const INBOX_ERRORS: ApprovalErrors = ApprovalErrors {
        issuer_changed: "Inbox approval issuer changed",
        expired: "Inbox approval expired; no operation was submitted",
        revoked: "Inbox approval authority revoked",
    };
    if action == "inbox.write.authorize"
        && matches!(
            input["operation"]["action"].as_str(),
            Some("jira-board-transition" | "jira-board-move")
        )
    {
        // The desktop board step reviews these changes itself. A Full access coding session
        // gets a one-use permit for this exact change instead; nothing else is approved here.
        let check = || check_relay_approval(request, issuer, taken, action, &INBOX_ERRORS);
        check()?;
        if input["operation"]["cwd"].as_str() != request["cwd"].as_str()
            || !session_full_access(request, issuer, action)?
        {
            check()?;
            return Ok(json!({"approved": false}));
        }
        check()?;
        if !session_full_access(request, issuer, action)? {
            return Err(INBOX_ERRORS.revoked.into());
        }
        let permit = crate::jira::board::mobile_board::issue_session_permit(&input["operation"])?;
        return Ok(json!({"approved": true, "permit": permit}));
    }
    if action == "inbox.write.authorize" {
        // Native-only acknowledgement: the agent cannot supply an approval boolean.
        let cwd = request["cwd"]
            .as_str()
            .ok_or("Project directory required")?;
        let message = inbox_approval_message(&input["operation"], cwd)?;
        static APPROVAL_GATE: OnceLock<TargetApprovalGate> = OnceLock::new();
        let check = || check_relay_approval(request, issuer, taken, action, &INBOX_ERRORS);
        let wait_last_check = std::cell::Cell::new(std::time::Instant::now());
        let _guard = APPROVAL_GATE
            .get_or_init(|| TargetApprovalGate::new(24, 8))
            .acquire(approval_target_key("inbox", request), || {
                dialog_liveness_check(
                    &wait_last_check,
                    APPROVAL_POLL_INTERVAL,
                    || taken.check(),
                    check,
                )
            })?;
        check()?;
        let thread_context = inbox_reply_approval_context(&input["operation"])?;
        let details = inbox_approval_details(&input["operation"], cwd, thread_context.trim())?;
        let issue_permit = (input["operation"]["action"] == "jira-comment-images")
            .then(|| crate::jira::agent_comment::authorize(app, &input["operation"]))
            .transpose()?;
        let approved = run_checked_approval(
            check,
            || session_full_access(request, issuer, action),
            |keep_alive| {
                crate::control::owner_approval::ask_conversation_detailed(
                    app,
                    request,
                    crate::control::owner_approval::Prompt {
                        title: "bycoda — Inbox operation approval",
                        message: &(format!("{message}{thread_context}")),
                        confirm: "Approve this operation",
                        cancel: "Cancel",
                    },
                    details,
                    keep_alive,
                )
            },
            || taken.check(),
        )?;
        let at = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(|_| "Clock unavailable")?
            .as_millis() as u64;
        if approved {
            if let Some(issue_permit) = issue_permit {
                return Ok(json!({ "approved": true, "permit": issue_permit()? }));
            }
        }
        if approved && input["operation"]["action"] == "review" {
            // The desktop submit step consumes this instead of asking the owner a second time.
            crate::desktop_inbox_review::grant_approved_review(&input["operation"], at)?;
        }
        return Ok(json!({"approved": approved}));
    }
    Err("Unsupported approval action".into())
}

#[cfg(test)]
mod secret_tests {
    #[test]
    fn mail_access_describes_only_the_requested_read_and_rejects_forged_consent() {
        use super::mail_request_message;
        use serde_json::json;
        assert!(mail_request_message("sessionMail.search", &json!({})).is_ok());
        let search =
            mail_request_message("sessionMail.search", &json!({"query":"invoice"})).unwrap();
        assert!(search.ends_with("Search: invoice"), "{search}");
        let read = mail_request_message("sessionMail.read", &json!({"ref":"id"})).unwrap();
        assert!(read.contains("plain-text"));
        assert!(read.ends_with("Reference: id"), "{read}");
        assert!(
            mail_request_message("sessionMail.read", &json!({"ref":"id","approved":true})).is_err()
        );
        assert!(mail_request_message("mail.send", &json!({})).is_err());
        for bad in ["a\nb", "a\rb", "a\x1bb", "a\0b"] {
            assert!(mail_request_message("sessionMail.search", &json!({"query": bad})).is_err());
            assert!(mail_request_message("sessionMail.read", &json!({"ref": bad})).is_err());
        }
        let bidi_search =
            mail_request_message("sessionMail.search", &json!({"query": "a\u{202e}b"})).unwrap();
        assert!(!bidi_search.contains('\u{202e}'));
        assert!(bidi_search.contains("\\u202e"));
        let bidi_read =
            mail_request_message("sessionMail.read", &json!({"ref": "a\u{202e}b"})).unwrap();
        assert!(!bidi_read.contains('\u{202e}'));
        assert!(bidi_read.contains("\\u202e"));

        let full = mail_approval_message(
            "sessionMail.search",
            &json!({"cwd": "/repo/a\u{202e}b", "input": {"query": "invoice"}}),
        )
        .unwrap();
        assert!(full.ends_with("Project: /repo/a\\u202eb"), "{full}");
        assert!(mail_approval_message(
            "sessionMail.search",
            &json!({"cwd": "/repo\nFake: 1", "input": {}})
        )
        .is_err());
    }
    use super::*;

    #[test]
    fn only_an_exact_host_reply_skips_a_session_prompt() {
        assert!(session_full_access_reply(
            &json!({"authorized":true,"fullAccess":true})
        ));
        for reply in [
            json!({"authorized":true}),
            json!({"authorized":false}),
            json!({"authorized":true,"fullAccess":false}),
            json!({"authorized":true,"fullAccess":"true"}),
            json!({"authorized":false,"fullAccess":true}),
            json!({"authorized":true,"fullAccess":true,"extra":true}),
            json!(true),
        ] {
            assert!(!session_full_access_reply(&reply), "{reply}");
        }
    }

    #[test]
    fn room_task_and_crew_controls_can_reach_exact_native_review() {
        for action in [
            "sessions.message",
            "sessions.cancel",
            "crews.member.ask",
            "crews.answer",
            "tasks.delete",
            "tasks.transfer",
            "tasks.queue.pause",
            "tasks.review.recheck",
            "tasks.reorder",
            "tasks.notes.resolve",
            "stewards.runNow",
        ] {
            let request = json!({"threadId":"room", "environmentId":"host", "input":{"operation":{"action":action,"input":{},"operationHash":"a".repeat(64)}}});
            assert!(management_approval_message(&request).is_ok(), "{action}");
        }
    }

    #[test]
    fn secret_request_fields_are_bounded_and_control_free() {
        assert!(secret_input_fields(&json!({"name":"NPM_TOKEN","purpose":"publish"})).is_ok());
        assert!(secret_input_fields(&json!({"name":"","purpose":"publish"})).is_err());
        assert!(secret_input_fields(&json!({"name":"a\nb","purpose":"publish"})).is_err());
        assert!(secret_input_fields(&json!({"name":"x".repeat(105),"purpose":"publish"})).is_ok());
        assert!(secret_input_fields(&json!({"name":"x".repeat(106),"purpose":"publish"})).is_err());
        assert!(secret_input_fields(&json!({"name":"A","purpose":"p".repeat(301)})).is_err());
        assert!(secret_input_fields(&json!({"purpose":"publish"})).is_err());
        assert!(secret_approval_message(
            &json!({"cwd":"/repo\nName: fake","input":{"name":"NPM_TOKEN","purpose":"publish"}})
        )
        .is_err());
        let (_, secret_msg) = secret_approval_message(
            &json!({"cwd":"/repo/\u{202e}a","input":{"name":"NPM_TOKEN","purpose":"publish"}}),
        )
        .unwrap();
        assert!(!secret_msg.contains('\u{202e}'));
        assert!(secret_msg.contains("\\u202e"));
    }
}

#[cfg(test)]
mod inbox_preview_tests {
    use super::*;

    #[test]
    fn review_preview_carries_the_validated_review_and_comments() {
        let operation = json!({
            "action": "review", "cwd": "/repo",
            "item": {"provider": "github", "kind": "pr", "repo": "acme/app", "number": 12},
            "commitId": "a".repeat(40), "event": "COMMENT", "body": "Summary",
            "comments": [{"path": "src/a.ts", "line": 9, "side": "RIGHT", "body": "Nit"}],
        });
        let details = inbox_approval_details(&operation, "/repo", "").unwrap();
        assert_eq!(details["target"], "acme/app #12");
        assert_eq!(details["thread"], Value::Null);
        assert_eq!(details["review"]["comments"][0]["path"], "src/a.ts");
        assert_eq!(details["review"]["comments"][0]["startLine"], Value::Null);
        let mut invalid = operation.clone();
        invalid["comments"][0]["line"] = json!(0);
        assert!(inbox_approval_details(&invalid, "/repo", "").is_err());
        assert!(inbox_approval_details(&operation, "/repo\nFake: 1", "").is_err());
        let mut bidi = operation;
        bidi["body"] = json!("Summary \u{202e}hidden");
        let bidi_details = inbox_approval_details(&bidi, "/repo/\u{202e}a", "").unwrap();
        assert_eq!(bidi_details["project"], "/repo/\\u202ea");
        assert!(!bidi_details["review"]["body"]
            .as_str()
            .unwrap_or_default()
            .contains('\u{202e}'));
    }
}

#[cfg(test)]
mod mcp_approval_tests {
    use super::*;

    fn request(input: Value) -> Value {
        json!({"cwd": "/repo", "input": input})
    }

    #[test]
    fn mcp_message_names_server_tool_and_arguments() {
        let message = mcp_call_approval_message(&request(
            json!({"server": "fs", "tool": "write", "arguments": "{\"path\":\"a\"}"}),
        ))
        .unwrap();
        assert!(message.contains("Server: fs"));
        assert!(message.contains("Tool: write"));
        assert!(message.contains("Arguments: {\"path\":\"a\"}"));
        assert!(!message.contains("Requested by"));
    }

    #[test]
    fn mcp_private_read_names_model_and_one_time_scope() {
        let input = json!({"server":"bycoda:email","tool":"accounts","arguments":"{}","privateReadOnce":true});
        let message = mcp_call_approval_message(&request(input)).unwrap();
        assert!(message.contains("shared with the model"));
        assert!(message.contains("read once"));
        assert!(!message.contains("rest of this conversation"));
    }

    #[test]
    fn mcp_message_names_a_delegated_requester_and_rejects_an_injected_one() {
        let mut input = json!({"server": "fs", "tool": "write", "arguments": "{}"});
        input["requester"] = json!("Subagent of \"Fix login\"");
        let message = mcp_call_approval_message(&request(input.clone())).unwrap();
        assert!(message.starts_with("Requested by: Subagent of \"Fix login\"\nProject: /repo"));
        for invalid in [
            json!("a\nServer: other"),
            json!(""),
            json!(5),
            json!("a".repeat(201)),
        ] {
            input["requester"] = invalid;
            assert!(mcp_call_approval_message(&request(input.clone())).is_err());
        }
    }

    #[test]
    fn only_a_global_assistant_thread_may_omit_the_project() {
        let input = json!({"server": "github", "tool": "create_issue", "arguments": "{}"});
        let global = json!({"threadId": "t", "input": input});
        assert!(mcp_call_approval_message(&global)
            .unwrap()
            .contains("Project: (none, Global assistant)"));
        for invalid in [
            json!({"sessionId": "s", "input": input}),
            json!({"threadId": "t", "projectId": "p", "input": input}),
        ] {
            assert!(mcp_call_approval_message(&invalid).is_err());
        }
    }

    #[test]
    fn mcp_connection_message_names_project_scope_and_exact_operation() {
        for (operation, text) in [
            ("reimport", "Apply the current provider-file settings"),
            (
                "remove",
                "Forget this connection whose provider-file entry was removed",
            ),
            ("enable", "Enable this connection"),
            ("disable", "Disable this connection"),
        ] {
            for scope in ["user", "project"] {
                let message = mcp_connection_approval_message(&request(
                    json!({"server": "files", "scope": scope, "operation": operation}),
                ))
                .unwrap();
                assert!(message.contains("Project: /repo\nConnection: files"));
                assert!(message.contains(text));
                assert_eq!(message.contains("affects every project"), scope == "user");
            }
        }
    }

    #[test]
    fn mcp_connection_message_rejects_unknown_operations_and_injected_fields() {
        let valid = json!({"server": "files", "scope": "project", "operation": "enable"});
        for (key, value) in [
            ("server", json!("fake\nOperation: Enable")),
            ("scope", json!("other")),
            ("operation", json!("delete")),
        ] {
            let mut input = valid.clone();
            input[key] = value;
            assert!(mcp_connection_approval_message(&request(input)).is_err());
        }
        let mut invalid_project = request(valid);
        invalid_project["cwd"] = json!("/repo\nScope: User");
        assert!(mcp_connection_approval_message(&invalid_project).is_err());
    }

    #[test]
    fn mcp_fields_are_bounded_control_free_and_direction_escaped() {
        let valid = json!({"server": "fs", "tool": "write", "arguments": "{}"});
        for (key, value) in [
            ("server", json!("")),
            ("server", json!("a".repeat(101))),
            ("tool", json!("a\nb")),
            ("tool", json!("a".repeat(201))),
            ("arguments", json!("x".repeat(2001))),
            ("arguments", json!(5)),
        ] {
            let mut input = valid.clone();
            input[key] = value;
            assert!(mcp_call_approval_message(&request(input)).is_err(), "{key}");
        }
        let mut input = valid.clone();
        input["tool"] = json!("a\u{202e}b");
        let message = mcp_call_approval_message(&request(input)).unwrap();
        assert!(!message.contains('\u{202e}'));
        let mut missing = valid;
        missing.as_object_mut().unwrap().remove("arguments");
        assert!(mcp_call_approval_message(&request(missing)).is_err());
        assert!(mcp_call_approval_message(&json!({"input": {}})).is_err());
    }
}

#[cfg(test)]
mod approval_liveness_tests {
    use super::*;
    use std::cell::Cell;
    use std::time::{Duration, Instant};

    const ERRORS: ApprovalErrors = ApprovalErrors {
        issuer_changed: "issuer changed",
        expired: "expired",
        revoked: "revoked",
    };

    #[test]
    fn verify_approval_liveness_enforces_taken_issuer_deadline_and_authority() {
        assert!(
            verify_approval_liveness(Some(200), 100, &ERRORS, || Ok(()), || true, || Ok(true),)
                .is_ok()
        );
        assert_eq!(
            verify_approval_liveness(
                Some(200),
                100,
                &ERRORS,
                || Err("taken".into()),
                || true,
                || Ok(true),
            )
            .unwrap_err(),
            "taken"
        );
        assert_eq!(
            verify_approval_liveness(Some(200), 100, &ERRORS, || Ok(()), || false, || Ok(true),)
                .unwrap_err(),
            "issuer changed"
        );
        assert_eq!(
            verify_approval_liveness(Some(100), 100, &ERRORS, || Ok(()), || true, || Ok(true),)
                .unwrap_err(),
            "expired"
        );
        assert_eq!(
            verify_approval_liveness(None, 100, &ERRORS, || Ok(()), || true, || Ok(true),)
                .unwrap_err(),
            "expired"
        );
        assert_eq!(
            verify_approval_liveness(Some(200), 100, &ERRORS, || Ok(()), || true, || Ok(false),)
                .unwrap_err(),
            "revoked"
        );
    }

    #[test]
    fn dialog_liveness_check_polls_authority_after_interval_and_always_checks_taken() {
        let live_calls = Cell::new(0usize);
        let last = Cell::new(Instant::now());
        assert!(dialog_liveness_check(
            &last,
            Duration::from_secs(60),
            || Ok(()),
            || {
                live_calls.set(live_calls.get() + 1);
                Ok(())
            },
        )
        .is_ok());
        assert_eq!(live_calls.get(), 0);
        last.set(Instant::now() - Duration::from_secs(2));
        let err = dialog_liveness_check(
            &last,
            Duration::from_secs(1),
            || Ok(()),
            || {
                live_calls.set(live_calls.get() + 1);
                Err("revoked".into())
            },
        )
        .unwrap_err();
        assert_eq!(err, "revoked");
        assert_eq!(live_calls.get(), 1);
    }

    #[test]
    fn run_checked_approval_gates_before_during_and_after_dialog() {
        let asked = Cell::new(false);
        let pre = run_checked_approval(
            || Err("revoked".into()),
            || Ok(false),
            |_| {
                asked.set(true);
                Ok(true)
            },
            || Ok(()),
        );
        assert!(pre.is_err());
        assert!(!asked.get());

        let checks = Cell::new(0usize);
        let post = run_checked_approval(
            || {
                checks.set(checks.get() + 1);
                if checks.get() >= 2 {
                    Err("revoked".into())
                } else {
                    Ok(())
                }
            },
            || Ok(false),
            |keep_alive| {
                keep_alive()?;
                Ok(true)
            },
            || Ok(()),
        );
        assert_eq!(post.unwrap_err(), "revoked");
        assert_eq!(checks.get(), 2);

        let full_calls = Cell::new(0usize);
        let full_revoked = run_checked_approval(
            || Ok(()),
            || {
                full_calls.set(full_calls.get() + 1);
                Ok(full_calls.get() == 1)
            },
            |_| panic!("dialog must not open for full access"),
            || Ok(()),
        );
        assert!(full_revoked.is_err());
    }

    #[test]
    fn target_approval_gate_allows_independent_targets_concurrently() {
        let gate = Arc::new(TargetApprovalGate::new(4, 2));
        let first = gate
            .acquire(
                approval_target_key(
                    "desktop",
                    &json!({"environmentId": "h", "sessionId": "session-a"}),
                ),
                || Ok(()),
            )
            .unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let other_gate = gate.clone();
        let handle = std::thread::spawn(move || {
            let _second = other_gate
                .acquire(
                    approval_target_key(
                        "desktop",
                        &json!({"environmentId": "h", "sessionId": "session-b"}),
                    ),
                    || Ok(()),
                )
                .unwrap();
            tx.send(()).unwrap();
        });
        rx.recv_timeout(Duration::from_secs(1))
            .expect("independent target blocked behind another session");
        drop(first);
        handle.join().unwrap();
    }

    #[test]
    fn target_approval_gate_orders_same_target_fifo_and_drops_cancelled_waiters() {
        use std::sync::atomic::{AtomicBool, Ordering};
        let gate = Arc::new(TargetApprovalGate::new(4, 4));
        let key = approval_target_key(
            "inbox",
            &json!({"environmentId": "h", "sessionId": "same-session"}),
        );
        let first = gate.acquire(key.clone(), || Ok(())).unwrap();

        // Waiter 1 cancels while queued behind `first`.
        let cancelled = Arc::new(AtomicBool::new(false));
        let (w1_done_tx, w1_done_rx) = std::sync::mpsc::channel();
        let g1 = gate.clone();
        let k1 = key.clone();
        let c1 = cancelled.clone();
        let t1 = std::thread::spawn(move || {
            let res = g1.acquire(k1, || {
                if c1.load(Ordering::Acquire) {
                    Err("cancelled".into())
                } else {
                    Ok(())
                }
            });
            w1_done_tx.send(res.err()).unwrap();
        });

        // Wait until waiter 1 is queued.
        while gate
            .state
            .lock()
            .unwrap()
            .queues
            .get(&key)
            .map_or(0, |q| q.waiting.len())
            < 1
        {
            std::thread::yield_now();
        }

        // Waiter 2 and waiter 3 queue in order after waiter 1.
        let order = Arc::new(Mutex::new(Vec::new()));
        let (w2_entered_tx, w2_entered_rx) = std::sync::mpsc::channel();
        let (w2_release_tx, w2_release_rx) = std::sync::mpsc::channel();
        let g2 = gate.clone();
        let k2 = key.clone();
        let o2 = order.clone();
        let t2 = std::thread::spawn(move || {
            let _guard = g2.acquire(k2, || Ok(())).unwrap();
            o2.lock().unwrap().push(2);
            w2_entered_tx.send(()).unwrap();
            w2_release_rx.recv().unwrap();
        });

        while gate
            .state
            .lock()
            .unwrap()
            .queues
            .get(&key)
            .map_or(0, |q| q.waiting.len())
            < 2
        {
            std::thread::yield_now();
        }

        let (w3_done_tx, w3_done_rx) = std::sync::mpsc::channel();
        let g3 = gate.clone();
        let k3 = key.clone();
        let o3 = order.clone();
        let t3 = std::thread::spawn(move || {
            let _guard = g3.acquire(k3, || Ok(())).unwrap();
            o3.lock().unwrap().push(3);
            w3_done_tx.send(()).unwrap();
        });

        while gate
            .state
            .lock()
            .unwrap()
            .queues
            .get(&key)
            .map_or(0, |q| q.waiting.len())
            < 3
        {
            std::thread::yield_now();
        }

        // Cancel waiter 1 while `first` is still held; it exits promptly without waiting.
        cancelled.store(true, Ordering::Release);
        assert_eq!(
            w1_done_rx.recv_timeout(Duration::from_secs(1)).unwrap(),
            Some("cancelled".to_string())
        );
        t1.join().unwrap();

        // Neither waiter 2 nor waiter 3 may enter while `first` is still held.
        assert!(w2_entered_rx.try_recv().is_err());

        // Release `first`: waiter 2 enters first, waiter 3 still waits.
        drop(first);
        w2_entered_rx.recv_timeout(Duration::from_secs(1)).unwrap();
        assert!(w3_done_rx.try_recv().is_err());

        // Release waiter 2: waiter 3 enters next.
        w2_release_tx.send(()).unwrap();
        w3_done_rx.recv_timeout(Duration::from_secs(1)).unwrap();
        t2.join().unwrap();
        t3.join().unwrap();

        assert_eq!(*order.lock().unwrap(), vec![2, 3]);
        assert!(gate.state.lock().unwrap().queues.is_empty());
    }

    #[test]
    fn target_approval_gate_enforces_target_and_waiter_bounds() {
        let gate = TargetApprovalGate::new(1, 0);
        let _held = gate.acquire("a".into(), || Ok(())).unwrap();
        assert!(gate.acquire("b".into(), || Ok(())).is_err());
        assert!(gate.acquire("a".into(), || Ok(())).is_err());
    }

    #[test]
    fn relay_target_key_scopes_prompted_desktop_and_inbox_approvals_only() {
        let desktop = json!({"id": "1", "action": "desktop.act.authorize", "environmentId": "e", "sessionId": "s"});
        let inbox_comment = json!({
            "id": "2",
            "action": "inbox.write.authorize",
            "environmentId": "e",
            "sessionId": "s",
            "input": {"operation": {"action": "comment"}}
        });
        let jira_move = json!({
            "id": "3",
            "action": "inbox.write.authorize",
            "environmentId": "e",
            "sessionId": "s",
            "input": {"operation": {"action": "jira-board-move"}}
        });
        let other =
            json!({"id": "4", "action": "browser.open", "environmentId": "e", "sessionId": "s"});
        assert_eq!(
            relay_target_key(&desktop),
            Some(approval_target_key("desktop", &desktop))
        );
        assert_eq!(
            relay_target_key(&inbox_comment),
            Some(approval_target_key("inbox", &inbox_comment))
        );
        assert_eq!(relay_target_key(&jira_move), None);
        assert_eq!(relay_target_key(&other), None);
    }
}
