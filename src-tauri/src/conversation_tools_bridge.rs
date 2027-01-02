//! Conversation grants remain in native memory and provider children.
//! The renderer receives executable metadata, never host or session credentials.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::sync::{Arc, Mutex, OnceLock};
use tauri::AppHandle;
use tauri::Manager;

#[path = "assistant/assistant_background_effect.rs"]
mod assistant_background_effect;
#[path = "assistant/assistant_notification_owner.rs"]
mod assistant_notification_owner;
mod management_actions;
pub(crate) use management_actions::{always_asks_owner, MANAGEMENT_APPROVAL_ACTIONS};
mod owner_approval;
#[path = "privacy_account_capture.rs"]
mod privacy_account_capture;
#[path = "privacy_scope_capture.rs"]
pub(crate) mod privacy_scope_capture;
#[path = "assistant/room/room_inbox.rs"]
mod room_inbox;
#[path = "conversation_servers.rs"]
mod servers;
#[path = "conversation_ssh_execution.rs"]
pub(crate) mod ssh_execution;
#[path = "voice_generation_retirement.rs"]
pub(crate) mod voice_generation_retirement;
#[path = "workspace_operation_owner.rs"]
pub(crate) mod workspace_operation_owner;
#[path = "workspace_receipt_status.rs"]
mod workspace_receipt_status;

pub(crate) fn shutdown_ssh_executions() {
    ssh_execution::shutdown();
}

struct DesktopOutcome {
    value: Value,
    device: Option<crate::remote::NativeDeviceReply>,
}

impl DesktopOutcome {
    fn project<T>(
        &self,
        source: &crate::remote::NativeServiceReply,
        consume: impl FnOnce(&Value) -> Result<T, String>,
    ) -> Result<T, String> {
        match &self.device {
            Some(device) => device.project(source, |_| consume(&self.value)),
            None => source.project(|_| consume(&self.value)),
        }
    }

    fn finish_payload(
        &self,
        id: &Value,
        source: &crate::remote::NativeServiceReply,
    ) -> Result<Value, String> {
        match &self.device {
            Some(device) => device_finish_payload(id, &self.value, source, device),
            None => self.project(source, |value| Ok(json!({"id": id, "result": value}))),
        }
    }
}

/// A retired target cannot disclose its result, but its original live issuer
/// still needs the unknown outcome. Only that error crosses this fallback.
pub(crate) fn device_finish_payload(
    id: &Value,
    value: &Value,
    source: &crate::remote::NativeServiceReply,
    device: &crate::remote::NativeDeviceReply,
) -> Result<Value, String> {
    device
        .project(source, |_| Ok(json!({"id": id, "result": value})))
        .or_else(|error| source.project(|_| Ok(json!({"id": id, "error": error}))))
}

#[path = "conversation_tools_bridge/relay.rs"]
mod relay;
#[cfg(test)]
use relay::next_poll_delay;
pub(crate) use relay::{start_desktop_relay, stop_desktop_relay};

fn execute_desktop_request(
    app: &AppHandle,
    request: &Value,
    issuer: &Arc<crate::remote::NativeServiceChannel>,
    taken: &crate::remote::NativeServiceReply,
) -> Result<DesktopOutcome, String> {
    taken.check()?;
    if !issuer.is_current() || request["environmentId"].as_str() != Some(issuer.environment_id()) {
        return Err("Desktop request issuer changed or does not match this request".into());
    }
    let mut device = None;
    let value = execute_desktop_request_inner(app, request, issuer, taken, &mut device)?;
    let result = DesktopOutcome { value, device };
    result.project(taken, |_| Ok(()))?;
    if !issuer.is_current() {
        return Err("Desktop request issuer changed during execution".into());
    }
    Ok(result)
}

fn execute_desktop_request_inner(
    app: &AppHandle,
    request: &Value,
    issuer: &Arc<crate::remote::NativeServiceChannel>,
    taken: &crate::remote::NativeServiceReply,
    device: &mut Option<crate::remote::NativeDeviceReply>,
) -> Result<Value, String> {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| "Clock unavailable")?
        .as_millis() as u64;
    if request["deadline"]
        .as_u64()
        .is_none_or(|deadline| deadline <= now)
    {
        return Err("Desktop request expired".into());
    }
    let action = request["action"].as_str().ok_or("Invalid desktop action")?;
    // Assistant threads may request this exact native approval only. They are
    // never a substitute session for the other desktop/native UI routes.
    if let Some(thread) = request.get("threadId") {
        if action == "assistant.background.effect" {
            return assistant_background_effect::execute(app, request, issuer, taken);
        }
        if action == "privacy.scope.capture" {
            return privacy_scope_capture::capture(app, request, issuer, taken);
        }
        if action == "privacy.account.capture" {
            return privacy_account_capture::capture(app, request, issuer, taken);
        }
        if action == "voice.generation.retire" {
            return voice_generation_retirement::retire(app, request, issuer, taken);
        }
        if action == "voice.generation.status" {
            return voice_generation_retirement::status(app, request, issuer, taken);
        }
        if action == "voice.generation.source" {
            return voice_generation_retirement::source(app, request, issuer, taken);
        }
        if action == "inbox.room.execute" {
            return room_inbox::execute(app, request, issuer, taken);
        }
        if matches!(action, "delegation.grants" | "delegation.call") {
            return crate::remote::assistant_room_delegation::room_tool(
                app, request, issuer, taken,
            );
        }
        if matches!(
            action,
            "assistant.notification.deliver" | "assistant.notification.status"
        ) {
            return assistant_notification_owner::call(app, request, issuer, taken);
        }
        if action == "workspace.operation.status" {
            return workspace_receipt_status::status(app, request, issuer, taken);
        }
        if action == "workspace.operation.execute" {
            return workspace_operation_owner::execute(app, request, issuer, taken);
        }
        if matches!(
            action,
            "servers.ssh.execute" | "servers.ssh.status" | "servers.ssh.cancel"
        ) {
            let thread = thread
                .as_str()
                .ok_or("Assistant thread identity required")?;
            let environment = request["environmentId"]
                .as_str()
                .ok_or("Host identity required")?;
            let (window, owner) =
                crate::control::validate_assistant_source(app, thread, environment)?;
            let result = ssh_execution::call(app, request, issuer, taken)?;
            let allowed = issuer.project(
                "conversation.desktop.authorize",
                json!({"id":request["id"], "action":action}),
                |value| {
                    Ok(value.as_object().is_some_and(|v| {
                        v.len() == 1 && v.get("authorized") == Some(&Value::Bool(true))
                    }))
                },
            )?;
            if !allowed {
                return Err("Assistant Room authority revoked".into());
            }
            let (current, current_owner) =
                crate::control::validate_assistant_source(app, thread, environment)?;
            if window != current || !Arc::ptr_eq(&owner, &current_owner) {
                return Err("Assistant Room source changed".into());
            }
            return Ok(result);
        }
        if matches!(
            action,
            "servers.list" | "servers.get" | "servers.ssh.save" | "servers.ssh.remove"
        ) {
            let thread = thread
                .as_str()
                .ok_or("Assistant thread identity required")?;
            let environment = request["environmentId"]
                .as_str()
                .ok_or("Host identity required")?;
            let input = request["input"]
                .as_object()
                .ok_or("Invalid server inventory input")?;
            if (action == "servers.list"
                && (input.keys().any(|key| {
                    !["offset", "limit", "search", "kind", "favorite"].contains(&key.as_str())
                }) || input
                    .get("search")
                    .is_some_and(|v| v.as_str().is_none_or(|s| s.len() > 300))
                    || input
                        .get("kind")
                        .is_some_and(|v| !matches!(v.as_str(), Some("host" | "ssh")))
                    || input.get("favorite").is_some_and(|v| !v.is_boolean())))
                || (action == "servers.get"
                    && (input.len() != 1
                        || input
                            .get("id")
                            .and_then(Value::as_str)
                            .is_none_or(|id| id.is_empty() || id.len() > 300)))
            {
                return Err("Invalid server inventory input".into());
            }
            if action == "servers.ssh.save"
                && input.keys().any(|key| {
                    ![
                        "id",
                        "name",
                        "endpoint",
                        "importOnly",
                        "expectedInventoryRevision",
                    ]
                    .contains(&key.as_str())
                })
                || action == "servers.ssh.remove"
                    && input
                        .keys()
                        .any(|key| !["id", "expectedInventoryRevision"].contains(&key.as_str()))
            {
                return Err("Invalid reviewed server input".into());
            }
            let check = || -> Result<_, String> {
                taken.check()?;
                if !issuer.is_current()
                    || request["deadline"].as_u64().is_none_or(|deadline| {
                        deadline
                            <= std::time::SystemTime::now()
                                .duration_since(std::time::UNIX_EPOCH)
                                .map(|v| v.as_millis() as u64)
                                .unwrap_or(u64::MAX)
                    })
                {
                    return Err("Assistant Room request expired".into());
                }
                let allowed = issuer.project(
                    "conversation.desktop.authorize",
                    json!({"id":request["id"], "action":action}),
                    |value| {
                        Ok(value.as_object().is_some_and(|v| {
                            v.len() == 1 && v.get("authorized") == Some(&Value::Bool(true))
                        }))
                    },
                )?;
                if !allowed {
                    return Err("Assistant Room authority revoked".into());
                }
                crate::control::validate_assistant_source(app, thread, environment)
            };
            let (window, window_issuer) = check()?;
            let result = if matches!(action, "servers.list" | "servers.get") {
                servers::read_reviewed(app, action, &request["input"])?
            } else {
                servers::apply_reviewed(app, action, &request["input"])?
            };
            let (current, current_issuer) = check()?;
            if current != window || !Arc::ptr_eq(&current_issuer, &window_issuer) {
                return Err("Assistant Room source changed".into());
            }
            return Ok(result);
        }
        if matches!(
            action,
            "preferences.read"
                | "preferences.templateRead"
                | "preferences.patch"
                | "preferences.status"
                | "providerManagement.read"
                | "providerManagement.patch"
                | "providerManagement.status"
                | "providerManagement.quotaRefresh"
                | "organization.read"
                | "organization.register"
                | "organization.patch"
                | "organization.status"
                | "workspace.projects.select"
                | "workspace.sessions.create"
                | "workspace.sessions.open"
                | "workspace.sessions.submit"
                | "workspace.sessions.submit.status"
                | "workspace.sessions.stop"
                | "ui.tools.open"
                | "ui.tools.status"
        ) {
            return crate::control::assistant_ui_request_pinned(
                app,
                thread
                    .as_str()
                    .ok_or("Assistant thread identity required")?,
                request["environmentId"]
                    .as_str()
                    .ok_or("Host identity required")?,
                action,
                request["input"].clone(),
                request["projectId"].as_str(),
                request["targetProjectCwd"].as_str(),
                request["id"].as_str().ok_or("Request identity required")?,
                request["deadline"].as_u64().ok_or("Deadline required")?,
                issuer,
                taken,
            );
        }
        if action != "management.write.authorize" || request.get("projectId").is_some() {
            DesktopApprovalSubject::parse(request)?;
        } else if request.get("sessionId").is_some() {
            return Err("Exactly one original source is required".into());
        }
    }
    let input = &request["input"];
    if matches!(
        action,
        "workItems.read" | "mailMentions.read" | "sessionMail.search" | "sessionMail.read"
    ) {
        if request["sessionId"].as_str().is_none() || request.get("threadId").is_some() {
            return Err("Session identity required".into());
        }
        if matches!(action, "sessionMail.search" | "sessionMail.read") {
            return owner_approval::read_mail(app, request, issuer, taken, action);
        }
        return crate::control::work_items::read(app, action, input, taken);
    }
    if matches!(
        action,
        "servers.ssh.execute" | "servers.ssh.status" | "servers.ssh.cancel"
    ) {
        return ssh_execution::call(app, request, issuer, taken);
    }
    if action.starts_with("servers.") {
        return servers::call(app, action, input);
    }
    if matches!(action, "checkpoints.status" | "checkpoints.diff") {
        return Err("Checkpoints are owned by the Host".into());
    }
    if action.starts_with("ui.")
        || matches!(
            action,
            "sessions.list"
                | "sessions.read"
                | "historyImport.discover"
                | "historyImport.commit"
                | "historyImport.status"
                | "historyImport.cancel"
                | "organization.read"
                | "organization.visibleProjects"
                | "organization.register"
                | "providerManagement.read"
                | "providerManagement.patch"
                | "providerManagement.status"
                | "providerManagement.quotaRefresh"
                | "organization.patch"
                | "organization.status"
                | "preferences.read"
                | "preferences.templateRead"
                | "preferences.patch"
                | "preferences.status"
                | "ptyMobile.list"
                | "ptyMobile.create"
                | "ptyMobile.attach"
                | "ptyMobile.read"
                | "ptyMobile.write"
                | "ptyMobile.status"
                | "ptyMobile.resize"
                | "ptyMobile.detach"
                | "ptyMobile.close"
                | "ssh.workspace.catalog.read"
                | "ssh.workspace.review"
                | "ssh.workspace.approve"
                | "ssh.workspace.status"
                | "ssh.workspace.close.review"
                | "ssh.workspace.close.approve"
                | "worktrees.removal.review"
                | "worktrees.removal.approve"
                | "worktrees.removal.status"
                | "terminals.create"
                | "terminals.close"
                | "terminals.interrupt"
        )
    {
        let authority = if crate::control::desktop_effect_action(action) {
            Some(crate::control::DesktopAuthority {
                relay_id: request["id"]
                    .as_str()
                    .ok_or("Original desktop request identity required")?
                    .to_string(),
                action: action.to_string(),
                deadline: request["deadline"]
                    .as_u64()
                    .ok_or("Desktop request deadline required")?,
                issuer: issuer.clone(),
                workspace_owner: None,
                workspace_admitted: false,
            })
        } else {
            None
        };
        return crate::control::conversation_ui_request_pinned(
            app,
            request["sessionId"]
                .as_str()
                .ok_or("Session identity required")?,
            request["cwd"].as_str().ok_or("Project identity required")?,
            request["environmentId"]
                .as_str()
                .ok_or("Host identity required")?,
            action,
            input.clone(),
            authority,
            taken,
        );
    }
    if matches!(
        action,
        "desktop.act.authorize"
            | "management.write.authorize"
            | "tasks.write.authorize"
            | "inbox.write.authorize"
            | "secrets.input.authorize"
            | "mcp.call.authorize"
            | "mcp.connection.authorize"
    ) {
        return owner_approval::call(app, request, issuer, taken, now);
    }
    if action == "machines.list" {
        // This list contains saved display metadata only. Reading the store is
        // outside the projection, whose short callback admits the returned copy.
        let machines =
            crate::remote::conversation_machine_call(app, action, input, "", &request["deadline"])?;
        return taken.project(|_| Ok(machines));
    }
    if action.starts_with("devices.") {
        let owner = format!(
            "{}:{}",
            request["environmentId"]
                .as_str()
                .ok_or("Host identity required")?,
            request["sessionId"]
                .as_str()
                .ok_or("Session identity required")?
        );
        let reply = crate::remote::conversation_machine_call_pinned(
            app,
            action,
            input,
            &owner,
            &request["deadline"],
            issuer,
            taken,
        )?;
        let panel = if action == "devices.preview" {
            // UI acknowledgement is independent from the asynchronous device job.
            let panel = crate::control::conversation_ui_request_device_pinned(
                app,
                request["sessionId"]
                    .as_str()
                    .ok_or("Session identity required")?,
                request["cwd"].as_str().ok_or("Project identity required")?,
                request["environmentId"]
                    .as_str()
                    .ok_or("Host identity required")?,
                "ui.tools.open",
                json!({ "tab": "devices", "placement": "right", "machineId": input["machineId"] }),
                None,
                taken,
                &reply,
            );
            Some(match panel {
                Ok(panel) => panel,
                Err(error) => json!({ "open": false, "error": error }),
            })
        } else {
            None
        };
        let value = reply.project(taken, |value| {
            let mut value = value.clone();
            if let Some(panel) = panel {
                value["panel"] = panel;
            }
            Ok(value)
        })?;
        *device = Some(reply);
        return Ok(value);
    }
    let cwd = std::fs::canonicalize(
        request["cwd"]
            .as_str()
            .ok_or("Project directory required")?,
    )
    .map_err(|_| "Project directory unavailable")?;
    let ptys = app.state::<crate::pty::PtyHost>();
    match action {
        "terminals.list" => Ok(ptys.conversation_list(&cwd)),
        "terminals.write" => ptys.conversation_write_checked(
            app,
            &cwd,
            input["terminalId"].as_str().ok_or("Terminal ID required")?,
            input["data"].as_str().ok_or("Terminal data required")?,
        ),
        _ => Err("Unsupported desktop tool".into()),
    }
}

/// Field order is the internal relay's canonical JSON.stringify(operation) order.
/// Never hash a Value map: its serialization order need not match JavaScript.
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DesktopRefApprovalOperation {
    request_id: String,
    snapshot_id: String,
    app: String,
    window_id: String,
    #[serde(rename = "ref")]
    target_ref: String,
    action: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<String>,
    /// drag: destination ref from the same snapshot.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    to_ref: Option<String>,
    /// scroll only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    direction: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    amount: Option<u32>,
    headed: bool,
}

fn deserialize_kind<'de, D>(deserializer: D, expected: &str) -> Result<String, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = String::deserialize(deserializer)?;
    if value == expected {
        Ok(value)
    } else {
        Err(serde::de::Error::custom("unexpected desktop approval kind"))
    }
}

fn kind_launch<'de, D: serde::Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    deserialize_kind(d, "launch")
}

fn kind_clipboard<'de, D: serde::Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    deserialize_kind(d, "clipboard")
}

fn kind_app<'de, D: serde::Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    deserialize_kind(d, "app")
}

fn kind_window<'de, D: serde::Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    deserialize_kind(d, "window")
}

fn kind_pointer<'de, D: serde::Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    deserialize_kind(d, "pointer")
}

fn kind_open<'de, D: serde::Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    deserialize_kind(d, "open")
}

fn kind_files<'de, D: serde::Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    deserialize_kind(d, "files.manage")
}

fn kind_system<'de, D: serde::Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    deserialize_kind(d, "system")
}

fn kind_ocr<'de, D: serde::Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    deserialize_kind(d, "ocr")
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DesktopLaunchApprovalOperation {
    #[serde(deserialize_with = "kind_launch")]
    kind: String,
    request_id: String,
    app: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DesktopClipboardApprovalOperation {
    #[serde(deserialize_with = "kind_clipboard")]
    kind: String,
    request_id: String,
    target: String,
    action: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<String>,
    /// set-files and set-image: the files that are copied.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    paths: Option<Vec<String>>,
}

/// Remembered access to one application; the Host adds it to the owner's approved apps.
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DesktopAppApprovalOperation {
    #[serde(deserialize_with = "kind_app")]
    kind: String,
    app: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DesktopWindowApproval {
    #[serde(deserialize_with = "kind_window")]
    kind: String,
    request_id: String,
    app: String,
    window_id: String,
    action: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    position: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    monitor: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    x: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    y: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    width: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    height: Option<i32>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DesktopPointerApproval {
    #[serde(deserialize_with = "kind_pointer")]
    kind: String,
    request_id: String,
    target: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    app: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    window_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    monitor: Option<u32>,
    action: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    x: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    y: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    to_x: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    to_y: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    direction: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    amount: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    keys: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pid: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    expected_title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    write_mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    modifiers: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    hold_ms: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    button: Option<String>,
    /// drag: points passed on the way, as "x,y x,y".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    via: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DesktopFileApproval {
    #[serde(deserialize_with = "kind_files")]
    kind: String,
    request_id: String,
    action: String,
    details: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DesktopOpenApproval {
    #[serde(deserialize_with = "kind_open")]
    kind: String,
    request_id: String,
    target: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DesktopSystemApproval {
    #[serde(deserialize_with = "kind_system")]
    kind: String,
    request_id: String,
    action: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    level: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    muted: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    enabled: Option<bool>,
}

/// Reading the text of a whole monitor; `wait_ms` repeats the read until the query shows.
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DesktopOcrApproval {
    #[serde(deserialize_with = "kind_ocr")]
    kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    monitor: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    query: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    wait_ms: Option<u32>,
}

/// Untagged retains the original ref-action byte order/hash without adding a
/// discriminator. New targets have explicit kinds and no fabricated refs.
#[derive(Deserialize, Serialize)]
#[serde(untagged)]
enum DesktopApprovalOperation {
    Ref(DesktopRefApprovalOperation),
    Launch(DesktopLaunchApprovalOperation),
    Clipboard(DesktopClipboardApprovalOperation),
    App(DesktopAppApprovalOperation),
    Window(DesktopWindowApproval),
    Pointer(Box<DesktopPointerApproval>),
    Open(DesktopOpenApproval),
    Files(DesktopFileApproval),
    System(DesktopSystemApproval),
    Ocr(DesktopOcrApproval),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DesktopApprovalInput {
    operation: DesktopApprovalOperation,
    operation_hash: String,
}

struct DesktopActionApproval {
    relay_id: String,
    deadline: u64,
    operation_hash: String,
    message: String,
    confirm: &'static str,
    /// `{"presentation":"text"}` when the message is a question in plain words.
    details: Value,
}

enum DesktopApprovalSubject {
    Session(String),
    AssistantThread {
        thread_id: String,
        project_id: String,
    },
    /// A Global assistant thread: no project and no working folder.
    GlobalThread(String),
}

fn desktop_approval_field(request: &Value, key: &str, max: usize) -> Result<String, String> {
    let value = request[key]
        .as_str()
        .ok_or("Original desktop approval identity required")?;
    if value.trim().is_empty() || value.chars().count() > max || value.chars().any(char::is_control)
    {
        return Err("Invalid original desktop approval identity".into());
    }
    Ok(value.to_string())
}

impl DesktopApprovalSubject {
    fn parse(request: &Value) -> Result<Self, String> {
        if !matches!(
            request["action"].as_str(),
            Some(
                "desktop.act.authorize"
                    | "management.write.authorize"
                    | "mcp.call.authorize"
                    | "mcp.connection.authorize"
            )
        ) {
            return Err("Assistant threads may request only exact desktop approval".into());
        }
        match (request.get("sessionId"), request.get("threadId")) {
            (Some(_), None) => Ok(Self::Session(desktop_approval_field(
                request,
                "sessionId",
                200,
            )?)),
            (None, Some(_)) if request.get("projectId").is_none() => {
                if request.get("cwd").is_some() || request.get("targetProjectCwd").is_some() {
                    return Err("A global assistant thread has no project folder".into());
                }
                Ok(Self::GlobalThread(desktop_approval_field(
                    request, "threadId", 200,
                )?))
            }
            (None, Some(_)) => Ok(Self::AssistantThread {
                thread_id: desktop_approval_field(request, "threadId", 200)?,
                project_id: desktop_approval_field(request, "projectId", 200)?,
            }),
            _ => Err("Exactly one original session or assistant thread is required".into()),
        }
    }
}

fn escape_approval_direction(value: &str) -> String {
    value
        .chars()
        .map(|ch| match ch {
            // Direction controls and characters that render as nothing.
            '\u{00ad}'
            | '\u{034f}'
            | '\u{061c}'
            | '\u{115f}'
            | '\u{1160}'
            | '\u{180e}'
            | '\u{200b}'..='\u{200f}'
            | '\u{2028}'..='\u{202e}'
            | '\u{2060}'..='\u{206f}'
            | '\u{3164}'
            | '\u{feff}'
            | '\u{ffa0}'
            | '\u{fff9}'..='\u{fffb}' => format!("\\u{:04x}", ch as u32),
            '\u{e0000}'..='\u{e007f}' => format!("\\u{{{:x}}}", ch as u32),
            _ => ch.to_string(),
        })
        .collect()
}

enum ApprovalProject {
    Path(String),
    Id(String),
    ApplicationWide,
}

/// Where a management approval applies: a project folder, a Room project ID or the whole application.
fn management_approval_project(request: &Value) -> Result<ApprovalProject, String> {
    Ok(if request.get("targetProjectCwd").is_some() {
        ApprovalProject::Path(desktop_approval_field(request, "targetProjectCwd", 4096)?)
    } else if request.get("threadId").is_some() && request.get("cwd").is_none() {
        match request.get("projectId") {
            Some(_) => ApprovalProject::Id(desktop_approval_field(request, "projectId", 200)?),
            None => ApprovalProject::ApplicationWide,
        }
    } else {
        ApprovalProject::Path(desktop_approval_field(request, "cwd", 4096)?)
    })
}

/// Pretty-printed size limit of the reviewed input in the approval text.
const MANAGEMENT_REVIEW_BYTES: usize = 32000;

/// A bounded preview of `text` with its full size and digest; the operation hash binds the full text.
fn review_preview(text: &str, chars: usize) -> Value {
    let preview: String = text.chars().take(chars).collect();
    let digest = format!("{:x}", Sha256::digest(text.as_bytes()));
    let size = text.len();
    let truncated = preview.len() < size;
    json!({ "preview": preview, "truncated": truncated, "bytes": size, "sha256": digest })
}

fn review_size(value: &Value) -> usize {
    serde_json::to_string_pretty(value).map_or(usize::MAX, |text| text.len())
}

/// Every string longer than `chars` becomes a bounded preview.
fn bound_review_strings(value: &Value, chars: usize) -> Value {
    match value {
        Value::String(text) if text.chars().count() > chars => review_preview(text, chars),
        Value::Array(items) => Value::Array(
            items
                .iter()
                .map(|item| bound_review_strings(item, chars))
                .collect(),
        ),
        Value::Object(fields) => Value::Object(
            fields
                .iter()
                .map(|(key, item)| (key.clone(), bound_review_strings(item, chars)))
                .collect(),
        ),
        other => other.clone(),
    }
}

/// A stored record reduced to the fields that identify and version it, plus a digest of the whole.
fn summarize_review_record(bounded: &Value, original: &Value) -> Value {
    match (bounded, original) {
        (Value::Array(items), Value::Array(originals)) => Value::Array(
            items
                .iter()
                .zip(originals)
                .map(|(item, original)| summarize_review_record(item, original))
                .collect(),
        ),
        (Value::Object(fields), _) => {
            let mut summary = serde_json::Map::new();
            for key in ["id", "title", "name", "status", "createdAt", "updatedAt"] {
                if let Some(value) = fields.get(key) {
                    summary.insert(key.into(), value.clone());
                }
            }
            let digest = format!(
                "{:x}",
                Sha256::digest(
                    serde_json::to_string(original)
                        .unwrap_or_default()
                        .as_bytes()
                )
            );
            summary.insert("sha256".into(), json!(digest));
            Value::Object(summary)
        }
        _ => bounded.clone(),
    }
}

/// Actions whose long text is a stored record (a note body, a task, automation, crew, epic or sprint
/// definition) rather than input that is executed or sent verbatim. Only these may show the owner
/// a shortened preview of their own text; shell input, messages, commits and posts are reviewed in
/// full or refused as too large.
fn review_shortens_text(action: &str) -> bool {
    action.starts_with("notes.")
        || action.starts_with("notebook.")
        || action.starts_with("sprints.")
        || matches!(
            action,
            "tasks.create"
                | "tasks.update"
                | "automations.create"
                | "automations.update"
                | "crews.save"
                | "crews.agent.save"
                | "epics.create"
                | "epics.update"
                | "epics.replan"
                | "work.compose"
        )
}

/// The input the owner reviews: written file content becomes a bounded preview with its size and
/// digest. An input too large for the approval text shortens its long strings (only the stored
/// `current` record unless `review_shortens_text`), then reduces `current` to its identity,
/// revision and digest.
fn management_review_input(action: &str, input: &Value) -> Result<Value, String> {
    if !input.is_object() {
        return Err("Management input required".into());
    }
    let mut review_input = input.clone();
    if action == "files.write" {
        let content = review_input
            .get("content")
            .and_then(Value::as_str)
            .ok_or("File content required")?;
        review_input["content"] = review_preview(content, 8000);
    }
    for chars in [2000, 400] {
        if review_size(&review_input) <= MANAGEMENT_REVIEW_BYTES {
            break;
        }
        if review_shortens_text(action) {
            review_input = bound_review_strings(&review_input, chars);
        } else if let Some(current) = review_input
            .get("current")
            .map(|current| bound_review_strings(current, chars))
        {
            review_input["current"] = current;
        }
    }
    if review_size(&review_input) > MANAGEMENT_REVIEW_BYTES {
        if let (Some(bounded), Some(original)) = (review_input.get("current"), input.get("current"))
        {
            review_input["current"] = summarize_review_record(bounded, original);
        }
    }
    Ok(review_input)
}

/// Every string, key included, with direction controls made visible, as the text record shows them.
fn escape_approval_value(value: &Value) -> Value {
    match value {
        Value::String(text) => Value::String(escape_approval_direction(text)),
        Value::Array(items) => Value::Array(items.iter().map(escape_approval_value).collect()),
        Value::Object(fields) => Value::Object(
            fields
                .iter()
                .map(|(key, item)| (escape_approval_direction(key), escape_approval_value(item)))
                .collect(),
        ),
        other => other.clone(),
    }
}

/// Structured preview of an operation `management_approval_message` already validated; the text stays the record.
fn management_approval_details(request: &Value) -> Result<Value, String> {
    let operation = &request["input"]["operation"];
    let action = operation["action"]
        .as_str()
        .ok_or("Management action required")?;
    let project = match management_approval_project(request)? {
        ApprovalProject::Path(path) => json!({ "kind": "path", "value": path }),
        ApprovalProject::Id(id) => json!({ "kind": "id", "value": id }),
        ApprovalProject::ApplicationWide => json!({ "kind": "application" }),
    };
    let review_input = management_review_input(action, &operation["input"])?;
    validate_live_stream_approval(action, &review_input)?;
    let mut details = json!({
        "kind": "management",
        "action": action,
        "project": project,
        "input": review_input,
    });
    let notice = management_consequence(action);
    if !notice.is_empty() {
        details["notice"] = json!(notice);
    }
    Ok(escape_approval_value(&details))
}

macro_rules! chrome_access_notice {
    ($operation:literal) => {
        concat!(
            $operation,
            "\nAccess to an existing Chrome tab requires remote debugging at chrome://inspect/#remote-debugging. ",
            "A connected debugger can access signed-in pages. Allow only trusted connections and turn debugging off when finished. ",
            "Bycoda Browser works separately without this setting."
        )
    };
}

/// What an approved operation does beyond its listed input; empty when the input says it all.
fn management_consequence(action: &str) -> &'static str {
    if action == "browser.chromeRead" {
        chrome_access_notice!(
            "Share visible text and link labels from the single open Chrome tab at this origin with the agent once. The tab keeps its focus and position."
        )
    } else if action == "browser.download" {
        chrome_access_notice!(
            "Fetch one document link from the approved Chrome origin using your signed-in session and save it in the listed folder. The file is untrusted."
        )
    } else if action == "git.push" {
        "This publishes the listed local commits to the listed remote branch. It never forces, deletes or rewrites remote history; an uncertain result is never retried."
    } else if action == "git.merge" {
        "This merges the listed source branch into the current branch (fast-forward or merge commit only). A conflict aborts the merge and restores the checkout."
    } else if action == "social.send" {
        "This sends the exact reviewed draft to an external recipient. Review the account, recipient, complete message and media above. Approval applies only to this operation; a queued job is not proof of delivery."
    } else if action == "social.manage" {
        "This runs the listed Social operations as you, in order. They can let AI publish or reply without asking again, change which projects use an account, publish content, or delete data. Check every account, permission and text above."
    } else if action == "liveStream.obsStream" {
        "This starts broadcasting the active OBS scene to the destination configured in OBS. It can disclose video and audio outside bycoda."
    } else if action == "liveStream.goLive" {
        "This starts a public broadcast of the listed OBS scene to every listed Social account at once. It can disclose video and audio outside bycoda. Approval applies to this operation only."
    } else if matches!(action, "mail.send" | "mail.reply") {
        "This sends the reviewed message, with the listed recipients and attachments, from your own mail account. It cannot be recalled; an uncertain result is never retried."
    } else if action == "web.read" {
        "This opens or sends the addresses above, which neither you nor a search named. An address itself can carry private information, such as text from your mail, to that site. Approve it only if you recognize it."
    } else if action == "home.control" {
        "This changes a real device in your home. Check the device name and the effect above."
    } else if action.starts_with("terminals.") {
        "This controls a Host pipe shell. Its launch directory is not a sandbox; accepted input may continue running after Room closes. Command completion is not observed."
    } else {
        ""
    }
}

/// Broadcast approvals show only fields the dialog can render faithfully: reject any other shape.
fn validate_live_stream_approval(action: &str, review_input: &Value) -> Result<(), String> {
    if action == "liveStream.obsStream" {
        if review_input
            .as_object()
            .is_none_or(|input| input.len() != 2)
            || review_input["action"] != "start"
            || review_input.get("scene").is_none_or(|scene| {
                !scene.is_null() && scene.as_str().is_none_or(|name| name.chars().count() > 200)
            })
        {
            return Err("Invalid OBS broadcast approval".into());
        }
    } else if action == "liveStream.goLive" {
        let accounts = review_input["accounts"]
            .as_array()
            .filter(|accounts| (1..=6).contains(&accounts.len()));
        if review_input
            .as_object()
            .is_none_or(|input| input.len() != 2)
            || accounts.is_none()
        {
            return Err("Invalid Social broadcast approval".into());
        }
        desktop_approval_field(review_input, "scene", 256)?;
        for account in accounts.into_iter().flatten() {
            if account.as_object().is_none_or(|entry| entry.len() != 3)
                || !matches!(
                    account["platform"].as_str(),
                    Some("youtube" | "tiktok" | "instagram" | "facebook" | "linkedin" | "x")
                )
            {
                return Err("Invalid Social broadcast approval".into());
            }
            for field in ["accountId", "label"] {
                desktop_approval_field(account, field, 256)?;
            }
        }
    }
    Ok(())
}

fn management_approval_message(request: &Value) -> Result<(String, String), String> {
    if request.get("threadId").is_some() && request.get("projectId").is_none() {
        if request.get("sessionId").is_some() {
            return Err("Exactly one original source is required".into());
        }
        desktop_approval_field(request, "threadId", 200)?;
    } else {
        DesktopApprovalSubject::parse(request)?;
    }
    let operation = request["input"]["operation"]
        .as_object()
        .ok_or("Management operation required")?;
    if operation.len() != 3
        || !operation.contains_key("action")
        || !operation.contains_key("input")
        || !operation.contains_key("operationHash")
    {
        return Err("Invalid management approval fields".into());
    }
    let action = operation["action"]
        .as_str()
        .ok_or("Management action required")?;
    if !MANAGEMENT_APPROVAL_ACTIONS.contains(&action) {
        return Err("Unsupported management approval action".into());
    }
    let operation_hash = operation["operationHash"]
        .as_str()
        .filter(|value| value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .ok_or("Invalid management operation hash")?;
    let review_input = management_review_input(action, &operation["input"])?;
    let details =
        serde_json::to_string_pretty(&review_input).map_err(|_| "Invalid management input")?;
    if details.len() > MANAGEMENT_REVIEW_BYTES {
        return Err("Management approval is too large".into());
    }
    let cwd = match management_approval_project(request)? {
        ApprovalProject::Path(path) => {
            escape_approval_direction(&serde_json::to_string(&path).map_err(|_| "Invalid project")?)
        }
        ApprovalProject::Id(id) => escape_approval_direction(&id),
        ApprovalProject::ApplicationWide => "Application-wide".to_string(),
    };
    let environment = escape_approval_direction(
        &serde_json::to_string(&desktop_approval_field(request, "environmentId", 200)?)
            .map_err(|_| "Invalid host")?,
    );
    let details = escape_approval_direction(&details);
    validate_live_stream_approval(action, &review_input)?;
    let consequence = management_consequence(action);
    let consequence = if consequence.is_empty() {
        String::new()
    } else {
        format!("\n{consequence}")
    };
    Ok((format!("Requested operation: {action}\nProject: {cwd}\nHost: {environment}\n\n{details}\n{consequence}\nOperation hash: {operation_hash}\nApprove only this exact operation. Existing permission and revision checks still apply."), operation_hash.to_string()))
}

impl DesktopActionApproval {
    fn result(&self, approved: bool) -> Value {
        // Only the actual native dialog result is passed here. No input boolean
        // or original tool arguments can select this value.
        json!({"approved": approved, "operationHash": self.operation_hash})
    }
}

fn desktop_approval_decision(
    approval: &DesktopActionApproval,
    check: impl Fn() -> Result<(), String>,
    decide: impl FnOnce() -> Result<bool, String>,
) -> Result<Value, String> {
    check()?;
    let approved = decide()?;
    check()?;
    Ok(approval.result(approved))
}

fn desktop_action_approval(request: &Value, now: u64) -> Result<DesktopActionApproval, String> {
    if request["action"].as_str() != Some("desktop.act.authorize") {
        return Err("Invalid desktop approval action".into());
    }
    let field = |key: &str, max: usize| desktop_approval_field(request, key, max);
    let relay_id = field("id", 200)?;
    uuid::Uuid::parse_str(&relay_id).map_err(|_| "Invalid original desktop request identity")?;
    let subject = DesktopApprovalSubject::parse(request)?;
    let cwd = match subject {
        DesktopApprovalSubject::GlobalThread(_) => None,
        _ => Some(field("cwd", 4096)?),
    };
    let environment_id = field("environmentId", 200)?;
    let deadline = request["deadline"]
        .as_u64()
        .filter(|value| *value > now)
        .ok_or("Desktop approval expired; no action was authorized")?;
    if request["input"]["operation"]
        .get("text")
        .is_some_and(Value::is_null)
    {
        return Err("Desktop action text must be a string when present".into());
    }
    if request["input"]["operation"]
        .as_object()
        .is_some_and(|fields| fields.values().any(Value::is_null))
    {
        return Err("Desktop approval fields must omit absent values rather than null".into());
    }
    let input: DesktopApprovalInput = serde_json::from_value(request["input"].clone())
        .map_err(|_| "Invalid exact desktop approval input")?;
    if input.operation_hash.len() != 64
        || !input
            .operation_hash
            .bytes()
            .all(|value| value.is_ascii_hexdigit())
    {
        return Err("Invalid desktop operation hash".into());
    }
    let operation = &input.operation;
    let plain = |value: &str, max: usize| {
        !value.trim().is_empty()
            && value.chars().count() <= max
            && !value.chars().any(char::is_control)
    };
    match operation {
        DesktopApprovalOperation::App(operation) => {
            if operation.kind != "app"
                || !plain(&operation.app, 200)
                || operation.app.starts_with('-')
            {
                return Err("Invalid exact desktop application".into());
            }
        }
        DesktopApprovalOperation::Launch(operation) => {
            if operation.kind != "launch"
                || !plain(&operation.request_id, 200)
                || !plain(&operation.app, 200)
                || operation.app.starts_with('-')
            {
                return Err("Invalid exact desktop launch target".into());
            }
        }
        DesktopApprovalOperation::Clipboard(operation) => {
            if operation.kind != "clipboard"
                || operation.target != "global-clipboard"
                || !plain(&operation.request_id, 200)
                || !matches!(
                    operation.action.as_str(),
                    "get" | "set" | "clear" | "set-files" | "set-image"
                )
                || (operation.action == "set") != operation.text.is_some()
                || matches!(operation.action.as_str(), "set-files" | "set-image")
                    != operation.paths.is_some()
                || operation.paths.as_ref().is_some_and(|paths| {
                    paths.is_empty()
                        || paths.len() > 100
                        || (operation.action == "set-image" && paths.len() != 1)
                        || paths.iter().any(|path| !plain(path, 2048))
                })
                || operation
                    .text
                    .as_ref()
                    .is_some_and(|text| text.chars().count() > 10000 || text.contains('\0'))
            {
                return Err("Invalid exact global clipboard operation".into());
            }
        }
        DesktopApprovalOperation::Window(operation) => {
            if operation.kind != "window"
                || !plain(&operation.request_id, 200)
                || !plain(&operation.app, 200)
                || !plain(&operation.window_id, 200)
            {
                return Err("Invalid exact desktop window target".into());
            }
            if !matches!(
                operation.action.as_str(),
                "focus"
                    | "minimize"
                    | "maximize"
                    | "restore"
                    | "close"
                    | "move"
                    | "resize"
                    | "snap"
                    | "move-to-monitor"
            ) {
                return Err("Unsupported desktop window action approval".into());
            }
            let valid_position = |position: &str| {
                matches!(
                    position,
                    "left"
                        | "right"
                        | "top"
                        | "bottom"
                        | "top-left"
                        | "top-right"
                        | "bottom-left"
                        | "bottom-right"
                        | "center"
                )
            };
            let position_ok = match operation.action.as_str() {
                "snap" => operation.position.as_deref().is_some_and(valid_position),
                "move-to-monitor" => operation.position.as_deref().is_none_or(valid_position),
                _ => operation.position.is_none(),
            };
            let monitor_ok = if operation.action == "move-to-monitor" {
                operation.monitor.is_some_and(|monitor| monitor <= 16)
            } else {
                operation.monitor.is_none()
            };
            let move_ok = if operation.action == "move" {
                operation.x.is_some_and(|x| (-32768..=32768).contains(&x))
                    && operation.y.is_some_and(|y| (-32768..=32768).contains(&y))
            } else {
                operation.x.is_none() && operation.y.is_none()
            };
            let resize_ok = if operation.action == "resize" {
                operation
                    .width
                    .is_some_and(|width| (64..=16384).contains(&width))
                    && operation
                        .height
                        .is_some_and(|height| (64..=16384).contains(&height))
            } else {
                operation.width.is_none() && operation.height.is_none()
            };
            if !position_ok || !monitor_ok || !move_ok || !resize_ok {
                return Err("Desktop window settings do not match the reviewed action".into());
            }
        }
        DesktopApprovalOperation::Pointer(operation) => {
            if operation.kind != "pointer" || !plain(&operation.request_id, 200) {
                return Err("Invalid exact desktop pointer operation".into());
            }
            let target_ok = match operation.target.as_str() {
                "window" => {
                    operation.app.as_deref().is_some_and(|app| plain(app, 200))
                        && operation
                            .window_id
                            .as_deref()
                            .is_some_and(|window_id| plain(window_id, 200))
                        && operation.monitor.is_none()
                }
                "screen" => {
                    operation.app.is_none()
                        && operation.window_id.is_none()
                        && operation.monitor.is_none_or(|monitor| monitor <= 16)
                }
                _ => false,
            };
            if !target_ok {
                return Err("Invalid exact desktop pointer target".into());
            }
            let valid_coord = |value: &str| {
                let bytes = value.as_bytes();
                bytes.len() == 6
                    && bytes[1] == b'.'
                    && (bytes[0] == b'0' || bytes[0] == b'1')
                    && bytes[2..].iter().all(u8::is_ascii_digit)
                    && value
                        .parse::<f64>()
                        .is_ok_and(|parsed| (0.0..=1.0).contains(&parsed))
            };
            let has_xy = operation.x.as_deref().is_some_and(valid_coord)
                && operation.y.as_deref().is_some_and(valid_coord);
            let no_xy = operation.x.is_none() && operation.y.is_none();
            let has_to_xy = operation.to_x.as_deref().is_some_and(valid_coord)
                && operation.to_y.as_deref().is_some_and(valid_coord);
            let no_to_xy = operation.to_x.is_none() && operation.to_y.is_none();
            let no_scroll = operation.direction.is_none() && operation.amount.is_none();
            if operation.action != "write"
                && (operation.pid.is_some()
                    || operation.expected_title.is_some()
                    || operation.write_mode.is_some())
            {
                return Err("Desktop pointer settings do not match the reviewed action".into());
            }
            let action_ok = match operation.action.as_str() {
                "click" | "double-click" | "right-click" | "middle-click" | "move" => {
                    has_xy
                        && no_to_xy
                        && no_scroll
                        && operation.text.is_none()
                        && operation.keys.is_none()
                }
                "drag" => {
                    has_xy
                        && has_to_xy
                        && no_scroll
                        && operation.text.is_none()
                        && operation.keys.is_none()
                }
                "scroll" => {
                    (has_xy || no_xy)
                        && no_to_xy
                        && operation.direction.as_deref().is_some_and(|direction| {
                            matches!(direction, "up" | "down" | "left" | "right")
                        })
                        && operation
                            .amount
                            .is_none_or(|amount| (1..=50).contains(&amount))
                        && operation.text.is_none()
                        && operation.keys.is_none()
                }
                "type" => {
                    no_xy
                        && no_to_xy
                        && no_scroll
                        && operation.text.as_ref().is_some_and(|text| {
                            text.chars().count() <= 10000 && !text.contains('\0')
                        })
                        && operation.keys.is_none()
                }
                "paste" => {
                    (has_xy || no_xy)
                        && no_to_xy
                        && no_scroll
                        && operation.text.as_ref().is_some_and(|text| {
                            text.chars().count() <= 10000 && !text.contains('\0')
                        })
                        && operation.keys.is_none()
                }
                "press" => {
                    no_xy
                        && no_to_xy
                        && no_scroll
                        && operation.text.is_none()
                        && operation
                            .keys
                            .as_deref()
                            .is_some_and(|keys| plain(keys, 100))
                }
                "write" => {
                    operation.target == "window"
                        && no_xy
                        && no_to_xy
                        && no_scroll
                        && operation.keys.is_none()
                        && operation.pid.is_some_and(|pid| pid > 0)
                        && operation
                            .expected_title
                            .as_deref()
                            .is_some_and(|title| !title.is_empty() && title.chars().count() <= 2048)
                        && operation.write_mode.as_deref().is_some_and(|mode| {
                            matches!(mode, "insert-at-caret" | "append" | "replace-all")
                        })
                        && operation.text.as_ref().is_some_and(|text| {
                            !text.is_empty()
                                && text.chars().count() <= 10000
                                && !text.contains('\0')
                        })
                }
                _ => return Err("Unsupported desktop pointer action approval".into()),
            };
            if !action_ok {
                return Err("Desktop pointer settings do not match the reviewed action".into());
            }
            let action = operation.action.as_str();
            let click = matches!(action, "click" | "right-click" | "middle-click");
            let modifiers_ok = operation.modifiers.as_ref().is_none_or(|keys| {
                (click || matches!(action, "double-click" | "drag" | "scroll"))
                    && !keys.is_empty()
                    && keys.iter().enumerate().all(|(index, key)| {
                        matches!(key.as_str(), "ctrl" | "shift" | "alt" | "win")
                            && !keys[..index].contains(key)
                    })
            });
            let hold_ok = operation.hold_ms.is_none_or(|hold| {
                (click || matches!(action, "press" | "drag")) && (50..=8000).contains(&hold)
            });
            let button_ok = operation.button.as_deref().is_none_or(|button| {
                action == "drag" && matches!(button, "left" | "right" | "middle")
            });
            let via_ok = operation.via.as_deref().is_none_or(|via| {
                let points: Vec<_> = via.split(' ').collect();
                action == "drag"
                    && points.len() <= 200
                    && points.iter().all(|point| {
                        point
                            .split_once(',')
                            .is_some_and(|(x, y)| valid_coord(x) && valid_coord(y))
                    })
            });
            if !modifiers_ok || !hold_ok || !button_ok || !via_ok {
                return Err("Desktop pointer settings do not match the reviewed action".into());
            }
        }
        DesktopApprovalOperation::Files(operation) => {
            if !plain(&operation.request_id, 200)
                || !plain(&operation.details, 110_000)
                || !matches!(
                    operation.action.as_str(),
                    "read"
                        | "create"
                        | "mkdir"
                        | "copy"
                        | "move"
                        | "rename"
                        | "archive"
                        | "spreadsheet"
                )
            {
                return Err("Invalid desktop file operation".into());
            }
            let details = serde_json::from_str::<Value>(&operation.details)
                .map_err(|_| "Invalid desktop file details")?;
            if !details["path"]
                .as_str()
                .is_some_and(|path| plain(path, 2048))
            {
                return Err("Missing desktop file path".into());
            }
        }
        DesktopApprovalOperation::Open(operation) => {
            if operation.kind != "open"
                || !plain(&operation.request_id, 200)
                || !plain(&operation.target, 2048)
            {
                return Err("Invalid exact desktop open target".into());
            }
        }
        DesktopApprovalOperation::System(operation) => {
            if operation.kind != "system" || !plain(&operation.request_id, 200) {
                return Err("Invalid exact desktop system operation".into());
            }
            let action_ok = match operation.action.as_str() {
                "set-volume" | "set-brightness" => {
                    operation.level.is_some_and(|level| level <= 100)
                        && operation.muted.is_none()
                        && operation.enabled.is_none()
                }
                "set-mute" => {
                    operation.muted.is_some()
                        && operation.level.is_none()
                        && operation.enabled.is_none()
                }
                "set-wifi" | "set-bluetooth" => {
                    operation.enabled.is_some()
                        && operation.level.is_none()
                        && operation.muted.is_none()
                }
                "lock" | "sleep" | "sign-out" | "restart" | "shut-down" => {
                    operation.enabled.is_none()
                        && operation.level.is_none()
                        && operation.muted.is_none()
                }
                _ => return Err("Unsupported desktop system action approval".into()),
            };
            if !action_ok {
                return Err("Desktop system settings do not match the reviewed action".into());
            }
        }
        DesktopApprovalOperation::Ocr(operation) => {
            if operation.kind != "ocr"
                || operation.monitor.is_some_and(|monitor| monitor > 16)
                || operation.query.as_deref().is_some_and(|query| {
                    query.chars().count() > 200 || query.chars().any(char::is_control)
                })
                || operation
                    .wait_ms
                    .is_some_and(|wait| !(100..=15_000).contains(&wait))
            {
                return Err("Invalid exact desktop screen read".into());
            }
        }
        DesktopApprovalOperation::Ref(operation) => {
            for (value, max) in [
                (&operation.request_id, 200),
                (&operation.snapshot_id, 100),
                (&operation.app, 200),
                (&operation.window_id, 200),
                (&operation.target_ref, 200),
            ] {
                if value.trim().is_empty()
                    || value.chars().count() > max
                    || value.chars().any(char::is_control)
                {
                    return Err("Invalid exact desktop action target".into());
                }
            }
            if !operation
                .target_ref
                .starts_with(&format!("@{}:", operation.snapshot_id))
            {
                return Err("Desktop action ref does not belong to its reviewed snapshot".into());
            }
            if !matches!(
                operation.action.as_str(),
                "click"
                    | "set-value"
                    | "clear"
                    | "type"
                    | "select"
                    | "check"
                    | "uncheck"
                    | "toggle"
                    | "expand"
                    | "collapse"
                    | "scroll-to"
                    | "focus"
                    | "double-click"
                    | "right-click"
                    | "press"
                    | "scroll"
                    | "hover"
                    | "drag"
                    | "focus-window"
                    | "minimize-window"
                    | "maximize-window"
                    | "restore-window"
                    | "close-window"
            ) {
                return Err("Unsupported desktop action approval".into());
            }
            // The same agreement rules as the Host's act validation.
            let drag_target_ok = match &operation.to_ref {
                Some(to_ref) => {
                    operation.action == "drag"
                        && plain(to_ref, 200)
                        && to_ref.starts_with(&format!("@{}:", operation.snapshot_id))
                }
                None => operation.action != "drag",
            };
            let scroll_ok =
                if operation.action == "scroll" {
                    operation.direction.as_deref().is_some_and(|direction| {
                        matches!(direction, "up" | "down" | "left" | "right")
                    }) && operation
                        .amount
                        .is_none_or(|amount| (1..=50).contains(&amount))
                } else {
                    operation.direction.is_none() && operation.amount.is_none()
                };
            if !drag_target_ok || !scroll_ok {
                return Err(
                    "Desktop drag or scroll settings do not match the reviewed action".into(),
                );
            }
            let requires_text = matches!(
                operation.action.as_str(),
                "set-value" | "type" | "select" | "press"
            );
            if requires_text != operation.text.is_some()
                || operation
                    .text
                    .as_ref()
                    .is_some_and(|text| text.chars().count() > 10000)
            {
                return Err("Desktop action text does not match its reviewed operation".into());
            }
            if matches!(
                operation.action.as_str(),
                "press"
                    | "double-click"
                    | "hover"
                    | "drag"
                    | "focus-window"
                    | "minimize-window"
                    | "maximize-window"
                    | "restore-window"
                    | "close-window"
            ) && !operation.headed
            {
                return Err("This desktop action requires explicit physical input review".into());
            }
        }
    }
    let canonical =
        serde_json::to_string(operation).map_err(|_| "Desktop action cannot be reviewed")?;
    let actual_hash = format!("{:x}", Sha256::digest(canonical.as_bytes()));
    if actual_hash != input.operation_hash.to_ascii_lowercase() {
        return Err("Desktop approval hash does not match the exact operation".into());
    }
    // Display escaped literal values so newlines/quotes cannot imitate dialog
    // labels. The complete text is preserved; nothing is silently truncated.
    let literal = |value: &str| {
        // Directional formatting is legal input data, but must not visually
        // reorder the native approval labels or conceal the reviewed payload.
        escape_approval_direction(&serde_json::to_string(value).unwrap_or_default())
    };
    let subject_context = match &subject {
        DesktopApprovalSubject::Session(session_id) => {
            format!("Agent session: {}", literal(session_id))
        }
        DesktopApprovalSubject::AssistantThread {
            thread_id,
            project_id,
        } => format!(
            "Assistant thread: {}\nProject ID: {}",
            literal(thread_id),
            literal(project_id)
        ),
        DesktopApprovalSubject::GlobalThread(thread_id) => {
            format!("Global assistant thread: {}", literal(thread_id))
        }
    };
    let project = cwd
        .as_deref()
        .map_or_else(|| "(none, Global assistant)".to_string(), literal);
    let message = match operation {
      DesktopApprovalOperation::Ref(operation) => format!(
        "Review this exact desktop action. Approval applies once to this operation only.\n\nHost: {}\n{}\nProject: {}\nApplication: {}\nWindow: {}\nSnapshot: {}\nTarget ref: {}\nAction: {}{}\nInput mode: {}\nRequest: {}\nText (JSON literal): {}\n\nOperation SHA-256: {}",
        literal(&environment_id), subject_context, project, literal(&operation.app), literal(&operation.window_id), literal(&operation.snapshot_id), literal(&operation.target_ref), literal(&operation.action),
        match (&operation.to_ref, &operation.direction) {
            (Some(to_ref), _) => format!("\nDrag to ref: {}", literal(to_ref)),
            (None, Some(direction)) => format!(
                "\nScroll: {direction}, amount {}",
                operation.amount.map_or("default".to_string(), |amount| amount.to_string())
            ),
            _ => String::new(),
        },
        if operation.headed { "PHYSICAL — may move the pointer or change focus" } else { "HEADLESS — no physical input grant" },
        literal(&operation.request_id), operation.text.as_ref().map(|text| literal(text)).unwrap_or_else(|| "(none)".into()), input.operation_hash,
    ),
      DesktopApprovalOperation::App(operation) => format!(
        "Allow computer use for this application? Approval is remembered: the application joins your approved apps until you remove it in Computer use settings. Your permission mode still decides which actions ask.\n\nHost: {}\n{}\nProject: {}\nApplication: {}\nAccess: read its windows and content, launch or attach to it, and act in it\n\nOperation SHA-256: {}",
        literal(&environment_id), subject_context, project, literal(&operation.app), input.operation_hash,
      ),
      DesktopApprovalOperation::Launch(operation) => format!(
        "Review this exact application launch. Approval applies once to this operation only.\n\nHost: {}\n{}\nProject: {}\nApplication: {}\nAction: LAUNCH OR ATTACH — headless, no activation, arguments, environment or CDP access\nRequest: {}\n\nOperation SHA-256: {}",
        literal(&environment_id), subject_context, project, literal(&operation.app), literal(&operation.request_id), input.operation_hash,
      ),
      DesktopApprovalOperation::Clipboard(operation) => format!(
        "Review this exact GLOBAL clipboard operation. Approval applies once to this operation only.\n\nHost: {}\n{}\nProject: {}\nTarget: GLOBAL SYSTEM CLIPBOARD — shared by all applications\nAction: {}\nConsequence: {}\nRequest: {}\nText (JSON literal): {}\n\nOperation SHA-256: {}",
        literal(&environment_id), subject_context, project, literal(&operation.action),
        match operation.action.as_str() { "get" => "Read up to 10000 plain-text characters and disclose them to this agent conversation. The clipboard may contain sensitive information.", "set" => "Replace the global clipboard with exactly the reviewed plain text.", "set-files" => "Replace the global clipboard with the listed files and folders, ready to be pasted into any application.", "set-image" => "Replace the global clipboard with the picture in the listed file, ready to be pasted into any application.", _ => "Clear the global clipboard, removing its current contents." },
        literal(&operation.request_id),
        operation.paths.as_ref().map_or_else(
            || operation.text.as_ref().map(|text| literal(text)).unwrap_or_else(|| "(none)".into()),
            |paths| format!("(none)\nFiles: {}", paths.iter().map(|path| literal(path)).collect::<Vec<_>>().join(", ")),
        ),
        input.operation_hash,
      ),
      DesktopApprovalOperation::Window(operation) => {
        let mut details = String::new();
        if let Some(monitor) = operation.monitor {
            details.push_str(&format!("\nMonitor: {monitor}"));
        }
        if let Some(position) = &operation.position {
            details.push_str(&format!("\nSnap position: {}", literal(position)));
        }
        if let (Some(x), Some(y)) = (operation.x, operation.y) {
            details.push_str(&format!("\nMove to: ({x}, {y})"));
        }
        if let (Some(width), Some(height)) = (operation.width, operation.height) {
            details.push_str(&format!("\nResize to: {width}x{height}"));
        }
        format!(
            "Review this exact desktop window action. Approval applies once to this operation only.\n\nHost: {}\n{}\nProject: {}\nApplication: {}\nWindow: {}\nAction: {}{}\nInput mode: PHYSICAL — may move, resize, focus or close the window\nRequest: {}\n\nOperation SHA-256: {}",
            literal(&environment_id), subject_context, project, literal(&operation.app), literal(&operation.window_id), literal(&operation.action), details, literal(&operation.request_id), input.operation_hash,
        )
      }
      DesktopApprovalOperation::Pointer(operation) => {
        let target_details = if operation.target == "window" {
            format!(
                "Target: {}\nApplication: {}\nWindow: {}{}",
                literal(&operation.target),
                literal(operation.app.as_deref().unwrap_or("")),
                literal(operation.window_id.as_deref().unwrap_or("")),
                operation
                    .pid
                    .map_or(String::new(), |pid| format!("\nProcess: {pid}")),
            )
        } else {
            format!(
                "Target: {} (monitor {})",
                literal(&operation.target),
                operation
                    .monitor
                    .map_or("primary".to_string(), |monitor| monitor.to_string()),
            )
        };
        let mut details = String::new();
        if let (Some(x), Some(y), Some(to_x), Some(to_y)) = (
            operation.x.as_deref(),
            operation.y.as_deref(),
            operation.to_x.as_deref(),
            operation.to_y.as_deref(),
        ) {
            details.push_str(&format!(
                "\nDrag: ({}, {}) -> ({}, {})",
                literal(x),
                literal(y),
                literal(to_x),
                literal(to_y),
            ));
        } else if let (Some(x), Some(y)) = (operation.x.as_deref(), operation.y.as_deref()) {
            details.push_str(&format!("\nCoordinates: ({}, {})", literal(x), literal(y)));
        }
        if let Some(direction) = operation.direction.as_deref() {
            details.push_str(&format!(
                "\nScroll: {}, amount {}",
                literal(direction),
                operation
                    .amount
                    .map_or("default".to_string(), |amount| amount.to_string()),
            ));
        }
        if let Some(keys) = operation.keys.as_deref() {
            details.push_str(&format!("\nKeys (JSON literal): {}", literal(keys)));
        }
        if let Some(title) = operation.expected_title.as_deref() {
            details.push_str(&format!("\nDocument window: {}", literal(title)));
        }
        if let Some(keys) = &operation.modifiers {
            details.push_str(&format!("\nHeld keys: {}", literal(&keys.join("+"))));
        }
        if let Some(button) = operation.button.as_deref() {
            details.push_str(&format!("\nMouse button: {}", literal(button)));
        }
        if let Some(hold) = operation.hold_ms {
            details.push_str(&format!("\nHeld for: {hold} ms"));
        }
        if let Some(via) = operation.via.as_deref() {
            details.push_str(&format!("\nThrough points: {}", literal(via)));
        }
        if let Some(mode) = operation.write_mode.as_deref() {
            details.push_str(match mode {
                "replace-all" => {
                    "\nWrite: REPLACE ALL. Everything now in the document is deleted first."
                }
                "append" => "\nWrite: Add at the end of the document.",
                _ => "\nWrite: Insert at the cursor.",
            });
        }
        if let Some(text) = operation.text.as_deref() {
            details.push_str(&format!("\nText (JSON literal): {}", literal(text)));
        }
        format!(
            "Review this exact desktop pointer action. Approval applies once to this operation only.\n\nHost: {}\n{}\nProject: {}\n{}\nAction: {}{}\nInput mode: PHYSICAL — sends direct mouse or keyboard input\nRequest: {}\n\nOperation SHA-256: {}",
            literal(&environment_id), subject_context, project, target_details, literal(&operation.action), details, literal(&operation.request_id), input.operation_hash,
        )
      }
      DesktopApprovalOperation::Files(operation) => format!(
        "Review this exact ByPilot file operation. Approval applies once.\n\nHost: {}\n{}\nProject: {}\nAction: {}\nFile details (JSON): {}\nRequest: {}\n\nOperation SHA-256: {}",
        literal(&environment_id), subject_context, project, literal(&operation.action), operation.details, literal(&operation.request_id), input.operation_hash,
      ),
      DesktopApprovalOperation::Open(operation) => format!(
        "Review this exact desktop open request. Approval applies once to this operation only.\n\nHost: {}\n{}\nProject: {}\nAction: OPEN — opens the reviewed file, folder or URL with the system default handler\nTarget (JSON literal): {}\nRequest: {}\n\nOperation SHA-256: {}",
        literal(&environment_id), subject_context, project, literal(&operation.target), literal(&operation.request_id), input.operation_hash,
      ),
      DesktopApprovalOperation::System(operation) => {
        let details = match operation.action.as_str() {
            "set-volume" => format!(
                "\nLevel: {}%\nConsequence: Change the system audio volume to the reviewed percentage.",
                operation.level.unwrap_or_default(),
            ),
            "set-brightness" => format!(
                "\nLevel: {}%\nConsequence: Change the display brightness to the reviewed percentage.",
                operation.level.unwrap_or_default(),
            ),
            "set-mute" => {
                let muted = operation.muted.unwrap_or(false);
                format!(
                    "\nMuted: {}\nConsequence: {} system audio.",
                    muted,
                    if muted { "Mute" } else { "Unmute" },
                )
            }
            "set-wifi" if operation.enabled == Some(true) => {
                "\nWi-Fi: On\nConsequence: Turn Wi-Fi on.".to_string()
            }
            "set-wifi" => "\nWi-Fi: Off\nConsequence: Turn Wi-Fi off. This can cut the assistant's own connection and remote access.".to_string(),
            "set-bluetooth" if operation.enabled == Some(true) => {
                "\nBluetooth: On\nConsequence: Turn Bluetooth on.".to_string()
            }
            "set-bluetooth" => "\nBluetooth: Off\nConsequence: Turn Bluetooth off. Wireless keyboards, mice and headsets will disconnect.".to_string(),
            "lock" => "\nConsequence: Lock the screen.".to_string(),
            "sleep" => "\nConsequence: Put the computer to sleep. Running work and remote access pause.".to_string(),
            "sign-out" => "\nConsequence: Sign out. Apps are asked to close and are not forced; unsaved work may be lost.".to_string(),
            "restart" => "\nConsequence: Restart the computer. Apps are asked to close and are not forced; unsaved work may be lost.".to_string(),
            "shut-down" => "\nConsequence: Shut down the computer. Apps are asked to close and are not forced; unsaved work may be lost.".to_string(),
            _ => String::new(),
        };
        format!(
            "Review this exact desktop system setting change. Approval applies once to this operation only.\n\nHost: {}\n{}\nProject: {}\nAction: {}{}\nRequest: {}\n\nOperation SHA-256: {}",
            literal(&environment_id), subject_context, project, literal(&operation.action), details, literal(&operation.request_id), input.operation_hash,
        )
      }
      // The window translates the first two paragraphs (`ownerApprovalNotice`).
      DesktopApprovalOperation::Ocr(operation) => format!(
        "Read the text of everything visible on the monitor?\n\nText from every app, notification and private detail visible there will be read and passed to the agent. Approval applies to this request only.\n\nHost: {}\n{}\nProject: {}\nMonitor: {}\nSearch (JSON literal): {}\nWait: {}\n\nOperation SHA-256: {}",
        literal(&environment_id), subject_context, project,
        operation.monitor.map_or("the one with the window in front".to_string(), |monitor| monitor.to_string()),
        operation.query.as_ref().map(|query| literal(query)).unwrap_or_else(|| "(none)".into()),
        operation.wait_ms.map_or("one read".to_string(), |wait| format!("read repeatedly for up to {wait} ms")),
        input.operation_hash,
      ),
    };
    let confirm = match operation {
        DesktopApprovalOperation::App(_) => "Allow this application",
        DesktopApprovalOperation::Ocr(_) => "Allow this read",
        _ => "Approve this exact action",
    };
    let details = match operation {
        DesktopApprovalOperation::Ocr(_) => json!({ "presentation": "text" }),
        _ => Value::Null,
    };
    Ok(DesktopActionApproval {
        relay_id,
        deadline,
        operation_hash: input.operation_hash,
        message,
        confirm,
        details,
    })
}

fn approval_line(value: &str, err: &'static str) -> Result<String, String> {
    if value.chars().any(char::is_control) {
        return Err(err.into());
    }
    Ok(escape_approval_direction(value))
}

fn approval_multiline(value: &str, err: &'static str) -> Result<String, String> {
    if value
        .chars()
        .any(|ch| ch.is_control() && !matches!(ch, '\n' | '\r' | '\t'))
    {
        return Err(err.into());
    }
    Ok(escape_approval_direction(value))
}

fn task_approval_message(operation: &Value) -> Result<String, String> {
    let id = approval_line(
        operation["taskId"]
            .as_str()
            .ok_or("Task identity required")?,
        "Invalid task identity",
    )?;
    let title = approval_line(
        operation["title"].as_str().ok_or("Task title required")?,
        "Invalid task title",
    )?;
    let revision = operation["expectedUpdatedAt"]
        .as_u64()
        .ok_or("Task revision required")?;
    let detail = match operation["action"].as_str() {
        Some("tasks.delete") => {
            "Delete this task entry. Unmerged branch work will not be discarded.".to_string()
        }
        Some("tasks.transfer") => format!(
            "Move this unstarted task to project: {} ({})",
            approval_line(
                operation["targetProjectName"]
                    .as_str()
                    .ok_or("Target project name required")?,
                "Invalid target project name",
            )?,
            approval_line(
                operation["targetProjectId"]
                    .as_str()
                    .ok_or("Target project required")?,
                "Invalid target project",
            )?,
        ),
        Some("tasks.notes.resolve") => format!(
            "Mark note {} as {}.\n\n{}",
            approval_line(
                operation["noteId"]
                    .as_str()
                    .ok_or("Note identity required")?,
                "Invalid note identity",
            )?,
            if operation["resolved"]
                .as_bool()
                .ok_or("Note status required")?
            {
                "resolved"
            } else {
                "unresolved"
            },
            approval_multiline(
                operation["note"].as_str().ok_or("Note preview required")?,
                "Invalid note preview",
            )?,
        ),
        _ => return Err("Unsupported task approval".into()),
    };
    Ok(format!("{detail}\n\nTask: {title}\nID: {id}\nRevision: {revision}\n\nApprove only this exact operation."))
}

fn inbox_reply_approval_context(operation: &Value) -> Result<String, String> {
    if operation["action"] != "comment" || operation["item"]["provider"] != "github" {
        return Ok(String::new());
    }
    let Some(thread) = operation["inReplyTo"]
        .as_str()
        .filter(|thread| !thread.is_empty())
    else {
        return Ok(String::new());
    };
    if operation["item"]["kind"] != "pr" {
        return Err("Review replies require a pull request".into());
    }
    let cwd = operation["cwd"].as_str().ok_or("Project required")?;
    let context = crate::fs::github_review_reply_context(
        std::path::Path::new(cwd),
        operation["item"]["repo"]
            .as_str()
            .ok_or("Repository required")?,
        operation["item"]["number"]
            .as_i64()
            .ok_or("PR number required")?,
        thread,
    )?;
    Ok(format!(
        "\n\nVerified review thread:\n{}",
        escape_approval_direction(&context)
    ))
}

pub(crate) fn inbox_approval_message(operation: &Value, cwd: &str) -> Result<String, String> {
    let action = operation["action"]
        .as_str()
        .ok_or("Invalid inbox approval")?;
    if !matches!(
        action,
        "comment" | "jira-comment-images" | "pr-action" | "review"
    ) || operation["cwd"].as_str() != Some(cwd)
    {
        return Err("Invalid inbox approval scope".into());
    }
    let safe_cwd = approval_line(cwd, "Invalid project directory")?;
    let item = &operation["item"];
    let provider = item["provider"].as_str().ok_or("Inbox provider required")?;
    let safe_provider = approval_line(provider, "Invalid inbox provider")?;
    let repo = approval_line(
        item["repo"].as_str().unwrap_or(""),
        "Invalid inbox repository",
    )?;
    let number = item["number"]
        .as_u64()
        .ok_or("Inbox item number required")?;
    let key = approval_line(
        item["identifier"]
            .as_str()
            .or_else(|| item["id"].as_str())
            .unwrap_or(""),
        "Invalid inbox item identifier",
    )?;
    let reply_to = match operation["inReplyTo"].as_str() {
        Some(value) => approval_line(value, "Invalid reply target")?,
        None => "(new comment)".to_string(),
    };
    let content = if matches!(action, "comment" | "jira-comment-images") {
        let body = operation["body"]
            .as_str()
            .filter(|body| !body.is_empty() && body.len() <= 120000)
            .ok_or("Invalid inbox comment")?;
        let raw = if action == "jira-comment-images" {
            if provider != "jira" || item["kind"] != "jira" || !operation["inReplyTo"].is_null() {
                return Err("Invalid Jira image comment approval".into());
            }
            crate::jira::agent_comment::approval_content(operation, body)?
        } else {
            body.to_owned()
        };
        approval_multiline(&raw, "Invalid inbox comment")?
    } else if action == "review" {
        if provider != "github" || item["kind"] != "pr" {
            return Err("Invalid PR review approval".into());
        }
        escape_approval_direction(&crate::github_review::ReviewInput::approval_content(
            operation,
        )?)
    } else {
        let change = operation["prAction"].as_str().ok_or("PR action required")?;
        if provider != "github"
            || item["kind"] != "pr"
            || !matches!(
                change,
                "merge" | "squash" | "rebase" | "draft" | "ready" | "close" | "reopen"
            )
        {
            return Err("Invalid PR approval".into());
        }
        if matches!(change, "merge" | "squash" | "rebase") {
            let head = operation["expectedHeadOid"]
                .as_str()
                .ok_or("Reviewed PR head required")?;
            crate::fs::validate_reviewed_head(head)?;
            format!("Change pull request state: {change}\nReviewed head SHA: {head}\nIf the head changes, refresh and review again.")
        } else {
            format!("Change pull request state: {change}")
        }
    };
    Ok(format!("An agent requests this external Inbox operation. Approve only if the exact target and content match your request.\n\nProject: {safe_cwd}\nProvider: {safe_provider}\nTarget: {repo} #{number} {key}\nReply to: {reply_to}\n\n{content}"))
}

#[tauri::command]
pub async fn harness_conversation_tools_bridge(
    app: AppHandle,
    session_id: String,
    check_ready: Option<bool>,
    prepare_spawn: Option<bool>,
    check_respawn: Option<bool>,
) -> Result<Option<Value>, String> {
    crate::harness::run_blocking("harness_conversation_tools_bridge", move || {
        // The Host owns provider processes and their tool grants: a desktop respawn
        // never restores tools, a spawn needs no desktop-side preparation, and the
        // desktop has no provider route to probe (`prepare_spawn` is ignored).
        if check_respawn == Some(true) {
            return Ok(Some(json!({ "respawn": false })));
        }
        let _ = prepare_spawn;
        if check_ready == Some(true) {
            return Ok(Some(json!({ "ready": false })));
        }
        if session_id.is_empty() {
            return Ok(None);
        }
        // Optional metadata: a slow Host must not hold the send for 30 s.
        let Some(deadline) = crate::session_tools_bridge::optional_host_deadline() else {
            return Ok(None);
        };
        let value = crate::remote::NativeServiceChannel::connect_until(&app, Some(deadline))
            .and_then(|service| {
                service.project_until(
                    "conversation.bridge.describe",
                    json!({}),
                    deadline,
                    |value| Ok(value.clone()),
                )
            });
        crate::session_tools_bridge::note_optional_host_outcome(deadline, value.is_ok());
        Ok(value.ok())
    })
    .await
}
#[cfg(test)]
mod tests {
    use super::*;
    fn desktop_approval_fixture() -> Value {
        json!({"id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","action":"desktop.act.authorize","sessionId":"session-one","cwd":"C:\\project","environmentId":"host-one","deadline":1000,
          "input":{"operation":{"requestId":"operation-one","snapshotId":"snapshot-one","app":"Editor","windowId":"window-one","ref":"@snapshot-one:field","action":"set-value","text":"Ayşe: \"tam metin\"\nikinci satır","headed":false},
            "operationHash":"cda2228a143366523aa9ee7b26f5c6fc160dea48fb37689770ae5f6f7efd0682"}})
    }
    fn desktop_thread_approval_fixture() -> Value {
        let mut request = desktop_approval_fixture();
        request.as_object_mut().unwrap().remove("sessionId");
        request["threadId"] = json!("thread-one");
        request["projectId"] = json!("project-one");
        request
    }
    #[test]
    fn desktop_approval_global_thread_names_no_project_and_rejects_a_folder() {
        let mut request = desktop_thread_approval_fixture();
        let object = request.as_object_mut().unwrap();
        object.remove("projectId");
        object.remove("cwd");
        let approval = desktop_action_approval(&request, 10).unwrap();
        assert!(approval
            .message
            .contains("Global assistant thread: \"thread-one\""));
        assert!(approval.message.contains("(none, Global assistant)"));
        assert!(!approval.message.contains("Project ID:"));
        for (field, value) in [
            ("cwd", json!("C:\\project")),
            ("targetProjectCwd", json!("C:\\project")),
        ] {
            let mut invalid = request.clone();
            invalid[field] = value;
            assert!(desktop_action_approval(&invalid, 10).is_err());
        }
    }
    #[test]
    fn desktop_approval_thread_subject_preserves_all_exact_operation_hashes() {
        let request = desktop_thread_approval_fixture();
        let mut inputs = vec![request["input"].clone()];
        inputs.push(
            json!({"operation":{"kind":"launch","requestId":"launch-one","app":"Notepad"},
            "operationHash":"f13425b74660e9303b9f74aa4957d4fdf0d73d52d781814f7994ad9f108259d4"}),
        );
        inputs.push(json!({"operation":{"kind":"clipboard","requestId":"clipboard-read","target":"global-clipboard","action":"get"},
            "operationHash":"832e8caa64b06b39daf6b52d33a41d724604355672aed7828aa0279098792e41"}));
        for input in inputs {
            let mut request = request.clone();
            request["input"] = input;
            let approval = desktop_action_approval(&request, 10).unwrap();
            assert!(approval
                .message
                .contains("Assistant thread: \"thread-one\""));
            assert!(approval.message.contains("Project ID: \"project-one\""));
            assert!(approval.message.contains("C:\\\\project"));
            assert!(approval.message.contains("Host: \"host-one\""));
            assert!(!approval.message.contains("Agent session:"));
            assert_eq!(
                approval.result(false),
                json!({"approved":false,"operationHash":request["input"]["operationHash"]})
            );
            request["input"]["operation"]["requestId"] = json!("changed");
            assert!(desktop_action_approval(&request, 10).is_err());
        }
    }
    #[test]
    fn desktop_approval_thread_subject_rejects_ambiguous_missing_and_nonapproval_routes() {
        let request = desktop_thread_approval_fixture();
        for (field, value) in [
            ("sessionId", json!("session-one")),
            ("sessionId", Value::Null),
            ("threadId", Value::Null),
            ("threadId", json!("")),
            ("threadId", json!("t".repeat(201))),
            ("projectId", Value::Null),
            ("projectId", json!(" ")),
            ("projectId", json!("project\ninjected")),
            ("projectId", json!("p".repeat(201))),
            ("cwd", json!("")),
            ("environmentId", json!("")),
        ] {
            let mut invalid = request.clone();
            invalid[field] = value;
            assert!(
                desktop_action_approval(&invalid, 10).is_err(),
                "Accepted invalid {field}"
            );
        }
        for field in ["threadId", "projectId"] {
            let mut invalid = request.clone();
            invalid.as_object_mut().unwrap().remove(field);
            assert!(desktop_action_approval(&invalid, 10).is_err());
        }
        for action in [
            "servers.list",
            "ui.open",
            "sessions.read",
            "desktop.act",
            "desktop.launch",
            "desktop.clipboard",
            "tasks.write.authorize",
        ] {
            let mut invalid = request.clone();
            invalid["action"] = json!(action);
            // The same parser is called before routing any thread-bearing request.
            assert!(DesktopApprovalSubject::parse(&invalid).is_err());
            assert!(desktop_action_approval(&invalid, 10).is_err());
        }
        assert!(desktop_action_approval(&request, 1000).is_err());
    }
    #[test]
    fn desktop_approval_thread_keeps_native_decision_and_pre_post_revocation_fences() {
        use std::cell::Cell;
        let mut request = desktop_thread_approval_fixture();
        request["threadId"] = json!("thread\u{202e}one");
        let approval = desktop_action_approval(&request, 10).unwrap();
        assert!(approval.message.contains("thread\\u202eone"));
        assert!(!approval.message.contains('\u{202e}'));
        let shown = Cell::new(false);
        let denied = desktop_approval_decision(
            &approval,
            || Err("original thread revoked".into()),
            || {
                shown.set(true);
                Ok(true)
            },
        );
        assert!(denied.is_err());
        assert!(!shown.get());
        let checks = Cell::new(0);
        let denied = desktop_approval_decision(
            &approval,
            || {
                checks.set(checks.get() + 1);
                if checks.get() == 2 {
                    Err("original thread changed while dialog open".into())
                } else {
                    Ok(())
                }
            },
            || Ok(true),
        );
        assert!(denied.is_err());
        assert_eq!(checks.get(), 2);
        let prompt_error = desktop_approval_decision(
            &approval,
            || Ok(()),
            || Err("Approval window unavailable".into()),
        );
        assert_eq!(prompt_error.unwrap_err(), "Approval window unavailable");
        assert_eq!(
            desktop_approval_decision(&approval, || Ok(()), || Ok(false)).unwrap()["approved"],
            false
        );
        assert_eq!(
            desktop_approval_decision(&approval, || Ok(()), || Ok(true)).unwrap()["approved"],
            true
        );
    }
    #[test]
    fn desktop_approval_shows_exact_context_and_matches_javascript_hash() {
        // Fixed SHA-256 from Node JSON.stringify, not this Rust serializer.
        let request = desktop_approval_fixture();
        let approval = desktop_action_approval(&request, 10).unwrap();
        for text in [
            "session-one",
            "C:\\\\project",
            "host-one",
            "Editor",
            "window-one",
            "snapshot-one",
            "@snapshot-one:field",
            "set-value",
            "Ayşe: \\\"tam metin\\\"\\nikinci satır",
            "operation-one",
            "HEADLESS",
        ] {
            assert!(
                approval.message.contains(text),
                "Missing displayed field: {text}"
            );
        }
        assert_eq!(
            approval.result(false),
            json!({"approved":false,"operationHash":request["input"]["operationHash"]})
        );
        assert!(!approval
            .message
            .contains("Ayşe: \"tam metin\"\nikinci satır"));
    }
    #[test]
    fn desktop_launch_and_clipboard_approval_match_javascript_hash_without_fabricated_refs() {
        for (operation, hash, required) in [
            (
                json!({"kind":"launch","requestId":"launch-one","app":"Notepad"}),
                "f13425b74660e9303b9f74aa4957d4fdf0d73d52d781814f7994ad9f108259d4",
                vec!["Notepad", "LAUNCH OR ATTACH", "headless"],
            ),
            (
                json!({"kind":"app","app":"Chrome"}),
                "8f81a60c784c9df5cffff8f4a63f5cb216ad79c2065cfcfe383b3fc95d9d1655",
                vec!["Chrome", "Approval is remembered", "approved apps"],
            ),
            (
                json!({"kind":"clipboard","requestId":"clipboard-one","target":"global-clipboard","action":"set","text":"Ayşe: \"tam metin\"\nikinci satır"}),
                "606539e22b382156f830663a0aedd7b3e08d7c078a6f472f392dbab940c7b423",
                vec![
                    "GLOBAL SYSTEM CLIPBOARD",
                    "Replace the global clipboard",
                    "Ayşe: \\\"tam metin\\\"\\nikinci satır",
                ],
            ),
            (
                json!({"kind":"clipboard","requestId":"clipboard-read","target":"global-clipboard","action":"get"}),
                "832e8caa64b06b39daf6b52d33a41d724604355672aed7828aa0279098792e41",
                vec![
                    "GLOBAL SYSTEM CLIPBOARD",
                    "disclose them to this agent conversation",
                    "sensitive information",
                ],
            ),
        ] {
            let mut request = desktop_approval_fixture();
            request["input"] = json!({"operation":operation,"operationHash":hash});
            let approval = desktop_action_approval(&request, 10).unwrap();
            for value in required {
                assert!(
                    approval.message.contains(value),
                    "Missing displayed consequence: {value}"
                );
            }
            for fake in ["Snapshot:", "Target ref:", "Window:"] {
                assert!(!approval.message.contains(fake));
            }
            assert_eq!(approval.result(false)["approved"], false);
            let mut changed = request.clone();
            changed["input"]["operation"]["requestId"] = json!("changed");
            assert!(desktop_action_approval(&changed, 10).is_err());
        }
    }
    #[test]
    fn desktop_human_input_approval_matches_javascript_hash_and_shows_its_parameters() {
        // Fixed SHA-256 from Node JSON.stringify of the Host's canonical operation.
        let base = |extra: Value| {
            let mut operation = json!({"requestId":"operation-one","snapshotId":"snapshot-one","app":"Editor","windowId":"window-one","ref":"@snapshot-one:field"});
            for (key, value) in extra.as_object().unwrap() {
                operation[key] = value.clone();
            }
            operation
        };
        for (operation, hash, required) in [
            (
                base(json!({"action":"drag","toRef":"@snapshot-one:target","headed":true})),
                "049e492f3d0f3909285c4426e91d15351123959a728608a4e5e1eda30bb853c7",
                vec!["drag", "Drag to ref: \"@snapshot-one:target\"", "PHYSICAL"],
            ),
            (
                base(json!({"action":"scroll","direction":"down","amount":4,"headed":false})),
                "52b9965becc79f7e65d9dc76fc11decc7e7fe5426c195b1e99c9c1f0e1ab0d81",
                vec!["scroll", "Scroll: down, amount 4", "HEADLESS"],
            ),
            (
                base(json!({"action":"scroll","direction":"up","headed":false})),
                "305de0d05a1be66cc21c81583e5c0f1a2239cdff8c734f7806cad20f5489d4dd",
                vec!["Scroll: up, amount default"],
            ),
            (
                base(json!({"action":"hover","headed":true})),
                "1b9c65501f772a8ea30dbf18314d54f433808e3896bd17df6e36ec0e9a4e3e8e",
                vec!["hover", "PHYSICAL"],
            ),
            (
                base(json!({"action":"focus-window","headed":true})),
                "adc06b80ce26da4583881bcc430e3ab59b95c320384f578362b7c5ecd3a9f67c",
                vec!["focus-window", "PHYSICAL"],
            ),
        ] {
            let mut request = desktop_approval_fixture();
            request["input"] = json!({"operation":operation,"operationHash":hash});
            let approval = desktop_action_approval(&request, 10).unwrap();
            for value in required {
                assert!(
                    approval.message.contains(value),
                    "Missing displayed field: {value}"
                );
            }
        }
        // Parameters must agree with the action, as on the Host.
        for extra in [
            json!({"action":"drag","headed":true}),
            json!({"action":"drag","toRef":"@other:target","headed":true}),
            json!({"action":"drag","toRef":"@snapshot-one:target","headed":false}),
            json!({"action":"click","toRef":"@snapshot-one:target","headed":false}),
            json!({"action":"scroll","headed":false}),
            json!({"action":"scroll","direction":"sideways","headed":false}),
            json!({"action":"scroll","direction":"down","amount":0,"headed":false}),
            json!({"action":"scroll","direction":"down","amount":51,"headed":false}),
            json!({"action":"click","direction":"down","headed":false}),
            json!({"action":"click","amount":2,"headed":false}),
            json!({"action":"hover","headed":false}),
            json!({"action":"focus-window","headed":false}),
        ] {
            let operation = base(extra);
            let canonical: DesktopApprovalOperation =
                serde_json::from_value(operation.clone()).unwrap();
            let hash = format!(
                "{:x}",
                Sha256::digest(serde_json::to_string(&canonical).unwrap().as_bytes())
            );
            let mut request = desktop_approval_fixture();
            request["input"] = json!({"operation":operation,"operationHash":hash});
            assert!(
                desktop_action_approval(&request, 10).is_err(),
                "Accepted {operation}"
            );
        }
    }
    #[test]
    fn desktop_global_approval_rejects_self_grants_alternate_channels_and_invalid_union_shapes() {
        let mut request = desktop_approval_fixture();
        request["input"]["operation"] = json!({"kind":"clipboard","requestId":"clear","target":"global-clipboard","action":"clear"});
        let canonical: DesktopApprovalOperation =
            serde_json::from_value(request["input"]["operation"].clone()).unwrap();
        request["input"]["operationHash"] = json!(format!(
            "{:x}",
            Sha256::digest(serde_json::to_string(&canonical).unwrap().as_bytes())
        ));
        assert!(desktop_action_approval(&request, 10)
            .unwrap()
            .message
            .contains("removing its current contents"));
        for (key, value) in [
            ("approved", json!(true)),
            ("app", json!("Editor")),
            ("snapshotId", json!("fake")),
            ("format", json!("image")),
            ("out", json!("private.png")),
            ("text", json!("unexpected")),
            ("target", json!("per-app")),
            ("kind", json!("act")),
            ("action", json!("read-all")),
        ] {
            let mut invalid = request.clone();
            invalid["input"]["operation"][key] = value;
            assert!(
                desktop_action_approval(&invalid, 10).is_err(),
                "Accepted {key}"
            );
        }
        for operation in [
            json!({"kind":"launch","requestId":"l","app":"-option"}),
            json!({"kind":"app","app":"-option"}),
            json!({"kind":"app","app":"Editor","remember":false}),
            json!({"kind":"launch","app":"Editor"}),
            json!({"kind":"launch","requestId":"l","app":"Editor","args":["--cdp"]}),
            json!({"kind":"launch","requestId":"l","app":"Editor","activate":true}),
            json!({"kind":"clipboard","requestId":"s","target":"global-clipboard","action":"set"}),
            json!({"kind":"clipboard","requestId":"s","target":"global-clipboard","action":"set","text":"NUL\0value"}),
            json!({"kind":"clipboard","requestId":"s","target":"global-clipboard","action":"set-files"}),
            json!({"kind":"clipboard","requestId":"s","target":"global-clipboard","action":"get","paths":["/Users/a/b.pdf"]}),
            json!({"kind":"clipboard","requestId":"s","target":"global-clipboard","action":"set-image","paths":["/a.png","/b.png"]}),
        ] {
            let mut invalid = request.clone();
            invalid["input"]["operation"] = operation;
            assert!(desktop_action_approval(&invalid, 10).is_err());
        }
    }
    #[test]
    fn desktop_approval_rejects_forged_booleans_changed_targets_and_expiry() {
        let request = desktop_approval_fixture();
        for field in [
            "app",
            "windowId",
            "snapshotId",
            "ref",
            "action",
            "text",
            "requestId",
        ] {
            let mut changed = request.clone();
            changed["input"]["operation"][field] = json!("changed");
            assert!(
                desktop_action_approval(&changed, 10).is_err(),
                "Accepted changed {field}"
            );
        }
        for field in ["approved", "cwd", "principal", "sessionId"] {
            let mut changed = request.clone();
            changed["input"][field] = json!(true);
            assert!(desktop_action_approval(&changed, 10).is_err());
            let mut changed = request.clone();
            changed["input"]["operation"][field] = json!(true);
            assert!(desktop_action_approval(&changed, 10).is_err());
        }
        let mut invalid = request.clone();
        invalid["input"]["operationHash"] = json!("x".repeat(64));
        assert!(desktop_action_approval(&invalid, 10).is_err());
        assert!(desktop_action_approval(&request, 1000).is_err());
        let mut invalid = request.clone();
        invalid["sessionId"] = json!("");
        assert!(desktop_action_approval(&invalid, 10).is_err());
        let mut invalid = request.clone();
        invalid["input"]["operation"]["text"] = Value::Null;
        assert!(desktop_action_approval(&invalid, 10).is_err());
        let mut invalid = request.clone();
        invalid["input"]["operation"]["action"] = json!("press");
        assert!(desktop_action_approval(&invalid, 10)
            .err()
            .unwrap()
            .contains("physical input"));
    }
    #[test]
    fn desktop_approval_denial_checks_authority_before_and_after_native_decision() {
        use std::cell::Cell;
        let approval = desktop_action_approval(&desktop_approval_fixture(), 10).unwrap();
        let shown = Cell::new(false);
        let denied = desktop_approval_decision(
            &approval,
            || Err("revoked".into()),
            || {
                shown.set(true);
                Ok(false)
            },
        );
        assert!(denied.is_err());
        assert!(!shown.get());
        let checks = Cell::new(0);
        let expired = desktop_approval_decision(
            &approval,
            || {
                checks.set(checks.get() + 1);
                if checks.get() == 2 {
                    Err("expired".into())
                } else {
                    Ok(())
                }
            },
            || Ok(false),
        );
        assert!(expired.is_err());
        assert_eq!(checks.get(), 2);
        let denied = desktop_approval_decision(&approval, || Ok(()), || Ok(false)).unwrap();
        assert_eq!(denied["approved"], false);
        assert_eq!(
            denied["operationHash"],
            desktop_approval_fixture()["input"]["operationHash"]
        );
    }
    #[test]
    fn desktop_approval_asks_in_plain_words_before_a_whole_screen_is_read() {
        let mut request = desktop_approval_fixture();
        request["input"] = json!({"operation":{"kind":"ocr","monitor":1,"query":"Save","waitMs":2000},
            "operationHash":"bb7fc23c8a35115f43ce37600e64149f1c9c25c05e002ed83bc6ab996a623f3d"});
        let operation: DesktopApprovalOperation =
            serde_json::from_value(request["input"]["operation"].clone()).unwrap();
        // The Host hashes the same bytes.
        assert_eq!(
            serde_json::to_string(&operation).unwrap(),
            r#"{"kind":"ocr","monitor":1,"query":"Save","waitMs":2000}"#
        );
        let approval = desktop_action_approval(&request, 10).unwrap();
        assert!(approval
            .message
            .starts_with("Read the text of everything visible on the monitor?\n\n"));
        assert_eq!(approval.confirm, "Allow this read");
        assert_eq!(approval.details, json!({ "presentation": "text" }));
        for (field, value) in [
            ("monitor", json!(17)),
            ("query", json!("a\nb")),
            ("waitMs", json!(60_000)),
            ("app", json!("Editor")),
        ] {
            let mut invalid = request.clone();
            invalid["input"]["operation"][field] = value;
            assert!(desktop_action_approval(&invalid, 10).is_err(), "{field}");
        }
    }
    #[test]
    fn desktop_approval_displays_directional_text_as_a_visible_json_escape() {
        let mut request = desktop_approval_fixture();
        for (hidden, shown) in [
            ("a\u{200b}b", "a\\u200bb"),
            ("a\u{feff}b", "a\\ufeffb"),
            ("a\u{e0041}b", "a\\u{e0041}b"),
        ] {
            assert_eq!(escape_approval_direction(hidden), shown);
        }
        request["input"]["operation"]["text"] = json!("review \u{202e}exact\u{202c} text");
        let operation: DesktopApprovalOperation =
            serde_json::from_value(request["input"]["operation"].clone()).unwrap();
        request["input"]["operationHash"] = json!(format!(
            "{:x}",
            Sha256::digest(serde_json::to_string(&operation).unwrap().as_bytes())
        ));
        let approval = desktop_action_approval(&request, 10).unwrap();
        assert!(approval.message.contains("review \\u202eexact\\u202c text"));
        assert!(!approval.message.contains('\u{202e}'));
    }
    #[test]
    fn desktop_ref_window_actions_require_headed_and_match_canonical_hash() {
        let canonical_hash =
            |canonical: &str| format!("{:x}", Sha256::digest(canonical.as_bytes()));
        for action in [
            "minimize-window",
            "maximize-window",
            "restore-window",
            "close-window",
        ] {
            let canonical = format!(
                r#"{{"requestId":"op-1","snapshotId":"snap-1","app":"Editor","windowId":"win-1","ref":"@snap-1:window","action":"{action}","headed":true}}"#
            );
            let operation: Value = serde_json::from_str(&canonical).unwrap();
            let mut request = desktop_approval_fixture();
            request["input"] =
                json!({"operation": operation, "operationHash": canonical_hash(&canonical)});
            let approval = desktop_action_approval(&request, 10).unwrap();
            assert!(approval.message.contains(action));
            assert!(approval.message.contains("PHYSICAL"));

            let headless_canonical = format!(
                r#"{{"requestId":"op-1","snapshotId":"snap-1","app":"Editor","windowId":"win-1","ref":"@snap-1:window","action":"{action}","headed":false}}"#
            );
            let headless_op: Value = serde_json::from_str(&headless_canonical).unwrap();
            request["input"] = json!({
                "operation": headless_op,
                "operationHash": canonical_hash(&headless_canonical)
            });
            assert!(desktop_action_approval(&request, 10)
                .err()
                .unwrap()
                .contains("physical input"));
        }
    }
    #[test]
    fn desktop_window_approval_matches_canonical_order_and_rejects_mismatched_fields() {
        let canonical_hash =
            |canonical: &str| format!("{:x}", Sha256::digest(canonical.as_bytes()));
        for (canonical, required) in [
            (
                r#"{"kind":"window","requestId":"w-1","app":"Editor","windowId":"win-1","action":"focus"}"#,
                vec!["Editor", "win-1", "focus", "PHYSICAL"],
            ),
            (
                r#"{"kind":"window","requestId":"w-2","app":"Editor","windowId":"win-1","action":"close"}"#,
                vec!["Editor", "win-1", "close"],
            ),
            (
                r#"{"kind":"window","requestId":"w-3","app":"Editor","windowId":"win-1","action":"snap","position":"top-left"}"#,
                vec!["snap", "Snap position: \"top-left\""],
            ),
            (
                r#"{"kind":"window","requestId":"w-4","app":"Editor","windowId":"win-1","action":"move","x":-120,"y":40}"#,
                vec!["move", "Move to: (-120, 40)"],
            ),
            (
                r#"{"kind":"window","requestId":"w-5","app":"Editor","windowId":"win-1","action":"resize","width":1280,"height":720}"#,
                vec!["resize", "Resize to: 1280x720"],
            ),
            (
                r#"{"kind":"window","requestId":"w-6","app":"Editor","windowId":"win-1","action":"move-to-monitor","monitor":1}"#,
                vec!["move-to-monitor", "Monitor: 1"],
            ),
            (
                r#"{"kind":"window","requestId":"w-7","app":"Editor","windowId":"win-1","action":"move-to-monitor","position":"right","monitor":2}"#,
                vec!["move-to-monitor", "Monitor: 2", "Snap position: \"right\""],
            ),
        ] {
            let operation: Value = serde_json::from_str(canonical).unwrap();
            let serialized_canonical = serde_json::to_string(
                &serde_json::from_value::<DesktopApprovalOperation>(operation.clone()).unwrap(),
            )
            .unwrap();
            assert_eq!(serialized_canonical, canonical);
            let mut request = desktop_approval_fixture();
            request["input"] =
                json!({"operation": operation, "operationHash": canonical_hash(canonical)});
            let approval = desktop_action_approval(&request, 10).unwrap();
            for text in required {
                assert!(
                    approval.message.contains(text),
                    "Missing displayed field {text} in {}",
                    approval.message
                );
            }
            let mut tampered = request.clone();
            tampered["input"]["operation"]["requestId"] = json!("tampered");
            assert!(desktop_action_approval(&tampered, 10).is_err());
        }
        for invalid_op in [
            json!({"kind":"window","requestId":"w","app":"Editor","windowId":"win-1","action":"hide"}),
            json!({"kind":"window","requestId":"w","app":"Editor","windowId":"win-1","action":"snap"}),
            json!({"kind":"window","requestId":"w","app":"Editor","windowId":"win-1","action":"snap","position":"diagonal"}),
            json!({"kind":"window","requestId":"w","app":"Editor","windowId":"win-1","action":"snap","position":"left","monitor":0}),
            json!({"kind":"window","requestId":"w","app":"Editor","windowId":"win-1","action":"move-to-monitor"}),
            json!({"kind":"window","requestId":"w","app":"Editor","windowId":"win-1","action":"move-to-monitor","monitor":17}),
            json!({"kind":"window","requestId":"w","app":"Editor","windowId":"win-1","action":"move-to-monitor","monitor":-1}),
            json!({"kind":"window","requestId":"w","app":"Editor","windowId":"win-1","action":"move-to-monitor","monitor":0,"position":"diagonal"}),
            json!({"kind":"window","requestId":"w","app":"Editor","windowId":"win-1","action":"move-to-monitor","monitor":0,"x":10,"y":20}),
            json!({"kind":"window","requestId":"w","app":"Editor","windowId":"win-1","action":"move-to-monitor","monitor":0,"width":800,"height":600}),
            json!({"kind":"window","requestId":"w","app":"Editor","windowId":"win-1","action":"focus","monitor":0}),
            json!({"kind":"window","requestId":"w","app":"Editor","windowId":"win-1","action":"focus","position":"left"}),
            json!({"kind":"window","requestId":"w","app":"Editor","windowId":"win-1","action":"focus","position":Value::Null}),
            json!({"kind":"window","requestId":"w","app":"Editor","windowId":"win-1","action":"move","x":10}),
            json!({"kind":"window","requestId":"w","app":"Editor","windowId":"win-1","action":"move","x":32769,"y":0}),
            json!({"kind":"window","requestId":"w","app":"Editor","windowId":"win-1","action":"move","x":0,"y":-32769}),
            json!({"kind":"window","requestId":"w","app":"Editor","windowId":"win-1","action":"focus","x":0,"y":0}),
            json!({"kind":"window","requestId":"w","app":"Editor","windowId":"win-1","action":"resize","width":800}),
            json!({"kind":"window","requestId":"w","app":"Editor","windowId":"win-1","action":"resize","width":63,"height":200}),
            json!({"kind":"window","requestId":"w","app":"Editor","windowId":"win-1","action":"resize","width":800,"height":16385}),
            json!({"kind":"window","requestId":"w","app":"Editor","windowId":"win-1","action":"minimize","width":800,"height":600}),
            json!({"kind":"window","requestId":"w","app":"Editor","windowId":"win-1","action":"focus","approved":true}),
        ] {
            let mut request = desktop_approval_fixture();
            let hash = if let Ok(canonical) =
                serde_json::from_value::<DesktopApprovalOperation>(invalid_op.clone())
            {
                canonical_hash(&serde_json::to_string(&canonical).unwrap())
            } else {
                "a".repeat(64)
            };
            request["input"] = json!({"operation": invalid_op, "operationHash": hash});
            assert!(
                desktop_action_approval(&request, 10).is_err(),
                "Accepted invalid window op: {}",
                request["input"]["operation"]
            );
        }
    }
    #[test]
    fn desktop_pointer_approval_matches_canonical_order_and_rejects_mismatched_fields() {
        let canonical_hash =
            |canonical: &str| format!("{:x}", Sha256::digest(canonical.as_bytes()));
        for (canonical, required) in [
            (
                r#"{"kind":"pointer","requestId":"p-1","target":"window","app":"Editor","windowId":"win-1","action":"click","x":"0.5000","y":"0.2500"}"#,
                vec!["Editor", "win-1", "click", "Coordinates: (\"0.5000\", \"0.2500\")"],
            ),
            (
                r#"{"kind":"pointer","requestId":"p-2","target":"window","app":"Editor","windowId":"win-1","action":"drag","x":"0.1000","y":"0.2000","toX":"0.8000","toY":"0.9000"}"#,
                vec!["drag", "Drag: (\"0.1000\", \"0.2000\") -> (\"0.8000\", \"0.9000\")"],
            ),
            (
                r#"{"kind":"pointer","requestId":"p-3","target":"screen","monitor":1,"action":"scroll","x":"0.5000","y":"0.5000","direction":"down","amount":5}"#,
                vec!["monitor 1", "scroll", "Scroll: \"down\", amount 5"],
            ),
            (
                r#"{"kind":"pointer","requestId":"p-4","target":"screen","action":"scroll","direction":"up"}"#,
                vec!["monitor primary", "Scroll: \"up\", amount default"],
            ),
            (
                "{\"kind\":\"pointer\",\"requestId\":\"p-5\",\"target\":\"screen\",\"action\":\"type\",\"text\":\"hello \\u202eworld\"}",
                vec!["type", "hello \\u202eworld"],
            ),
            (
                r#"{"kind":"pointer","requestId":"p-6","target":"window","app":"Editor","windowId":"win-1","action":"press","keys":"Ctrl+S"}"#,
                vec!["press", "Keys (JSON literal): \"Ctrl+S\""],
            ),
            (
                r#"{"kind":"pointer","requestId":"p-7","target":"window","app":"Editor","windowId":"win-1","action":"paste","text":"hello paste"}"#,
                vec!["paste", "Text (JSON literal): \"hello paste\""],
            ),
            (
                r#"{"kind":"pointer","requestId":"p-8","target":"screen","monitor":0,"action":"paste","x":"0.5000","y":"0.2500","text":"placed text"}"#,
                vec![
                    "monitor 0",
                    "paste",
                    "Coordinates: (\"0.5000\", \"0.2500\")",
                    "Text (JSON literal): \"placed text\"",
                ],
            ),
            (
                r#"{"kind":"pointer","requestId":"p-9","target":"window","app":"Word","windowId":"42","action":"write","text":"Hi","pid":7,"expectedTitle":"Report","writeMode":"replace-all"}"#,
                vec!["write", "Process: 7", "Document window: \"Report\"", "REPLACE ALL"],
            ),
            (
                r#"{"kind":"pointer","requestId":"p-10","target":"window","app":"Editor","windowId":"win-1","action":"drag","x":"0.1000","y":"0.2000","toX":"0.8000","toY":"0.9000","modifiers":["shift","win"],"holdMs":600,"button":"middle","via":"0.3000,0.4000 0.5000,0.6000"}"#,
                vec![
                    "Held keys: \"shift+win\"",
                    "Held for: 600 ms",
                    "Mouse button: \"middle\"",
                    "Through points: \"0.3000,0.4000 0.5000,0.6000\"",
                ],
            ),
        ] {
            let operation: Value = serde_json::from_str(canonical).unwrap();
            let serialized_canonical = serde_json::to_string(
                &serde_json::from_value::<DesktopApprovalOperation>(operation.clone()).unwrap(),
            )
            .unwrap();
            if !canonical.contains("\\u202e") {
                assert_eq!(serialized_canonical, canonical);
            }
            let mut request = desktop_approval_fixture();
            request["input"] = json!({
                "operation": operation,
                "operationHash": canonical_hash(&serialized_canonical)
            });
            let approval = desktop_action_approval(&request, 10).unwrap();
            for text in required {
                assert!(
                    approval.message.contains(text),
                    "Missing displayed field {text} in {}",
                    approval.message
                );
            }
            assert!(!approval.message.contains('\u{202e}'));
        }
        for invalid_op in [
            json!({"kind":"pointer","requestId":"p","target":"window","action":"click","x":"0.5000","y":"0.5000"}),
            json!({"kind":"pointer","requestId":"p","target":"window","app":"Editor","windowId":"win-1","monitor":0,"action":"click","x":"0.5000","y":"0.5000"}),
            json!({"kind":"pointer","requestId":"p","target":"screen","app":"Editor","action":"click","x":"0.5000","y":"0.5000"}),
            json!({"kind":"pointer","requestId":"p","target":"screen","monitor":17,"action":"click","x":"0.5000","y":"0.5000"}),
            json!({"kind":"pointer","requestId":"p","target":"monitor","action":"click","x":"0.5000","y":"0.5000"}),
            json!({"kind":"pointer","requestId":"p","target":"screen","action":"click","x":"0.5","y":"0.5000"}),
            json!({"kind":"pointer","requestId":"p","target":"screen","action":"click","x":"1.0001","y":"0.5000"}),
            json!({"kind":"pointer","requestId":"p","target":"screen","action":"click","x":"-0.0001","y":"0.5000"}),
            json!({"kind":"pointer","requestId":"p","target":"screen","action":"click","x":"0.5000"}),
            json!({"kind":"pointer","requestId":"p","target":"screen","action":"drag","x":"0.1000","y":"0.2000","toX":"0.8000"}),
            json!({"kind":"pointer","requestId":"p","target":"screen","action":"scroll"}),
            json!({"kind":"pointer","requestId":"p","target":"screen","action":"scroll","direction":"sideways"}),
            json!({"kind":"pointer","requestId":"p","target":"screen","action":"scroll","direction":"down","amount":0}),
            json!({"kind":"pointer","requestId":"p","target":"screen","action":"scroll","direction":"down","amount":51}),
            json!({"kind":"pointer","requestId":"p","target":"screen","action":"scroll","direction":"down","x":"0.5000"}),
            json!({"kind":"pointer","requestId":"p","target":"screen","action":"type"}),
            json!({"kind":"pointer","requestId":"p","target":"screen","action":"type","text":"bad\0nul"}),
            json!({"kind":"pointer","requestId":"p","target":"screen","action":"type","text":"hi","x":"0.5000","y":"0.5000"}),
            json!({"kind":"pointer","requestId":"p","target":"screen","action":"paste"}),
            json!({"kind":"pointer","requestId":"p","target":"screen","action":"paste","text":"bad\0nul"}),
            json!({"kind":"pointer","requestId":"p","target":"screen","action":"paste","text":"a".repeat(10001)}),
            json!({"kind":"pointer","requestId":"p","target":"screen","action":"paste","x":"0.5000","text":"hi"}),
            json!({"kind":"pointer","requestId":"p","target":"screen","action":"paste","x":"0.5","y":"0.2500","text":"hi"}),
            json!({"kind":"pointer","requestId":"p","target":"screen","action":"paste","toX":"0.8000","toY":"0.9000","text":"hi"}),
            json!({"kind":"pointer","requestId":"p","target":"screen","action":"paste","direction":"down","text":"hi"}),
            json!({"kind":"pointer","requestId":"p","target":"screen","action":"paste","amount":3,"text":"hi"}),
            json!({"kind":"pointer","requestId":"p","target":"screen","action":"paste","keys":"Ctrl+V","text":"hi"}),
            json!({"kind":"pointer","requestId":"p","target":"screen","action":"press"}),
            json!({"kind":"pointer","requestId":"p","target":"screen","action":"write","text":"Hi","pid":7,"expectedTitle":"Report","writeMode":"append"}),
            json!({"kind":"pointer","requestId":"p","target":"window","app":"Word","windowId":"42","action":"write","text":"Hi","expectedTitle":"Report","writeMode":"append"}),
            json!({"kind":"pointer","requestId":"p","target":"window","app":"Word","windowId":"42","action":"write","text":"Hi","pid":7,"expectedTitle":"Report","writeMode":"erase"}),
            json!({"kind":"pointer","requestId":"p","target":"window","app":"Word","windowId":"42","action":"type","text":"Hi","pid":7}),
            json!({"kind":"pointer","requestId":"p","target":"screen","action":"press","keys":"Ctrl\nS"}),
            json!({"kind":"pointer","requestId":"p","target":"screen","action":"press","keys":"Enter","text":"extra"}),
            json!({"kind":"pointer","requestId":"p","target":"screen","action":"click","x":"0.5000","y":"0.5000","keys":Value::Null}),
            json!({"kind":"pointer","requestId":"p","target":"screen","action":"click","x":"0.5000","y":"0.5000","approved":true}),
            json!({"kind":"pointer","requestId":"p","target":"screen","action":"move","x":"0.5000","y":"0.5000","modifiers":["shift"]}),
            json!({"kind":"pointer","requestId":"p","target":"screen","action":"click","x":"0.5000","y":"0.5000","modifiers":["shift","shift"]}),
            json!({"kind":"pointer","requestId":"p","target":"screen","action":"click","x":"0.5000","y":"0.5000","modifiers":["fn"]}),
            json!({"kind":"pointer","requestId":"p","target":"screen","action":"double-click","x":"0.5000","y":"0.5000","holdMs":500}),
            json!({"kind":"pointer","requestId":"p","target":"screen","action":"press","keys":"a","holdMs":8001}),
            json!({"kind":"pointer","requestId":"p","target":"screen","action":"click","x":"0.5000","y":"0.5000","button":"right"}),
            json!({"kind":"pointer","requestId":"p","target":"screen","action":"drag","x":"0.1000","y":"0.2000","toX":"0.8000","toY":"0.9000","via":"0.3,0.4"}),
        ] {
            let mut request = desktop_approval_fixture();
            let hash = if let Ok(canonical) =
                serde_json::from_value::<DesktopApprovalOperation>(invalid_op.clone())
            {
                canonical_hash(&serde_json::to_string(&canonical).unwrap())
            } else {
                "a".repeat(64)
            };
            request["input"] = json!({"operation": invalid_op, "operationHash": hash});
            assert!(
                desktop_action_approval(&request, 10).is_err(),
                "Accepted invalid pointer op: {}",
                request["input"]["operation"]
            );
        }
    }
    #[test]
    fn desktop_open_approval_matches_canonical_order_and_rejects_malformed_targets() {
        let canonical =
            r#"{"kind":"open","requestId":"open-1","target":"https://example.test/docs"}"#;
        let hash = format!("{:x}", Sha256::digest(canonical.as_bytes()));
        let operation: Value = serde_json::from_str(canonical).unwrap();
        let mut request = desktop_approval_fixture();
        request["input"] = json!({"operation": operation, "operationHash": hash});
        let approval = desktop_action_approval(&request, 10).unwrap();
        assert!(approval.message.contains("OPEN"));
        assert!(approval.message.contains("https://example.test/docs"));

        let bidi_op =
            json!({"kind":"open","requestId":"open-2","target":"C:\\docs\\file\u{202e}.txt"});
        let bidi_canonical = serde_json::to_string(
            &serde_json::from_value::<DesktopApprovalOperation>(bidi_op.clone()).unwrap(),
        )
        .unwrap();
        request["input"] = json!({
            "operation": bidi_op,
            "operationHash": format!("{:x}", Sha256::digest(bidi_canonical.as_bytes()))
        });
        let bidi_approval = desktop_action_approval(&request, 10).unwrap();
        assert!(bidi_approval.message.contains("\\u202e"));
        assert!(!bidi_approval.message.contains('\u{202e}'));

        for invalid_op in [
            json!({"kind":"open","requestId":"open-1","target":""}),
            json!({"kind":"open","requestId":"open-1","target":"   "}),
            json!({"kind":"open","requestId":"open-1","target":"https://example.test/\ninjected"}),
            json!({"kind":"open","requestId":"open-1","target":"a".repeat(2049)}),
            json!({"kind":"open","requestId":"open-1","target":"https://example.test","extra":true}),
        ] {
            let mut invalid = desktop_approval_fixture();
            let invalid_hash = if let Ok(parsed) =
                serde_json::from_value::<DesktopApprovalOperation>(invalid_op.clone())
            {
                format!(
                    "{:x}",
                    Sha256::digest(serde_json::to_string(&parsed).unwrap().as_bytes())
                )
            } else {
                "a".repeat(64)
            };
            invalid["input"] = json!({"operation": invalid_op, "operationHash": invalid_hash});
            assert!(
                desktop_action_approval(&invalid, 10).is_err(),
                "Accepted invalid open op: {}",
                invalid["input"]["operation"]
            );
        }
    }
    #[test]
    fn desktop_file_approval_binds_action_and_destination() {
        let canonical = r#"{"kind":"files.manage","requestId":"doc-1","action":"move","details":"{\"path\":\"/tmp/report.txt\",\"destination\":\"/tmp/final.txt\"}"}"#;
        let mut request = desktop_approval_fixture();
        request["input"] = json!({
            "operation": serde_json::from_str::<Value>(canonical).unwrap(),
            "operationHash": format!("{:x}", Sha256::digest(canonical.as_bytes())),
        });
        let approval = desktop_action_approval(&request, 10).unwrap();
        assert!(approval.message.contains("final.txt"));
        assert!(approval.message.contains("move"));
        request["input"]["operation"]["details"] = json!(r#"{"path":"/tmp/changed.txt"}"#);
        assert!(desktop_action_approval(&request, 10).is_err());
    }

    #[test]
    fn desktop_system_approval_matches_canonical_order_and_rejects_mismatched_fields() {
        let canonical_hash =
            |canonical: &str| format!("{:x}", Sha256::digest(canonical.as_bytes()));
        for (canonical, required) in [
            (
                r#"{"kind":"system","requestId":"sys-1","action":"set-volume","level":65}"#,
                vec!["set-volume", "Level: 65%", "audio volume"],
            ),
            (
                r#"{"kind":"system","requestId":"sys-2","action":"set-volume","level":0}"#,
                vec!["set-volume", "Level: 0%"],
            ),
            (
                r#"{"kind":"system","requestId":"sys-3","action":"set-brightness","level":100}"#,
                vec!["set-brightness", "Level: 100%", "display brightness"],
            ),
            (
                r#"{"kind":"system","requestId":"sys-4","action":"set-mute","muted":true}"#,
                vec!["set-mute", "Muted: true", "Mute system audio."],
            ),
            (
                r#"{"kind":"system","requestId":"sys-5","action":"set-mute","muted":false}"#,
                vec!["set-mute", "Muted: false", "Unmute system audio."],
            ),
            (
                r#"{"kind":"system","requestId":"sys-6","action":"set-wifi","enabled":false}"#,
                vec!["set-wifi", "Wi-Fi: Off", "own connection"],
            ),
            (
                r#"{"kind":"system","requestId":"sys-7","action":"shut-down"}"#,
                vec!["shut-down", "Shut down the computer", "unsaved work"],
            ),
        ] {
            let operation: Value = serde_json::from_str(canonical).unwrap();
            let serialized_canonical = serde_json::to_string(
                &serde_json::from_value::<DesktopApprovalOperation>(operation.clone()).unwrap(),
            )
            .unwrap();
            assert_eq!(serialized_canonical, canonical);
            let mut request = desktop_approval_fixture();
            request["input"] = json!({
                "operation": operation,
                "operationHash": canonical_hash(canonical),
            });
            let approval = desktop_action_approval(&request, 10).unwrap();
            for text in required {
                assert!(
                    approval.message.contains(text),
                    "Missing displayed field {text} in {}",
                    approval.message
                );
            }
            let mut tampered = request.clone();
            tampered["input"]["operation"]["requestId"] = json!("tampered");
            assert!(desktop_action_approval(&tampered, 10).is_err());
        }
        let bidi_op =
            json!({"kind":"system","requestId":"sys-\u{202e}1","action":"set-mute","muted":true});
        let bidi_canonical = serde_json::to_string(
            &serde_json::from_value::<DesktopApprovalOperation>(bidi_op.clone()).unwrap(),
        )
        .unwrap();
        let mut bidi_request = desktop_approval_fixture();
        bidi_request["input"] = json!({
            "operation": bidi_op,
            "operationHash": canonical_hash(&bidi_canonical),
        });
        let bidi_approval = desktop_action_approval(&bidi_request, 10).unwrap();
        assert!(bidi_approval.message.contains("sys-\\u202e1"));
        assert!(!bidi_approval.message.contains('\u{202e}'));

        for invalid_op in [
            json!({"kind":"system","requestId":"s","action":"set-volume"}),
            json!({"kind":"system","requestId":"s","action":"set-volume","level":101}),
            json!({"kind":"system","requestId":"s","action":"set-volume","level":-1}),
            json!({"kind":"system","requestId":"s","action":"set-volume","level":50,"muted":false}),
            json!({"kind":"system","requestId":"s","action":"set-volume","muted":true}),
            json!({"kind":"system","requestId":"s","action":"set-brightness"}),
            json!({"kind":"system","requestId":"s","action":"set-brightness","level":101}),
            json!({"kind":"system","requestId":"s","action":"set-brightness","level":80,"muted":false}),
            json!({"kind":"system","requestId":"s","action":"set-mute"}),
            json!({"kind":"system","requestId":"s","action":"set-mute","muted":true,"level":50}),
            json!({"kind":"system","requestId":"s","action":"set-mute","level":0}),
            json!({"kind":"system","requestId":"s","action":"set-mute","muted":Value::Null}),
            json!({"kind":"system","requestId":"s","action":"hibernate"}),
            json!({"kind":"system","requestId":"s","action":"sleep","level":10}),
            json!({"kind":"system","requestId":"s","action":"shut-down","enabled":true}),
            json!({"kind":"system","requestId":"s","action":"set-wifi"}),
            json!({"kind":"system","requestId":"s","action":"set-volume","level":50,"enabled":true}),
            json!({"kind":"system","requestId":"","action":"set-mute","muted":true}),
            json!({"kind":"system","requestId":"s","action":"set-mute","muted":true,"approved":true}),
        ] {
            let mut request = desktop_approval_fixture();
            let hash = if let Ok(canonical) =
                serde_json::from_value::<DesktopApprovalOperation>(invalid_op.clone())
            {
                canonical_hash(&serde_json::to_string(&canonical).unwrap())
            } else {
                "a".repeat(64)
            };
            request["input"] = json!({"operation": invalid_op, "operationHash": hash});
            assert!(
                desktop_action_approval(&request, 10).is_err(),
                "Accepted invalid system op: {}",
                request["input"]["operation"]
            );
        }
    }
    #[test]
    fn task_approval_is_exact_and_rejects_unimplemented_actions() {
        let operation = json!({"action":"tasks.transfer", "taskId":"task-1", "title":"Move pending work", "expectedUpdatedAt":42, "targetProjectId":"target", "targetProjectName":"Destination"});
        let message = task_approval_message(&operation).unwrap();
        for required in ["task-1", "Destination", "target", "42"] {
            assert!(message.contains(required));
        }
        let mut unsupported = operation.clone();
        unsupported["action"] = json!("tasks.merge");
        assert!(task_approval_message(&unsupported).is_err());
        let note = json!({"action":"tasks.notes.resolve", "taskId":"task-1", "title":"Review", "expectedUpdatedAt":43, "noteId":"finding", "resolved":false, "note":"Check the fix"});
        assert!(task_approval_message(&note).unwrap().contains("unresolved"));

        let mut bad_title = operation.clone();
        bad_title["title"] = json!("Move\nID: fake");
        assert!(task_approval_message(&bad_title).is_err());
        let mut bidi_title = operation.clone();
        bidi_title["title"] = json!("Move \u{202e}work");
        let bidi_message = task_approval_message(&bidi_title).unwrap();
        assert!(!bidi_message.contains('\u{202e}'));
        assert!(bidi_message.contains("\\u202e"));
    }
    #[test]
    fn desktop_relay_polls_quickly_when_active_and_backs_off_when_unreachable() {
        use std::time::Duration;
        assert_eq!(
            next_poll_delay(0, Duration::from_secs(5)),
            Duration::from_secs(1)
        );
        assert_eq!(
            next_poll_delay(0, Duration::from_secs(120)),
            Duration::from_secs(2)
        );
        assert_eq!(next_poll_delay(1, Duration::ZERO), Duration::from_secs(2));
        assert_eq!(next_poll_delay(3, Duration::ZERO), Duration::from_secs(8));
        assert_eq!(next_poll_delay(40, Duration::ZERO), Duration::from_secs(30));
    }

    #[test]
    fn merge_approval_displays_reviewed_head_for_every_mode() {
        for action in ["merge", "squash", "rebase"] {
            let mut operation = json!({"action":"pr-action","cwd":"/project","item":{"provider":"github","kind":"pr","number":7,"repo":"owner/project"},"prAction":action});
            assert!(inbox_approval_message(&operation, "/project").is_err());
            operation["expectedHeadOid"] = json!("a".repeat(40));
            let message = inbox_approval_message(&operation, "/project").unwrap();
            assert!(message.contains(&"a".repeat(40)));
            assert!(message.contains("refresh and review again"));
        }
    }

    #[test]
    fn inbox_approval_shows_exact_target_content_and_rejects_scope_changes() {
        let operation = json!({"action":"comment","cwd":"/project","item":{"provider":"github","kind":"pr","number":7,"repo":"owner/project"},"body":"Exact comment\nsecond line","inReplyTo":"review-thread"});
        let message = inbox_approval_message(&operation, "/project").unwrap();
        assert!(message.contains("owner/project #7"));
        assert!(message.contains("Exact comment\nsecond line"));
        assert!(message.contains("review-thread"));
        assert!(inbox_approval_message(&operation, "/foreign").is_err());
        assert!(
            inbox_approval_message(&json!({"action":"list","cwd":"/project"}), "/project").is_err()
        );
        assert!(inbox_approval_message(&json!({"action":"pr-action","cwd":"/project","item":{"provider":"jira","kind":"jira","number":7},"prAction":"merge"}), "/project").is_err());

        let mut bad_cwd = operation.clone();
        bad_cwd["cwd"] = json!("/project\nTarget: other");
        assert!(inbox_approval_message(&bad_cwd, "/project\nTarget: other").is_err());
        let mut bidi = operation.clone();
        bidi["body"] = json!("Check \u{202e}body");
        let bidi_message = inbox_approval_message(&bidi, "/project").unwrap();
        assert!(!bidi_message.contains('\u{202e}'));
        assert!(bidi_message.contains("\\u202e"));
    }
    /// #1658: large reviewed inputs are shortened for review instead of refused.
    #[test]
    fn management_approval_shortens_large_notes_and_current_records() {
        let mut request = json!({
            "action":"management.write.authorize", "threadId":"thread", "projectId":"project",
            "cwd":"C:\\project", "environmentId":"host",
            "input":{"operation":{"action":"notes.update", "input":{"requestId":"note","noteInput":{"id":"note","expectedUpdatedAt":42,"body":"会議".repeat(40000)}}, "operationHash":"a".repeat(64)}}
        });
        let (message, _) = management_approval_message(&request).unwrap();
        assert!(message.contains("truncated") && message.contains("sha256"));
        let tasks: Vec<Value> = (0..100)
            .map(|index| json!({"id": format!("task-{index}"), "title": "Task", "status": "queued", "updatedAt": index, "prompt": "p".repeat(300), "attemptHistory": vec!["summary ".repeat(30); 20]}))
            .collect();
        request["input"]["operation"]["action"] = json!("tasks.reorder");
        request["input"]["operation"]["input"] = json!({"requestId":"reorder", "ids": (0..100).map(|index| format!("task-{index}")).collect::<Vec<_>>(), "current": tasks});
        let (message, _) = management_approval_message(&request).unwrap();
        assert!(message.contains("task-99") && message.len() < 40000);
    }
    /// #1658: text that is executed or sent verbatim is never shown to the owner shortened.
    #[test]
    fn management_approval_refuses_oversized_verbatim_input() {
        let mut request = json!({
            "action":"management.write.authorize", "threadId":"thread", "projectId":"project",
            "cwd":"C:\\project", "environmentId":"host",
            "input":{"operation":{"action":"terminals.write", "input":{}, "operationHash":"a".repeat(64)}}
        });
        for action in [
            "terminals.write",
            "social.send",
            "git.commit",
            "sessions.message",
        ] {
            request["input"]["operation"]["action"] = json!(action);
            request["input"]["operation"]["input"] =
                json!({"requestId":"write","terminalId":"terminal","data":"x".repeat(40000)});
            assert_eq!(
                management_approval_message(&request).unwrap_err(),
                "Management approval is too large",
                "{action}"
            );
        }
    }
    #[test]
    fn chrome_approval_explains_access_before_connecting() {
        for action in ["browser.chromeRead", "browser.download"] {
            let request = json!({
                "action":"management.write.authorize", "threadId":"thread", "projectId":"project",
                "cwd":"C:\\project", "environmentId":"host",
                "input":{"requireOwnerApproval":true, "operation":{
                    "action":action, "input":{"origin":"https://example.test"}, "operationHash":"a".repeat(64)
                }}
            });
            let (message, _) = management_approval_message(&request).unwrap();
            let details = management_approval_details(&request).unwrap();
            let notice = details["notice"].as_str().unwrap();
            assert!(message.contains(notice));
            assert!(notice.contains("chrome://inspect/#remote-debugging"));
            assert!(notice.contains("signed-in"));
            assert!(notice.contains("Bycoda Browser"));
        }
    }

    #[test]
    fn management_approval_is_exact_bounded_and_never_accepts_arbitrary_actions() {
        let request = json!({
            "action":"management.write.authorize", "threadId":"thread", "projectId":"project",
            "cwd":"C:\\project", "environmentId":"host",
            "input":{"operation":{"action":"git.commit", "input":{"requestId":"one","message":"Commit reviewed changes"}, "operationHash":"a".repeat(64)}}
        });
        let (message, hash) = management_approval_message(&request).unwrap();
        assert!(message.contains("git.commit"));
        assert!(message.contains("Commit reviewed changes"));
        assert_eq!(hash, "a".repeat(64));
        let mut stream = request.clone();
        stream["input"]["operation"]["action"] = json!("liveStream.obsStream");
        stream["input"]["operation"]["input"] = json!({"action":"start", "scene":"Studio"});
        let (message, _) = management_approval_message(&stream).unwrap();
        assert!(message.contains("starts broadcasting") && message.contains("Studio"));
        stream["input"]["operation"]["input"]["streamKey"] = json!("not for approval");
        assert!(management_approval_message(&stream).is_err());
        stream["input"]["operation"]["action"] = json!("liveStream.goLive");
        stream["input"]["operation"]["input"] = json!({
            "accounts": [
                {"accountId": "youtube-one", "label": "Studio channel", "platform": "youtube"},
                {"accountId": "tiktok-one", "label": "Short channel", "platform": "tiktok"}
            ],
            "scene": "Studio"
        });
        let (message, _) = management_approval_message(&stream).unwrap();
        assert!(message.contains("public broadcast") && message.contains("Studio channel"));
        assert!(message.contains("youtube-one") && message.contains("Studio"));
        assert!(message.contains("tiktok-one") && message.contains("Short channel"));
        let valid = stream["input"]["operation"]["input"].clone();
        stream["input"]["operation"]["input"]["streamKey"] = json!("not for approval");
        assert!(management_approval_message(&stream).is_err());
        stream["input"]["operation"]["input"] = valid.clone();
        stream["input"]["operation"]["input"]["accounts"][1]["streamKey"] = json!("hidden");
        assert!(management_approval_message(&stream).is_err());
        stream["input"]["operation"]["input"] = valid.clone();
        stream["input"]["operation"]["input"]["accounts"] = json!([]);
        assert!(management_approval_message(&stream).is_err());
        stream["input"]["operation"]["input"] = valid;
        let mut note = request.clone();
        note["input"]["operation"]["action"] = json!("notes.update");
        note["input"]["operation"]["input"] = json!({"requestId":"note-request","noteInput":{"id":"note","expectedUpdatedAt":42,"body":"reviewed text"}});
        let (note_message, _) = management_approval_message(&note).unwrap();
        assert!(note_message.contains("notes.update") && note_message.contains("reviewed text"));
        let mut file = request.clone();
        file["targetProjectCwd"] = json!("C:\\project");
        file["input"]["operation"]["action"] = json!("files.write");
        file["input"]["operation"]["input"] = json!({"requestId":"file-one", "path":"src/main.ts", "expectedHash":"b".repeat(64), "content":"owner-visible text"});
        let (file_message, _) = management_approval_message(&file).unwrap();
        assert!(
            file_message.contains("src/main.ts")
                && file_message.contains("owner-visible text")
                && file_message.contains("sha256")
        );
        file["input"]["operation"]["input"]["content"] = json!("x".repeat(16000));
        let (bounded, _) = management_approval_message(&file).unwrap();
        assert!(bounded.contains("truncated") && bounded.len() < 32000);
        file["input"]["operation"]["action"] = json!("devServers.restart");
        file["input"]["operation"]["input"] =
            json!({"requestId":"server-one", "id":"server", "expectedImpact":"tree"});
        assert!(management_approval_message(&file)
            .unwrap()
            .0
            .contains("server-one"));
        file["input"]["operation"]["action"] = json!("terminals.write");
        file["input"]["operation"]["input"] =
            json!({"requestId":"terminal-one", "terminalId":"terminal", "data":"pwd\n"});
        let (terminal_message, _) = management_approval_message(&file).unwrap();
        assert!(
            terminal_message.contains("terminals.write")
                && terminal_message.contains("pwd")
                && terminal_message.contains("not a sandbox")
                && terminal_message.contains("completion is not observed")
        );
        let mut invalid = request.clone();
        invalid["input"]["operation"]["action"] = json!("workspace.run");
        assert!(management_approval_message(&invalid).is_err());
        invalid = request.clone();
        invalid["input"]["operation"]["operationHash"] = json!("invalid");
        assert!(management_approval_message(&invalid).is_err());
        invalid = request.clone();
        invalid.as_object_mut().unwrap().remove("cwd");
        assert!(management_approval_message(&invalid)
            .unwrap()
            .0
            .contains("project"));
        invalid.as_object_mut().unwrap().remove("projectId");
        invalid["input"]["operation"]["action"] = json!("crews.start");
        assert!(management_approval_message(&invalid)
            .unwrap()
            .0
            .contains("Application-wide"));
        invalid = request.clone();
        invalid["input"]["operation"]["input"]["message"] = json!("x".repeat(32001));
        assert!(management_approval_message(&invalid).is_err());
        invalid = request.clone();
        invalid["input"]["operation"]["approved"] = json!(true);
        assert!(management_approval_message(&invalid).is_err());
        invalid = request.clone();
        invalid["sessionId"] = json!("session");
        assert!(management_approval_message(&invalid).is_err());
        invalid = request.clone();
        invalid["input"]["operation"]["input"]["message"] = json!("review \u{202e}exact\u{202c}");
        let (message, _) = management_approval_message(&invalid).unwrap();
        assert!(message.contains("\\u202eexact\\u202c"));
        assert!(!message.contains('\u{202e}'));
    }

    #[test]
    fn cross_project_message_approval_displays_target_and_keeps_source() {
        let request = json!({
            "action": "management.write.authorize",
            "sessionId": "session",
            "cwd": "C:/source",
            "targetProjectCwd": "C:/target",
            "environmentId": "host",
            "input": {"operation": {
                "action": "sessions.message",
                "input": {"sessionId": "target", "requestId": "message", "text": "Review results"},
                "operationHash": "a".repeat(64)
            }}
        });
        assert_eq!(request["cwd"], "C:/source");
        assert_eq!(
            management_approval_details(&request).unwrap()["project"],
            json!({"kind": "path", "value": "C:/target"})
        );
        assert!(management_approval_message(&request)
            .unwrap()
            .0
            .contains("Project: \"C:/target\""));
    }

    #[test]
    fn management_approval_details_preview_the_same_reviewed_input() {
        let request = json!({
            "action":"management.write.authorize", "sessionId":"session",
            "cwd":"C:\\project", "environmentId":"host",
            "input":{"operation":{"action":"git.commit", "input":{"requestId":"one","message":"Fix \u{202e}login"}, "operationHash":"a".repeat(64)}}
        });
        let details = management_approval_details(&request).unwrap();
        assert_eq!(details["kind"], "management");
        assert_eq!(details["action"], "git.commit");
        assert_eq!(
            details["project"],
            json!({"kind":"path","value":"C:\\project"})
        );
        assert_eq!(details["input"]["message"], "Fix \\u202elogin");
        let mut file = request.clone();
        file["input"]["operation"]["action"] = json!("files.write");
        file["input"]["operation"]["input"] =
            json!({"requestId":"f", "path":"a.ts", "content":"x".repeat(9000)});
        let details = management_approval_details(&file).unwrap();
        assert_eq!(details["input"]["content"]["truncated"], true);
        assert_eq!(details["input"]["content"]["bytes"], 9000);
        let mut room = request.clone();
        room.as_object_mut().unwrap().remove("sessionId");
        room.as_object_mut().unwrap().remove("cwd");
        room["threadId"] = json!("thread");
        assert_eq!(
            management_approval_details(&room).unwrap()["project"],
            json!({"kind":"application"})
        );
    }
}
