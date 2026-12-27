//! Local native authority. Host profiles are descriptive mirrors, never grants.
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::Arc;
use tauri::{AppHandle, Manager, Window};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Grant {
    pub revision: u64,
    pub environment_id: String,
    pub permission_level: String,
    pub project_ids: Vec<String>,
    pub critical_exclusions: Vec<String>,
    issuer: String,
    principal: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConsentStatus {
    revision: u64,
    active: bool,
    permission_level: String,
    project_ids: Vec<String>,
    critical_exclusions: Vec<String>,
}

fn database(app: &AppHandle) -> Result<Connection, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let db = Connection::open(dir.join("assistant-native-consent.sqlite3"))
        .map_err(|e| e.to_string())?;
    db.execute_batch("PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS assistant_consent(environment TEXT PRIMARY KEY, revision INTEGER NOT NULL, grant_json TEXT NOT NULL);").map_err(|e| e.to_string())?;
    Ok(db)
}
fn read(db: &Connection, environment: &str) -> Result<Option<Grant>, String> {
    let row: Option<(i64, String)> = db
        .query_row(
            "SELECT revision, grant_json FROM assistant_consent WHERE environment=?1",
            [environment],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    row.map(|(revision, raw)| {
        let revision =
            u64::try_from(revision).map_err(|_| "Native consent is corrupt".to_owned())?;
        let grant: Grant =
            serde_json::from_str(&raw).map_err(|_| "Native consent is corrupt".to_owned())?;
        if grant.environment_id != environment
            || grant.revision != revision
            || revision == 0
            || revision > 9_007_199_254_740_991
            || !valid_fields(
                &grant.permission_level,
                &grant.project_ids,
                &grant.critical_exclusions,
            )
            || grant.issuer.is_empty()
            || grant.principal.is_empty()
        {
            return Err("Native consent is corrupt".into());
        }
        Ok(grant)
    })
    .transpose()
}
fn valid_fields(level: &str, projects: &[String], exclusions: &[String]) -> bool {
    matches!(level, "ask" | "watch" | "projects" | "everything")
        && projects.len() <= 100
        && projects.iter().all(|id| !id.is_empty() && id.len() <= 200)
        && exclusions.len() <= 6
        && exclusions.iter().all(|key| {
            [
                "pushMain",
                "deleteProject",
                "deleteSession",
                "sendMessages",
                "computerUse",
                "spend",
            ]
            .contains(&key.as_str())
        })
}
fn selection(
    app: &AppHandle,
    environment: &str,
) -> Result<Arc<crate::remote::NativeServiceChannel>, String> {
    let channel = crate::remote::NativeServiceChannel::connect(app)?;
    if channel.environment_id() != environment {
        return Err("Selected Host changed".into());
    }
    channel.check()?;
    Ok(channel)
}
// Opening SQLite, the IMMEDIATE transaction's file lock and the commit fsync block,
// so both commands run on the blocking pool, never the UI thread or a tokio worker.
#[tauri::command]
pub async fn assistant_consent_get(
    app: AppHandle,
    _window: Window,
    environment_id: String,
) -> Result<Option<ConsentStatus>, String> {
    crate::harness::run_blocking("assistant_consent_get", move || {
        let channel = selection(&app, &environment_id)?;
        let result = read(&database(&app)?, &environment_id)?;
        channel.check()?;
        Ok(result.map(|grant| ConsentStatus {
            revision: grant.revision,
            active: grant.principal == channel.consent_principal(),
            permission_level: grant.permission_level,
            project_ids: grant.project_ids,
            critical_exclusions: grant.critical_exclusions,
        }))
    })
    .await
}
#[tauri::command]
pub async fn assistant_consent_set(
    app: AppHandle,
    window: Window,
    environment_id: String,
    expected_revision: u64,
    permission_level: String,
    project_ids: Vec<String>,
    critical_exclusions: Vec<String>,
) -> Result<Grant, String> {
    crate::harness::run_blocking("assistant_consent_set", move || {
        if !valid_fields(&permission_level, &project_ids, &critical_exclusions) {
            return Err("Invalid assistant consent".into());
        }
        let channel = selection(&app, &environment_id)?;
        let webview = app
            .get_webview_window(window.label())
            .ok_or("Workspace closed")?;
        let issuer = crate::control::receipts::capture(&webview)?;
        let mut db = database(&app)?;
        let transaction = db
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        let revision = read(&transaction, &environment_id)?.map_or(0, |grant| grant.revision);
        if revision != expected_revision || revision >= 9_007_199_254_740_991 {
            return Err("Native consent revision changed".into());
        }
        let grant = Grant {
            revision: revision + 1,
            environment_id,
            permission_level,
            project_ids,
            critical_exclusions,
            issuer: issuer.identity().to_owned(),
            principal: channel.consent_principal(),
        };
        let stored_revision = i64::try_from(grant.revision)
            .map_err(|_| "Native consent revision exhausted".to_owned())?;
        issuer.with_live(|| channel.admit(|| {
            transaction.execute("INSERT INTO assistant_consent VALUES(?1,?2,?3) ON CONFLICT(environment) DO UPDATE SET revision=excluded.revision, grant_json=excluded.grant_json", params![grant.environment_id, stored_revision, serde_json::to_string(&grant).map_err(|e| e.to_string())?]).map_err(|e| e.to_string())?;
            transaction.commit().map_err(|e| e.to_string())
        }))?;
        Ok(grant)
    })
    .await
}

/// Only registered Room threads qualify; coding sessions retain exact prompts.
pub(crate) fn decision(
    app: &AppHandle,
    request: &Value,
    channel: &Arc<crate::remote::NativeServiceChannel>,
) -> Result<Option<bool>, String> {
    if request.get("sessionId").is_some() {
        return Ok(None);
    }
    let Some(thread) = request["threadId"].as_str() else {
        return Ok(None);
    };
    let (_, issuer) =
        crate::control::validate_assistant_source(app, thread, channel.environment_id())?;
    let Some(grant) = read(&database(app)?, channel.environment_id())? else {
        return Ok(None);
    };
    // The persisted grant belongs to this native profile, not a transient page.
    // Its issuance issuer remains audit data; every use still needs the current Room issuer.
    if grant.principal != channel.consent_principal() {
        return Ok(None);
    }
    issuer.ensure_live()?;
    channel.check()?;
    if classify(&grant, request) == Some(false) {
        return Ok(Some(false));
    }
    if request["input"]["requireOwnerApproval"] == true
        || request["input"]["operation"]["action"]
            .as_str()
            .is_some_and(crate::conversation_tools_bridge::always_asks_owner)
    {
        return Ok(None);
    }
    Ok(classify(&grant, request))
}

/// Room prompts outside the management dialog skip only for a live Full access grant
/// (`decision` keeps the registered Room, live issuer and channel checks). Any other
/// answer, missing grant or failed read keeps the prompt.
pub(crate) fn room_gate_approved(
    app: &AppHandle,
    channel: &Arc<crate::remote::NativeServiceChannel>,
    thread: &str,
    action: &str,
) -> bool {
    debug_assert!(room_gate_critical(action).is_some());
    let request =
        serde_json::json!({"threadId": thread, "input": {"operation": {"action": action}}});
    matches!(decision(app, &request, channel), Ok(Some(true)))
}

/// The exclusions that keep a Room gate's prompt at level everything.
enum RoomGateKeeps {
    Nothing,
    AnyExclusion,
    Exclusion(&'static str),
}

/// Room gates outside `MANAGEMENT_APPROVAL_ACTIONS`; `None` for every other action.
fn room_gate_critical(action: &str) -> Option<RoomGateKeeps> {
    Some(match action {
        // Arbitrary remote commands may conceal any selected exclusion.
        "servers.ssh.execute" => RoomGateKeeps::AnyExclusion,
        "inbox.comment" | "inbox.review" => RoomGateKeeps::Exclusion("sendMessages"),
        // The pull request's base is not reviewed natively; every merge counts as main.
        "inbox.pullRequest.merge" => RoomGateKeeps::Exclusion("pushMain"),
        "inbox.pullRequest.state" | "inbox.jira.read" | "inbox.jira.board" => {
            RoomGateKeeps::Nothing
        }
        _ => return None,
    })
}

fn classify(grant: &Grant, request: &Value) -> Option<bool> {
    if grant.permission_level == "ask" {
        return None;
    }
    if grant.permission_level == "watch" {
        return Some(false);
    }
    let operation = &request["input"]["operation"];
    let action = operation["action"].as_str()?;
    // Creating a session with `submit` sends its prompt: the same effect as a submit.
    let action = if action == "workspace.sessions.create"
        && operation["input"]["submit"].as_bool() == Some(true)
    {
        "workspace.sessions.submit"
    } else {
        action
    };
    if let Some(critical) = room_gate_critical(action) {
        let kept = match critical {
            RoomGateKeeps::AnyExclusion => !grant.critical_exclusions.is_empty(),
            RoomGateKeeps::Exclusion(key) => {
                grant.critical_exclusions.iter().any(|item| item == key)
            }
            RoomGateKeeps::Nothing => false,
        };
        return (grant.permission_level == "everything" && !kept).then_some(true);
    }
    if grant.permission_level == "projects" {
        let Some(project) = request["projectId"].as_str() else {
            return Some(false);
        };
        if !grant.project_ids.iter().any(|id| id == project) {
            return Some(false);
        }
        if operation["input"]
            .get("projectId")
            .is_some_and(|target| target.as_str() != Some(project))
        {
            return Some(false);
        }
        if matches!(
            action,
            "notebook.create" | "notebook.update" | "notebook.delete"
        ) {
            return Some(false);
        }
        // A draft names its projects in a list; all of them must be the granted project.
        if action == "work.compose"
            && !operation["input"]["draft"]["projectIds"]
                .as_array()
                .is_some_and(|ids| {
                    !ids.is_empty() && ids.iter().all(|id| id.as_str() == Some(project))
                })
        {
            return Some(false);
        }
    }
    // Work that starts spending (now, or any plan) asks under spend; a later or repeating task
    // does not, as `tasks.create` and `automations.create` do not. A missing draft asks.
    if action == "work.compose" && grant.critical_exclusions.iter().any(|item| item == "spend") {
        let draft = &operation["input"]["draft"];
        let waits = matches!(draft["when"]["kind"].as_str(), Some("later" | "repeat"));
        if !(waits && draft["shape"].as_str() == Some("task")) {
            return None;
        }
    }
    if grant.critical_exclusions.iter().any(|item| item == "spend")
        && matches!(
            action,
            "workspace.sessions.submit"
                | "sessions.message"
                | "tasks.start"
                | "tasks.retry"
                | "tasks.review.recheck"
                | "epics.create"
                | "epics.replan"
                | "automations.runNow"
                | "crews.start"
                | "crews.resume"
                | "crews.member.ask"
                | "sprints.plan"
        )
    {
        return None;
    }
    // Arbitrary commands may conceal any selected exclusion.
    if matches!(
        action,
        "commands.run" | "commands.dispatch" | "terminals.write" | "terminals.create"
    ) {
        return if grant.permission_level == "projects" {
            Some(false)
        } else if grant.permission_level == "everything" && grant.critical_exclusions.is_empty() {
            Some(true)
        } else {
            None
        };
    }
    let critical = match action {
        "social.send" | "workspace.sessions.submit" | "sessions.message" => Some("sendMessages"),
        "projects.delete" => Some("deleteProject"),
        "sessions.delete" => Some("deleteSession"),
        "desktop.act" => Some("computerUse"),
        "git.merge" => {
            let branch = operation["input"]["review"]["currentBranch"].as_str()?;
            if matches!(
                branch,
                "main" | "master" | "refs/heads/main" | "refs/heads/master"
            ) {
                Some("pushMain")
            } else {
                None
            }
        }
        "git.push" => {
            let branch = operation["input"]["review"]["targetRef"].as_str()?;
            if matches!(
                branch,
                "main" | "master" | "refs/heads/main" | "refs/heads/master"
            ) {
                Some("pushMain")
            } else {
                None
            }
        }
        _ => None,
    };
    if critical.is_some_and(|key| grant.critical_exclusions.iter().any(|item| item == key)) {
        return None;
    }
    if grant.permission_level == "everything" && grant.critical_exclusions.is_empty() {
        return crate::conversation_tools_bridge::MANAGEMENT_APPROVAL_ACTIONS
            .contains(&action)
            .then_some(true);
    }
    if grant.permission_level == "everything"
        && matches!(
            action,
            "workspace.projects.select"
                | "projects.open"
                | "providers.quota.refresh"
                | "devServers.stop"
                | "terminals.interrupt"
                | "sessions.draft"
                | "tasks.reorder"
        )
    {
        return Some(true);
    }
    // Explicit list: newly added actions never silently inherit standing consent.
    if ![
        "files.create",
        "files.write",
        "files.rename",
        "files.move",
        "files.copy",
        "files.delete",
        "notes.create",
        "notes.update",
        "notes.delete",
        "notebook.create",
        "notebook.update",
        "notebook.delete",
        "git.stage",
        "git.unstage",
        "git.commit",
        "git.pull",
        "git.stash",
        "git.merge",
        "git.push",
        "social.send",
        "workspace.sessions.submit",
        "workspace.sessions.create",
        "workspace.sessions.open",
        "workspace.sessions.stop",
        "tasks.create",
        "tasks.update",
        "tasks.start",
        "tasks.stop",
        "tasks.retry",
        "epics.create",
        "epics.update",
        "epics.replan",
        "epics.cancel",
        "epics.delete",
        "automations.create",
        "automations.update",
        "automations.pause",
        "automations.resume",
        "automations.delete",
        "automations.runNow",
        "automations.stopRun",
        "work.compose",
    ]
    .contains(&action)
    {
        return None;
    }
    Some(true)
}

/// Holds the private consent write lock through the exact Host callback. The caller
/// must invoke the callback on the authenticated Native channel and must bind it
/// to the relay request and currently registered global Room.
pub(crate) fn with_background_effect<T>(
    app: &AppHandle,
    channel: &Arc<crate::remote::NativeServiceChannel>,
    source_json: &str,
    operation_hash: &str,
    execute: impl FnOnce(&std::cell::Cell<bool>) -> Result<T, String>,
) -> Result<T, String> {
    use sha2::{Digest, Sha256};
    if source_json.len() > 32768
        || format!("{:x}", Sha256::digest(source_json.as_bytes())) != operation_hash
    {
        return Err("Background effect digest changed".into());
    }
    let source: Value =
        serde_json::from_str(source_json).map_err(|_| "Invalid background effect")?;
    let thread = source["threadId"]
        .as_str()
        .filter(|id| !id.is_empty())
        .ok_or("Room required")?;
    if source["environmentId"].as_str() != Some(channel.environment_id())
        || !matches!(source["action"].as_str(), Some("git.merge" | "social.send"))
        || !source["input"].is_object()
    {
        return Err("Invalid background effect source".into());
    }
    let (_, issuer) =
        crate::control::validate_assistant_source(app, thread, channel.environment_id())?;
    issuer.with_live(|| {
        let mut db = database(app)?;
        let transaction = db
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        let grant =
            read(&transaction, channel.environment_id())?.ok_or("Native consent unavailable")?;
        if grant.principal != channel.consent_principal() {
            return Err("Native consent belongs to another Host".into());
        }
        let request = serde_json::json!({
            "projectId": source.get("projectId"),
            "input": { "operation": { "action": source["action"], "input": source["input"] } }
        });
        if classify(&grant, &request) != Some(true) {
            return Err("Native consent does not allow this effect".into());
        }
        channel.check()?;
        // Host admission expires after 45 seconds. Retain both revocation locks
        // beyond that bound on an uncertain callback, including a lost reply.
        // A certain failure returns at once: window close and reload wait for
        // admission on the main thread.
        let retain_until = std::time::Instant::now() + std::time::Duration::from_secs(75);
        let dispatched = std::cell::Cell::new(false);
        let result = execute(&dispatched);
        if let Err(error) = &result {
            if effect_outcome_uncertain(dispatched.get(), error) {
                if let Some(remaining) =
                    retain_until.checked_duration_since(std::time::Instant::now())
                {
                    std::thread::sleep(remaining);
                }
            }
        }
        transaction.commit().map_err(|e| e.to_string())?;
        result
    })
}

/// A failure is certain when nothing was dispatched, or when the Host itself
/// answered with a plain rejection (the effect finished or never started). Coded
/// rejections such as a Host deadline or cancellation may still leave work admitted.
fn effect_outcome_uncertain(dispatched: bool, error: &str) -> bool {
    dispatched
        && !error
            .strip_prefix("Host rejected request: ")
            .is_some_and(|rest| !rest.starts_with('['))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// #1655: only an uncertain effect keeps the window admission for 75 seconds.
    #[test]
    fn background_effect_retains_locks_only_for_an_uncertain_outcome() {
        assert!(!effect_outcome_uncertain(
            false,
            "Background effect relay revoked"
        ));
        assert!(!effect_outcome_uncertain(
            true,
            "Host rejected request: Merge aborted; conflicting files: a.txt"
        ));
        assert!(effect_outcome_uncertain(
            true,
            "Host rejected request: [HOST_RPC_DEADLINE] Deadline exceeded"
        ));
        assert!(effect_outcome_uncertain(
            true,
            "Connection lost. The operation outcome is unknown; reconcile its command receipt before retrying."
        ));
    }

    /// #1134: a sync `#[tauri::command]` runs on the UI thread, so the consent
    /// commands must stay async with their whole SQLite body on the blocking lane.
    #[test]
    fn consent_commands_run_their_sqlite_work_on_the_blocking_lane() {
        let source = include_str!("standing_consent.rs")
            .split_once("#[cfg(test)]")
            .expect("test module marker")
            .0
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        for name in ["assistant_consent_get", "assistant_consent_set"] {
            let signature = format!("#[tauri::command] pub async fn {name}(");
            let (_, rest) = source
                .split_once(&signature)
                .unwrap_or_else(|| panic!("{name} must be an async command"));
            let body = rest
                .split_once("#[tauri::command]")
                .map_or(rest, |part| part.0);
            let lane = format!("crate::harness::run_blocking(\"{name}\", move || {{");
            let (before, inside) = body
                .split_once(&lane)
                .unwrap_or_else(|| panic!("{name} must run in run_blocking"));
            assert!(
                !before.contains("database(") && !inside.is_empty(),
                "{name} opens SQLite outside the blocking lane"
            );
            assert!(
                inside.contains("database(&app)"),
                "{name} keeps its SQLite work"
            );
        }
    }

    #[test]
    fn full_access_covers_every_registered_management_operation() {
        let mut grant = Grant {
            revision: 1,
            environment_id: "host".into(),
            permission_level: "everything".into(),
            project_ids: vec![],
            critical_exclusions: vec![],
            issuer: "i".into(),
            principal: "p".into(),
        };
        for action in crate::conversation_tools_bridge::MANAGEMENT_APPROVAL_ACTIONS {
            let request = json!({"input":{"operation":{"action":action,"input":{
                "review":{"targetRef":"refs/heads/main","currentBranch":"main"}
            }}}});
            assert_eq!(classify(&grant, &request), Some(true), "{action}");
        }
        let start = json!({"input":{"operation":{"action":"devServers.start","input":{
            "command":"npx --yes serve -l 4173 .","expectedPort":4173
        }}}});
        grant.critical_exclusions.push("sendMessages".into());
        assert_eq!(classify(&grant, &start), None);
        grant.critical_exclusions.clear();
        grant.permission_level = "ask".into();
        assert_eq!(classify(&grant, &start), None);
        assert_eq!(
            classify(
                &grant,
                &json!({"input":{"operation":{"action":"files.write"}}})
            ),
            None
        );
    }

    #[test]
    fn no_standing_grant_answers_for_broadcasts_mail_calendar_or_home() {
        let asks = crate::conversation_tools_bridge::always_asks_owner;
        for action in [
            "liveStream.goLive",
            "liveStream.obsStream",
            "social.manage",
            "mail.send",
            "mail.reply",
            "calendar.delete",
            "home.control",
            "web.read",
        ] {
            assert!(asks(action), "{action}");
        }
        for action in ["files.write", "social.send", "mailbox"] {
            assert!(!asks(action), "{action}");
        }
    }

    #[test]
    fn work_compose_needs_no_approval_on_full_access_and_keeps_selected_exclusions() {
        let mut grant = Grant {
            revision: 1,
            environment_id: "host".into(),
            permission_level: "everything".into(),
            project_ids: vec!["p".into()],
            critical_exclusions: vec![],
            issuer: "i".into(),
            principal: "p".into(),
        };
        let compose = |when: &str, shape: &str, projects: Value| {
            json!({"projectId":"p","input":{"operation":{"action":"work.compose","input":{
                "draft":{"shape":shape,"when":{"kind":when},"projectIds":projects}
            }}}})
        };
        let one = || json!(["p"]);
        let no_draft =
            json!({"projectId":"p","input":{"operation":{"action":"work.compose","input":{}}}});
        for (when, shape) in [("now", "task"), ("later", "plan"), ("repeat", "plan")] {
            assert_eq!(classify(&grant, &compose(when, shape, one())), Some(true));
        }
        // Spend asks only for work that starts spending: now, or any plan.
        grant.critical_exclusions = vec!["spend".into()];
        assert_eq!(classify(&grant, &compose("now", "task", one())), None);
        assert_eq!(classify(&grant, &compose("later", "plan", one())), None);
        assert_eq!(classify(&grant, &compose("repeat", "plan", one())), None);
        assert_eq!(
            classify(&grant, &compose("later", "task", one())),
            Some(true)
        );
        assert_eq!(
            classify(&grant, &compose("repeat", "task", one())),
            Some(true)
        );
        assert_eq!(classify(&grant, &no_draft), None);
        grant.critical_exclusions = vec!["sendMessages".into()];
        assert_eq!(classify(&grant, &compose("now", "task", one())), Some(true));
        // Projects: every project of the draft must be the granted request project.
        grant.critical_exclusions.clear();
        grant.permission_level = "projects".into();
        assert_eq!(classify(&grant, &compose("now", "plan", one())), Some(true));
        assert_eq!(
            classify(&grant, &compose("now", "plan", json!(["p", "other"]))),
            Some(false)
        );
        assert_eq!(
            classify(&grant, &compose("repeat", "task", json!([]))),
            Some(false)
        );
        assert_eq!(classify(&grant, &no_draft), Some(false));
        grant.permission_level = "ask".into();
        assert_eq!(classify(&grant, &compose("later", "task", one())), None);
    }

    #[test]
    fn work_compose_from_voice_and_room_uses_the_host_review_shape() {
        // The Host thread-work review adds projectId and current beside the assigned draft.
        let mut grant = Grant {
            revision: 1,
            environment_id: "host".into(),
            permission_level: "everything".into(),
            project_ids: vec!["p".into()],
            critical_exclusions: vec![],
            issuer: "i".into(),
            principal: "p".into(),
        };
        let review = |when: &str, shape: &str| {
            json!({"projectId":"p","input":{"operation":{"action":"work.compose","operationHash":"h","input":{
                "draft":{"requestId":"voice:x","request":"Fix it","shape":shape,"when":{"kind":when},
                    "projectIds":["p"],"origin":{"kind":"voice","sessionId":"thread"},
                    "execution":{"harness":"claude","model":"sonnet","runtimeMode":"auto"}},
                "projectId":"p","current":null
            }}}})
        };
        for (when, shape) in [("now", "task"), ("now", "plan"), ("later", "task")] {
            assert_eq!(classify(&grant, &review(when, shape)), Some(true));
        }
        grant.critical_exclusions = vec!["spend".into()];
        assert_eq!(classify(&grant, &review("now", "task")), None);
        assert_eq!(classify(&grant, &review("later", "plan")), None);
        assert_eq!(classify(&grant, &review("later", "task")), Some(true));
        grant.critical_exclusions.clear();
        grant.permission_level = "projects".into();
        assert_eq!(classify(&grant, &review("now", "task")), Some(true));
    }

    #[test]
    fn watch_denies_and_unknown_actions_prompt() {
        let mut grant = Grant {
            revision: 1,
            environment_id: "host".into(),
            permission_level: "watch".into(),
            project_ids: vec!["p".into()],
            critical_exclusions: vec!["sendMessages".into()],
            issuer: "i".into(),
            principal: "p".into(),
        };
        let request = json!({"projectId":"p", "input":{"operation":{"action":"files.write"}}});
        assert_eq!(classify(&grant, &request), Some(false));
        grant.permission_level = "everything".into();
        assert_eq!(classify(&grant, &request), Some(true));
        assert_eq!(
            classify(
                &grant,
                &json!({"input":{"operation":{"action":"social.send"}}})
            ),
            None
        );
        assert_eq!(
            classify(
                &grant,
                &json!({"input":{"operation":{"action":"new.action"}}})
            ),
            None
        );
        grant.permission_level = "projects".into();
        assert_eq!(
            classify(
                &grant,
                &json!({"projectId":"other", "input":{"operation":{"action":"files.write"}}})
            ),
            Some(false)
        );
        assert_eq!(
            classify(
                &grant,
                &json!({"input":{"operation":{"action":"notes.create"}}})
            ),
            Some(false)
        );
        assert_eq!(
            classify(
                &grant,
                &json!({"projectId":"p", "input":{"operation":{"action":"files.write", "input":{"projectId":"other"}}}})
            ),
            Some(false)
        );
    }
    #[test]
    fn create_with_submit_keeps_the_submit_exclusions() {
        for exclusion in ["spend", "sendMessages"] {
            let grant = Grant {
                revision: 1,
                environment_id: "host".into(),
                permission_level: "everything".into(),
                project_ids: vec![],
                critical_exclusions: vec![exclusion.into()],
                issuer: "i".into(),
                principal: "p".into(),
            };
            let create = |submit: bool| json!({"input":{"operation":{"action":"workspace.sessions.create", "input":{"prompt":"Build it", "submit":submit}}}});
            assert_eq!(classify(&grant, &create(true)), None);
            assert_eq!(classify(&grant, &create(false)), Some(true));
        }
    }
    #[test]
    fn push_exclusion_uses_reviewed_destination_not_local_branch() {
        let grant = Grant {
            revision: 1,
            environment_id: "host".into(),
            permission_level: "everything".into(),
            project_ids: vec![],
            critical_exclusions: vec!["pushMain".into()],
            issuer: "i".into(),
            principal: "p".into(),
        };
        assert_eq!(
            classify(
                &grant,
                &json!({"input":{"operation":{"action":"git.push", "input":{"review":{"targetRef":"refs/heads/main", "localBranch":"feature"}}}}})
            ),
            None
        );
        assert_eq!(
            classify(
                &grant,
                &json!({"input":{"operation":{"action":"git.push", "input":{"review":{"targetRef":"refs/heads/feature", "localBranch":"main"}}}}})
            ),
            Some(true)
        );
        assert_eq!(
            classify(
                &grant,
                &json!({"input":{"operation":{"action":"git.push", "input":{"branch":"feature"}}}})
            ),
            None
        );
    }
    #[test]
    fn merge_exclusion_uses_reviewed_destination() {
        let grant = Grant {
            revision: 1,
            environment_id: "host".into(),
            permission_level: "everything".into(),
            project_ids: vec![],
            critical_exclusions: vec!["pushMain".into()],
            issuer: "i".into(),
            principal: "p".into(),
        };
        assert_eq!(
            classify(
                &grant,
                &json!({"input":{"operation":{"action":"git.merge", "input":{"review":{"currentBranch":"main", "source":"feature"}}}}})
            ),
            None
        );
        assert_eq!(
            classify(
                &grant,
                &json!({"input":{"operation":{"action":"git.merge", "input":{"review":{"currentBranch":"feature", "source":"main"}}}}})
            ),
            Some(true)
        );
        assert_eq!(
            classify(
                &grant,
                &json!({"input":{"operation":{"action":"git.merge", "input":{}}}})
            ),
            None
        );
    }
    #[test]
    fn room_gates_skip_only_for_everything_and_keep_their_exclusions() {
        let mut grant = Grant {
            revision: 1,
            environment_id: "host".into(),
            permission_level: "everything".into(),
            project_ids: vec!["p".into()],
            critical_exclusions: vec![],
            issuer: "i".into(),
            principal: "p".into(),
        };
        let gate = |grant: &Grant, action: &str| {
            classify(
                grant,
                &json!({"projectId":"p","input":{"operation":{"action":action}}}),
            )
        };
        let gates = [
            "servers.ssh.execute",
            "inbox.comment",
            "inbox.review",
            "inbox.pullRequest.merge",
            "inbox.pullRequest.state",
            "inbox.jira.read",
            "inbox.jira.board",
        ];
        for action in gates {
            assert_eq!(gate(&grant, action), Some(true), "{action}");
            assert!(
                !crate::conversation_tools_bridge::MANAGEMENT_APPROVAL_ACTIONS.contains(&action)
            );
        }
        // Any exclusion keeps the arbitrary-command prompt; a relevant one keeps its own.
        grant.critical_exclusions = vec!["spend".into()];
        assert_eq!(gate(&grant, "servers.ssh.execute"), None);
        assert_eq!(gate(&grant, "inbox.comment"), Some(true));
        grant.critical_exclusions = vec!["sendMessages".into()];
        assert_eq!(gate(&grant, "inbox.comment"), None);
        assert_eq!(gate(&grant, "inbox.review"), None);
        assert_eq!(gate(&grant, "inbox.pullRequest.merge"), Some(true));
        assert_eq!(gate(&grant, "inbox.jira.read"), Some(true));
        grant.critical_exclusions = vec!["pushMain".into()];
        assert_eq!(gate(&grant, "inbox.pullRequest.merge"), None);
        assert_eq!(gate(&grant, "inbox.pullRequest.state"), Some(true));
        // Other levels keep today's prompt: only `Some(true)` skips it.
        grant.critical_exclusions.clear();
        for level in ["ask", "watch", "projects"] {
            grant.permission_level = level.into();
            for action in gates {
                assert_ne!(gate(&grant, action), Some(true), "{level} {action}");
            }
        }
    }

    #[test]
    fn corrupt_native_grants_fail_closed() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE assistant_consent(environment TEXT PRIMARY KEY, revision INTEGER, grant_json TEXT); INSERT INTO assistant_consent VALUES('host', 1, '{broken');").unwrap();
        assert!(read(&db, "host").is_err());
        assert!(read(&db, "other").unwrap().is_none());
    }

    #[test]
    fn sqlite_revisions_reject_negative_mismatched_and_unsafe_integer_values() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE assistant_consent(environment TEXT PRIMARY KEY, revision INTEGER, grant_json TEXT);").unwrap();
        for (stored, serialized) in [
            (-1_i64, 1_u64),
            (0, 0),
            (2, 1),
            (9_007_199_254_740_992, 9_007_199_254_740_992),
        ] {
            let grant = json!({"revision":serialized,"environmentId":"host","permissionLevel":"everything","projectIds":[],"criticalExclusions":[],"issuer":"issuer","principal":"principal"});
            db.execute(
                "INSERT OR REPLACE INTO assistant_consent VALUES('host',?1,?2)",
                params![stored, grant.to_string()],
            )
            .unwrap();
            assert!(read(&db, "host").is_err());
        }
        let maximum = 9_007_199_254_740_991_i64;
        let grant = json!({"revision":maximum,"environmentId":"host","permissionLevel":"watch","projectIds":[],"criticalExclusions":[],"issuer":"issuer","principal":"principal"});
        db.execute(
            "INSERT OR REPLACE INTO assistant_consent VALUES('host',?1,?2)",
            params![maximum, grant.to_string()],
        )
        .unwrap();
        assert_eq!(read(&db, "host").unwrap().unwrap().revision, maximum as u64);
    }
}
