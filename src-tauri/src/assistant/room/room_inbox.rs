//! Finite native Room Inbox owner. Credentials remain in their native owners.
use crate::jira::board::mobile_board;
use crate::remote::{NativeServiceChannel, NativeServiceReply};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

struct Discovery {
    environment: String,
    thread: String,
    provider: &'static str,
    project: String,
    cwd: String,
    owner: Arc<crate::control::receipts::WindowIssuer>,
    jira: Option<Arc<crate::jira::room_inbox::RoomJiraAccount>>,
    github: HashMap<String, Arc<crate::github_review::RoomGithubAccount>>,
    records: Vec<Value>,
    scope: Value,
    privacy: Option<Value>,
    board: bool,
    expires: Instant,
}
fn discoveries() -> &'static Mutex<HashMap<String, Discovery>> {
    static DATA: OnceLock<Mutex<HashMap<String, Discovery>>> = OnceLock::new();
    DATA.get_or_init(|| Mutex::new(HashMap::new()))
}
fn listed_record<'a>(records: &'a [Value], item: &Value, global: bool) -> Option<&'a Value> {
    let mut matches = records.iter().filter(|record| {
        ["provider", "kind", "number", "repo", "id", "identifier"]
            .iter()
            .all(|key| record[*key] == item[*key])
            && (global || record["projectPath"] == item["projectPath"])
    });
    let record = matches.next()?;
    matches.next().is_none().then_some(record)
}

const GLOBAL_PROJECT_LIMIT: usize = 8;
const GLOBAL_SCAN_BUDGET: Duration = Duration::from_secs(15);
const GLOBAL_ITEM_LIMIT: usize = 120;

fn visible_paths(scope: &Value) -> Vec<&str> {
    let mut paths = scope["visibleProjects"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|project| field(project, "cwd", 4096).ok())
        .collect::<Vec<_>>();
    paths.sort_unstable();
    paths.dedup();
    paths
}

fn ensure_visible_project(scope: &Value, cwd: &str) -> Result<(), String> {
    if !super::privacy_scope_capture::visible_projects_include(scope, cwd) {
        return Err("Room Inbox project unavailable or private".into());
    }
    Ok(())
}

fn discovery_project<'a>(scope: &Value, record: &'a Value) -> Result<&'a str, String> {
    let cwd = field(record, "projectPath", 4096)?;
    ensure_visible_project(scope, cwd)?;
    Ok(cwd)
}

fn save_discovery(proof: String, discovery: Discovery) -> Result<(), String> {
    let mut vault = discoveries()
        .lock()
        .map_err(|_| "Room Inbox discovery unavailable")?;
    vault.retain(|_, value| value.expires > Instant::now());
    if vault.len() >= 64 {
        return Err("Room Inbox discovery capacity unavailable".into());
    }
    vault.insert(proof, discovery);
    Ok(())
}

impl Discovery {
    fn verify(
        &self,
        environment: &str,
        thread: &str,
        project: &str,
        cwd: &str,
        owner: &Arc<crate::control::receipts::WindowIssuer>,
        privacy: &Value,
    ) -> Result<(), String> {
        if self.environment != environment
            || self.thread != thread
            || self.project != project
            || self.cwd != cwd
            || !Arc::ptr_eq(&self.owner, owner)
        {
            return Err("Room Inbox discovery source changed".into());
        }
        if self.privacy.as_ref().is_some_and(|p| p != privacy) {
            return Err("Room Inbox project visibility changed; list again".into());
        }
        Ok(())
    }
}

fn field<'a>(value: &'a Value, name: &str, max: usize) -> Result<&'a str, String> {
    value[name]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= max && !s.contains('\0'))
        .ok_or_else(|| format!("Invalid Room Inbox {name}"))
}

fn parse_operation(input: &Value, cwd: &str) -> Result<(String, String, Value), String> {
    let object = input
        .as_object()
        .filter(|v| {
            (v.len() == 3 || v.len() == 4)
                && v.contains_key("requestId")
                && v.contains_key("provider")
                && v.contains_key("operation")
                && v.keys().all(|key| {
                    ["requestId", "provider", "operation", "accountProof"].contains(&key.as_str())
                })
        })
        .ok_or("Invalid Room Inbox operation")?;
    let id = field(input, "requestId", 200)?.to_owned();
    let provider = field(input, "provider", 20)?;
    let op = &object["operation"];
    let action = field(op, "action", 32)?;
    if !matches!(
        (provider, action),
        ("all", "providers")
            | (
                "jira",
                "list"
                    | "details"
                    | "thread"
                    | "comment"
                    | "source-check"
                    | "jira-boards"
                    | "jira-board-read"
                    | "jira-issue-transitions"
                    | "jira-board-transition"
                    | "jira-board-move"
            )
            | (
                "github",
                "list"
                    | "details"
                    | "thread"
                    | "comment"
                    | "review-context"
                    | "review"
                    | "pr-action"
                    | "source-check"
            )
    ) {
        return Err("Room Inbox operation is unavailable".into());
    }
    if action == "providers" {
        if object.contains_key("accountProof") || op.as_object().is_none_or(|v| v.len() != 1) {
            return Err("Invalid Room Inbox connection read".into());
        }
    } else if action.starts_with("jira-") {
        // Board snapshots, not discovery receipts, pin these to the native account.
        if object.contains_key("accountProof") || op["cwd"].as_str() != Some(cwd) {
            return Err("Room Inbox source project changed".into());
        }
    } else if action == "list" {
        if object.contains_key("accountProof")
            || op["projects"].as_array().is_none_or(|projects| {
                if cwd.is_empty() {
                    !projects.is_empty()
                } else {
                    projects.len() != 1 || projects[0]["path"].as_str() != Some(cwd)
                }
            })
        {
            return Err("Room Inbox source project changed".into());
        }
    } else if action == "source-check" {
        if op.as_object().is_none_or(|v| v.len() != 2) || op["cwd"].as_str() != Some(cwd) {
            return Err("Room Inbox source project changed".into());
        }
    } else if op["cwd"].as_str() != Some(cwd)
        || op["item"]["projectPath"].as_str() != Some(cwd)
        || op["item"]["provider"].as_str() != Some(provider)
    {
        return Err("Room Inbox source project or provider changed".into());
    }
    if action == "comment" && op.get("inReplyTo").is_some() {
        return Err("Room threaded replies are unavailable".into());
    }
    if action == "comment"
        && op["body"].as_str().is_none_or(|s| {
            s.trim().is_empty() || s.contains('\0') || s.encode_utf16().count() > 30000
        })
    {
        return Err("Invalid Room Inbox comment".into());
    }
    Ok((id, provider.to_owned(), op.clone()))
}

pub(super) fn execute(
    app: &AppHandle,
    request: &Value,
    channel: &Arc<NativeServiceChannel>,
    taken: &NativeServiceReply,
) -> Result<Value, String> {
    let environment = field(request, "environmentId", 200)?;
    let thread = field(request, "threadId", 200)?;
    let global = request.get("projectId").is_none() && request.get("targetProjectCwd").is_none();
    let (project, cwd) = if global {
        ("", "")
    } else {
        (
            field(request, "projectId", 200)?,
            field(request, "targetProjectCwd", 4096)?,
        )
    };
    let relay = field(request, "id", 200)?;
    let deadline = request["deadline"]
        .as_u64()
        .ok_or("Room Inbox deadline required")?;
    let (request_id, provider, operation) = parse_operation(&request["input"], cwd)?;
    let action = field(&operation, "action", 32)?;
    let writes = matches!(action, "comment" | "review" | "pr-action");
    let (window_label, owner) =
        crate::control::validate_assistant_source(app, thread, environment)?;
    let window = app
        .get_webview_window(&window_label)
        .ok_or("Room Inbox window unavailable")?;
    let _permit = super::privacy_scope_capture::begin_effect()?;
    let scope = crate::control::privacy_scope_admission_pinned(app, &window, &owner)?;
    let projection = crate::privacy_projection::scope_projection_metadata(app, &owner, &scope)?;
    let paths = visible_paths(&scope);
    if !global {
        ensure_visible_project(&scope, cwd)?;
    }
    let check = || -> Result<(), String> {
        taken.check()?;
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(|_| "Clock unavailable")?
            .as_millis() as u64;
        if !channel.is_current() || channel.environment_id() != environment || deadline <= now {
            return Err("Room Inbox authority expired".into());
        }
        let authorized = channel.project(
            "conversation.desktop.authorize",
            json!({"id":relay,"action":"inbox.room.execute"}),
            |v| {
                Ok(v.as_object().is_some_and(|o| {
                    o.len() == 1 && o.get("authorized") == Some(&Value::Bool(true))
                }))
            },
        )?;
        let (current, current_owner) =
            crate::control::validate_assistant_source(app, thread, environment)?;
        if !authorized
            || current != window_label
            || !Arc::ptr_eq(&owner, &current_owner)
            || !owner.is_live()
        {
            return Err("Room Inbox source changed".into());
        }
        let current_scope = crate::control::privacy_scope_admission_pinned(app, &window, &owner)?;
        if current_scope != scope
            || crate::privacy_projection::scope_projection_metadata(app, &owner, &current_scope)?
                != projection
        {
            return Err("Room Inbox privacy scope changed".into());
        }
        taken.check()
    };
    check()?;
    let capture_scope = || -> Result<Value, String> {
        let value = crate::control::assistant_ui_request_pinned(
            app,
            thread,
            environment,
            "inbox.room.scope",
            json!({}),
            (!global).then_some(project),
            (!global).then_some(cwd),
            relay,
            deadline,
            channel,
            taken,
        )?;
        let object = value
            .as_object()
            .filter(|o| {
                o.len() == 3
                    && o.contains_key("projectIds")
                    && o.contains_key("revision")
                    && o.contains_key("allowedBoardIds")
            })
            .ok_or("Invalid Room Inbox visibility scope")?;
        if object["allowedBoardIds"].as_array().is_none_or(|ids| {
            ids.len() > 500 || ids.iter().any(|id| id.as_u64().is_none_or(|id| id == 0))
        }) {
            return Err("Invalid Room Inbox board scope".into());
        }
        let revision = object["revision"]
            .as_str()
            .filter(|s| !s.is_empty() && s.len() <= 20000)
            .ok_or("Invalid Room Inbox visibility revision")?;
        let _ = revision;
        if !object["projectIds"].is_null()
            && object["projectIds"].as_array().is_none_or(|ids| {
                ids.len() > 1000
                    || ids.iter().any(|id| {
                        id.as_str()
                            .is_none_or(|s| s.is_empty() || !s.bytes().all(|b| b.is_ascii_digit()))
                    })
            })
        {
            return Err("Invalid Room Inbox project scope".into());
        }
        Ok(value)
    };
    let capture_revision = || -> Result<String, String> {
        let value = crate::control::assistant_ui_request_pinned(
            app,
            thread,
            environment,
            "inbox.room.scope",
            json!({"revisionOnly":true}),
            (!global).then_some(project),
            (!global).then_some(cwd),
            relay,
            deadline,
            channel,
            taken,
        )?;
        value
            .as_object()
            .filter(|object| object.len() == 1)
            .and_then(|object| object.get("revision"))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty() && s.len() <= 20000)
            .map(str::to_owned)
            .ok_or("Invalid Room Inbox visibility revision".into())
    };
    let verify_discovery =
        |source: &Discovery| source.verify(environment, thread, project, cwd, &owner, &scope);
    if provider == "github" && action == "list" {
        let query = &operation["query"];
        let state = query["state"]
            .as_str()
            .filter(|s| matches!(*s, "open" | "all"))
            .ok_or("Invalid GitHub state")?;
        let assigned = query["assignedToMe"]
            .as_bool()
            .ok_or("Invalid GitHub assignee filter")?;
        let search = query["search"]
            .as_str()
            .filter(|s| s.len() <= 500)
            .ok_or("Invalid GitHub search")?;
        let kinds = match query.get("githubKinds") {
            None => vec!["issue".to_string(), "pr".to_string()],
            Some(value) => value
                .as_array()
                .filter(|values| values.len() <= 2)
                .ok_or("Invalid GitHub kinds")?
                .iter()
                .map(|value| {
                    value
                        .as_str()
                        .filter(|kind| matches!(*kind, "issue" | "pr"))
                        .map(str::to_owned)
                        .ok_or("Invalid GitHub kinds".to_string())
                })
                .collect::<Result<Vec<_>, _>>()?,
        };
        let candidates = if global {
            paths.as_slice()
        } else {
            std::slice::from_ref(&cwd)
        };
        let scan_deadline = Instant::now() + GLOBAL_SCAN_BUDGET;
        let read_deadline = global.then_some(scan_deadline);
        let mut records = Vec::new();
        let mut accounts = HashMap::new();
        let mut errors = serde_json::Map::new();
        let mut pinned_account = None;
        for path in candidates.iter().take(GLOBAL_PROJECT_LIMIT).copied() {
            check()?;
            if global && Instant::now() >= scan_deadline {
                break;
            }
            let read = (|| {
                let account = if let Some(account) = &pinned_account {
                    Arc::clone(account)
                } else {
                    Arc::new(crate::github_review::RoomGithubAccount::capture(
                        path,
                        read_deadline,
                    )?)
                };
                let guard = || {
                    check()?;
                    if global && Instant::now() >= scan_deadline {
                        return Err("GitHub Inbox scan time limit reached".into());
                    }
                    account.current_until(path, read_deadline)?;
                    check()
                };
                let items =
                    account.list(path, state, assigned, search, &kinds, read_deadline, guard)?;
                guard()?;
                Ok::<_, String>((account, items))
            })();
            match read {
                Ok((account, items)) => {
                    pinned_account = Some(account.clone());
                    accounts.insert(path.to_owned(), account);
                    for item in items {
                        // Multiple visible checkouts may point at the same repository.
                        if !global || listed_record(&records, &item, true).is_none() {
                            records.push(item);
                        }
                    }
                }
                Err(_) if global => {
                    check()?;
                    let reason = if Instant::now() >= scan_deadline {
                        "GitHub Inbox scan time limit reached"
                    } else {
                        "GitHub Inbox unavailable for this project"
                    };
                    errors.insert(path.into(), json!(reason));
                }
                Err(error) => return Err(error),
            }
        }
        check()?;
        if global {
            if let Some(account) = &pinned_account {
                // Leave a short, separate budget for a final credential check after a partial scan.
                account.current_until(cwd, Some(Instant::now() + Duration::from_secs(5)))?;
                check()?;
            }
            records.sort_by(|left, right| {
                right["updatedAt"].as_str().cmp(&left["updatedAt"].as_str())
            });
        }
        let omitted_items = if global {
            records.len().saturating_sub(GLOBAL_ITEM_LIMIT)
        } else {
            0
        };
        records.truncate(records.len() - omitted_items);
        let coverage = json!({
            "visibleProjects": candidates.len(),
            "readProjects": accounts.len(),
            "failedProjects": errors.len(),
            "omittedProjects": candidates.len() - accounts.len() - errors.len(),
            "omittedItems": omitted_items,
            "partial": candidates.is_empty() || accounts.len() != candidates.len() || omitted_items > 0,
        });
        let proof = uuid::Uuid::new_v4().to_string();
        save_discovery(
            proof.clone(),
            Discovery {
                environment: environment.into(),
                thread: thread.into(),
                provider: "github",
                project: project.into(),
                cwd: cwd.into(),
                owner: owner.clone(),
                jira: None,
                github: accounts,
                records: records.clone(),
                scope: Value::Null,
                privacy: global.then(|| scope.clone()),
                board: false,
                expires: Instant::now() + Duration::from_secs(600),
            },
        )?;
        let mut result =
            json!({"accountProof":proof,"items":records,"errors":errors,"limited":true});
        if global {
            result["coverage"] = coverage;
        }
        return Ok(result);
    }
    if provider == "jira" && action == "list" {
        // Desktop Jira discovery queries the saved account and Jira project filters once.
        // A visible workspace project anchors subsequent Room operations on those records.
        let record_cwd = if global {
            let Some(path) = paths.first() else {
                let proof = uuid::Uuid::new_v4().to_string();
                save_discovery(
                    proof.clone(),
                    Discovery {
                        environment: environment.into(),
                        thread: thread.into(),
                        provider: "jira",
                        project: project.into(),
                        cwd: cwd.into(),
                        owner: owner.clone(),
                        jira: None,
                        github: HashMap::new(),
                        records: Vec::new(),
                        scope: Value::Null,
                        privacy: Some(scope.clone()),
                        board: false,
                        expires: Instant::now() + Duration::from_secs(600),
                    },
                )?;
                return Ok(
                    json!({"accountProof":proof,"items":[],"errors":{"jira":"No visible workspace project"},"limited":true,
                    "coverage":{"visibleProjects":0,"readProjects":0,"partial":true}}),
                );
            };
            *path
        } else {
            cwd
        };
        let query = &operation["query"];
        let state = query["state"]
            .as_str()
            .filter(|s| matches!(*s, "open" | "all"))
            .ok_or("Invalid Jira state")?;
        let assigned = query["assignedToMe"]
            .as_bool()
            .ok_or("Invalid Jira assignee filter")?;
        if query["search"].as_str() != Some("") {
            return Err("Jira search is unavailable for Room discovery".into());
        }
        let account = Arc::new(crate::jira::room_inbox::RoomJiraAccount::capture(app)?);
        let jira_scope = capture_scope()?;
        account.current(app)?;
        let project_ids = match jira_scope["projectIds"].as_array() {
            Some(ids) => ids
                .iter()
                .map(|id| id.as_str().unwrap_or_default().to_owned())
                .collect::<Vec<_>>(),
            None => vec![],
        };
        let (site, email) = account.display();
        let standing = room_full_access(app, channel, thread, relay, "inbox.jira.read");
        let origin = if global { "Global assistant" } else { cwd };
        let approved = standing || crate::control::owner_approval::ask_room_checked(app, &window, thread, (!global).then_some(cwd), crate::control::owner_approval::Prompt { title: "bycoda — Jira read approval", message: &(format!("Allow this Room to read Jira issues available to {email} on {site} within the current Inbox project visibility?\n\nRoom: {thread}\nHost: {environment}\nSource: {origin}\nFilter: {state}{}", if assigned { ", assigned to me" } else { "" })), confirm: "Allow this read", cancel: "Cancel" }, || { check()?; account.current(app)?; check() });
        check()?;
        account.current(app)?;
        check()?;
        if !approved {
            return Err("Owner declined Jira read".into());
        }
        if standing
            && !crate::assistant_standing_consent::room_gate_approved(
                app,
                channel,
                thread,
                "inbox.jira.read",
            )
        {
            return Err("Native assistant consent changed".into());
        }
        let guard = || {
            check()?;
            account.current(app)?;
            if capture_scope()? != jira_scope {
                return Err("Jira visibility changed".into());
            }
            check()
        };
        let result = if jira_scope["projectIds"]
            .as_array()
            .is_some_and(|ids| ids.is_empty())
        {
            json!([])
        } else {
            account.execute(
                crate::jira::room_inbox::RoomJiraOperation::List {
                    assigned_to_me: assigned,
                    state: state.into(),
                    project_ids,
                    limit: 40,
                },
                guard,
            )?
        };
        guard()?;
        let mut records = result.as_array().ok_or("Invalid Jira list result")?.clone();
        for item in &mut records {
            item["projectPath"] = json!(record_cwd);
        }
        let proof = uuid::Uuid::new_v4().to_string();
        save_discovery(
            proof.clone(),
            Discovery {
                environment: environment.into(),
                thread: thread.into(),
                provider: "jira",
                project: project.into(),
                cwd: cwd.into(),
                owner: owner.clone(),
                jira: Some(account),
                github: HashMap::new(),
                records: records.clone(),
                scope: jira_scope,
                privacy: global.then(|| scope.clone()),
                board: false,
                expires: Instant::now() + Duration::from_secs(600),
            },
        )?;
        return Ok(json!({"accountProof":proof,"items":records,"errors":{},"limited":true}));
    }
    if action == "providers" {
        // Connection state only; account names, sites and tokens stay native.
        let states = [
            (
                "github",
                tauri::async_runtime::block_on(crate::fs::git_github_status()).map(|s| s.connected),
            ),
            (
                "gitlab",
                crate::gitlab::gitlab_status(app.clone()).map(|s| s.connected),
            ),
            (
                "azuredevops",
                crate::azure_devops::azure_devops_status(app.clone()).map(|s| s.connected),
            ),
            (
                "linear",
                crate::linear::linear_status(app.clone()).map(|s| s.connected),
            ),
            (
                "jira",
                crate::jira::jira_status(app.clone()).map(|s| s.connected),
            ),
        ];
        check()?;
        return Ok(Value::Array(
            states
                .into_iter()
                .map(|(provider, state)| match state {
                    Ok(connected) => json!({"provider": provider, "connected": connected}),
                    Err(_) => json!({"provider": provider, "connected": false, "error": "Status unavailable"}),
                })
                .collect(),
        ));
    }
    if action.starts_with("jira-") {
        let prior = if global && operation.get("snapshotId").is_some() {
            let proof = field(&operation, "snapshotId", 100)?;
            let mut vault = discoveries()
                .lock()
                .map_err(|_| "Room Inbox discovery unavailable")?;
            vault.retain(|_, value| value.expires > Instant::now());
            let source = vault
                .get(proof)
                .filter(|entry| entry.board)
                .ok_or("Room Jira board discovery expired; read the board again")?;
            verify_discovery(source)?;
            let target = discovery_project(&scope, &source.records[0])?.to_owned();
            Some((proof, target, source.jira.clone(), source.scope.clone()))
        } else {
            None
        };
        let board_cwd = if !global {
            cwd
        } else if let Some((_, target, _, _)) = &prior {
            target
        } else {
            paths
                .first()
                .copied()
                .ok_or("No visible workspace project for Jira boards")?
        };
        let board_scope = capture_scope()?;
        let board_account = if global {
            if let Some((_, _, account, original_scope)) = &prior {
                if *original_scope != board_scope {
                    return Err("Jira visibility changed; read the board again".into());
                }
                account.clone()
            } else {
                Some(Arc::new(crate::jira::room_inbox::RoomJiraAccount::capture(
                    app,
                )?))
            }
        } else {
            None
        };
        let board_check = || {
            check()?;
            if let Some(account) = &board_account {
                account.current(app)?;
                if capture_revision()?
                    != board_scope["revision"]
                        .as_str()
                        .ok_or("Invalid Room Inbox visibility revision")?
                {
                    return Err("Jira visibility changed; read the board again".into());
                }
                check()?;
            }
            Ok(())
        };
        let result = room_jira_board(
            app,
            &window,
            board_cwd,
            global,
            &operation,
            deadline,
            &board_check,
            &board_scope,
            &capture_scope,
            &|| {
                crate::assistant_standing_consent::room_gate_approved(
                    app,
                    channel,
                    thread,
                    "inbox.jira.board",
                )
            },
            || {
                crate::control::workspace_effect_receipts::begin(
                    app,
                    relay,
                    environment,
                    thread,
                    project,
                    board_cwd,
                    "inbox.room.execute",
                    &request["input"],
                )
            },
            relay,
        )?;
        if let Some(account) = board_account {
            let proof = if let Some((proof, _, _, _)) = prior {
                proof.to_owned()
            } else {
                let proof = result["snapshotId"]
                    .as_str()
                    .map(str::to_owned)
                    .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
                save_discovery(
                    proof.clone(),
                    Discovery {
                        environment: environment.into(),
                        thread: thread.into(),
                        provider: "jira",
                        project: project.into(),
                        cwd: cwd.into(),
                        owner: owner.clone(),
                        jira: Some(account),
                        github: HashMap::new(),
                        records: vec![json!({"projectPath":board_cwd})],
                        scope: board_scope,
                        privacy: Some(scope.clone()),
                        board: true,
                        expires: Instant::now() + Duration::from_secs(120),
                    },
                )?;
                proof
            };
            return Ok(json!({"accountProof":proof,"result":result}));
        }
        return Ok(result);
    }
    let mut expected_scope = None;
    let discovery_proof = field(&request["input"], "accountProof", 100)?.to_owned();
    let (jira, github, target, accounts) = {
        let mut vault = discoveries()
            .lock()
            .map_err(|_| "Room Inbox discovery unavailable")?;
        vault.retain(|_, value| value.expires > Instant::now());
        let source = vault
            .get(&discovery_proof)
            .ok_or("Room Inbox discovery expired; list again")?;
        verify_discovery(source)?;
        let target = if action != "source-check" {
            let record = listed_record(&source.records, &operation["item"], global)
                .ok_or("Room Inbox record was not in this discovery")?;
            discovery_project(&scope, record)?.to_owned()
        } else {
            cwd.to_owned()
        };
        if provider == "jira" && !source.scope.is_null() {
            expected_scope = Some(source.scope.clone());
        }
        if provider != source.provider {
            return Err("Room Inbox provider changed".into());
        }
        let github = source.github.get(&target).cloned();
        (source.jira.clone(), github, target, source.github.clone())
    };
    let cwd = target.as_str();
    let account_check = || -> Result<(), String> {
        check()?;
        if !discoveries()
            .lock()
            .map_err(|_| "Room Inbox discovery unavailable")?
            .get(&discovery_proof)
            .is_some_and(|entry| {
                entry.expires > Instant::now() && Arc::ptr_eq(&entry.owner, &owner)
            })
        {
            return Err("Room Inbox discovery expired; list again".into());
        }
        if let Some(scope) = &expected_scope {
            if action == "source-check" {
                if capture_revision()?
                    != scope["revision"]
                        .as_str()
                        .ok_or("Invalid Room Inbox visibility revision")?
                {
                    return Err("Jira visibility changed; list again".into());
                }
            } else if capture_scope()? != *scope {
                return Err("Jira visibility changed; list again".into());
            }
        }
        if let Some(account) = &jira {
            account.current(app)?;
        }
        if action == "source-check" {
            if let Some((path, account)) = accounts.iter().next() {
                account.current(path)?;
            }
        } else if let Some(account) = &github {
            account.current(cwd)?;
        }
        check()
    };
    account_check()?;
    if action == "source-check" {
        return Ok(json!({"current":true}));
    }
    if writes {
        let account = if let Some(account) = &jira {
            let (site, email) = account.display();
            format!("{site} / {email}")
        } else {
            format!(
                "github.com / {}",
                github.as_ref().ok_or("GitHub account unavailable")?.login()
            )
        };
        let message = super::inbox_approval_message(&operation, cwd)?;
        static GATE: Mutex<()> = Mutex::new(());
        let _dialog = GATE.lock().map_err(|_| "Room Inbox approval unavailable")?;
        account_check()?;
        let gate = room_write_gate(&operation);
        let standing = room_full_access(app, channel, thread, relay, gate);
        let origin = if global { "Global assistant" } else { cwd };
        let approved = standing || crate::control::owner_approval::ask_room_checked(app, &window, thread, (!global).then_some(cwd), crate::control::owner_approval::Prompt { title: "bycoda — Inbox operation approval", message: &(format!("{message}\n\nAccount: {account}\nRoom: {thread}\nSource: {origin}\nHost: {environment}\nRequest: {request_id}")), confirm: "Approve this operation", cancel: "Cancel" }, account_check);
        account_check()?;
        if !approved {
            return Err("Owner declined Room Inbox operation".into());
        }
        if standing
            && !crate::assistant_standing_consent::room_gate_approved(app, channel, thread, gate)
        {
            return Err("Native assistant consent changed".into());
        }
        crate::control::workspace_effect_receipts::begin(
            app,
            relay,
            environment,
            thread,
            project,
            cwd,
            "inbox.room.execute",
            &request["input"],
        )?;
    }
    let result = (|| -> Result<Value, String> {
        if let Some(account) = &jira {
            let key = field(&operation["item"], "identifier", 200)?.to_owned();
            let op = match action {
                "details" => crate::jira::room_inbox::RoomJiraOperation::Details { key },
                "thread" => crate::jira::room_inbox::RoomJiraOperation::Thread { key },
                "comment" => crate::jira::room_inbox::RoomJiraOperation::Comment {
                    key,
                    body: field(&operation, "body", 120000)?.to_owned(),
                },
                _ => return Err("Room Inbox operation unavailable".into()),
            };
            account.execute(op, account_check)
        } else {
            let item = &operation["item"];
            let repo = field(item, "repo", 1000)?;
            let kind = field(item, "kind", 10)?;
            let number = item["number"]
                .as_i64()
                .filter(|n| *n > 0)
                .ok_or("Invalid pull request")?;
            if action == "review-context" {
                if kind != "pr" {
                    return Err("GitHub review context requires a pull request".into());
                }
                return github
                    .as_ref()
                    .ok_or("GitHub account unavailable")?
                    .review_context(cwd, repo, number, account_check);
            }
            if action == "pr-action" {
                if kind != "pr" {
                    return Err("GitHub action requires a pull request".into());
                }
                return github
                    .as_ref()
                    .ok_or("GitHub account unavailable")?
                    .pr_action(
                        cwd,
                        repo,
                        number,
                        field(&operation, "prAction", 20)?,
                        operation["expectedHeadOid"].as_str().unwrap_or(""),
                        account_check,
                    );
            }
            if action != "review" {
                let body = if action == "comment" {
                    field(&operation, "body", 120000)?
                } else {
                    ""
                };
                return github.as_ref().ok_or("GitHub account unavailable")?.item(
                    cwd,
                    repo,
                    kind,
                    number,
                    action,
                    body,
                    account_check,
                );
            }
            if kind != "pr" {
                return Err("GitHub review requires a pull request".into());
            }
            let review = serde_json::from_value(json!({"commitId":operation["commitId"],"event":operation["event"],"body":operation["body"],"comments":operation["comments"]})).map_err(|_| "Invalid review")?;
            github
                .as_ref()
                .ok_or("GitHub account unavailable")?
                .review(cwd, repo, number, &review, account_check)
                .map(Value::String)
        }
    })();
    if writes {
        match &result {
            Ok(value) => crate::control::workspace_effect_receipts::complete(
                relay,
                &json!({"ok":true,"result":value}),
            )?,
            Err(_) => crate::control::workspace_effect_receipts::mark_unknown(relay),
        }
    }
    let result = result?;
    check()?;
    Ok(result)
}

/// Standing consent gate names for Room Inbox writes, by what each one sends outward.
fn room_write_gate(operation: &Value) -> &'static str {
    match operation["action"].as_str() {
        Some("comment") => "inbox.comment",
        Some("review") => "inbox.review",
        _ if matches!(
            operation["prAction"].as_str(),
            Some("merge" | "squash" | "rebase")
        ) =>
        {
            "inbox.pullRequest.merge"
        }
        // Unknown PR changes are rejected before any effect; this only names the gate.
        _ => "inbox.pullRequest.state",
    }
}

/// Native Full access skips a Room Inbox prompt and leaves a log line in its place;
/// the operation keeps the same receipt a prompted approval leaves.
fn room_full_access(
    app: &AppHandle,
    channel: &Arc<NativeServiceChannel>,
    thread: &str,
    relay: &str,
    gate: &str,
) -> bool {
    let approved =
        crate::assistant_standing_consent::room_gate_approved(app, channel, thread, gate);
    if approved {
        log::info!("Room Inbox {gate} admitted by native standing consent; relay {relay}");
    }
    approved
}

/// Room filters come from the window's saved Inbox visibility, never the model.
fn room_jira_filters(scope: &Value) -> Result<mobile_board::Filters, String> {
    serde_json::from_value(json!({
        "allowedBoardIds": scope["allowedBoardIds"],
        "projectIds": scope["projectIds"],
    }))
    .map_err(|_| "Invalid Room Jira visibility".into())
}

/// Builds the native board mutation; mobile_board validates keys, anchors and sprints.
fn room_jira_mutation(operation: &Value) -> Result<mobile_board::Mutation, String> {
    let key = field(operation, "key", 200)?;
    let value = if operation["action"] == "jira-board-transition" {
        json!({"action": "transition", "key": key, "transitionId": field(operation, "transitionId", 100)?})
    } else {
        json!({
            "action": "move",
            "key": key,
            "target": field(operation, "target", 20)?,
            "sprintId": operation["sprintId"],
            "beforeKey": operation["beforeKey"],
            "afterKey": operation["afterKey"],
        })
    };
    serde_json::from_value(value).map_err(|_| "Invalid Room Jira board change".into())
}

/// Room Jira board reads and owner-approved changes through the existing native board owner.
#[allow(clippy::too_many_arguments)]
fn room_jira_board(
    app: &AppHandle,
    window: &tauri::WebviewWindow,
    cwd: &str,
    global: bool,
    operation: &Value,
    deadline: u64,
    check: &dyn Fn() -> Result<(), String>,
    scope: &Value,
    capture_scope: &dyn Fn() -> Result<Value, String>,
    full_access: &dyn Fn() -> bool,
    begin_receipt: impl FnOnce() -> Result<(), String>,
    relay: &str,
) -> Result<Value, String> {
    use tauri::async_runtime::block_on;
    let filters = room_jira_filters(scope)?;
    check()?;
    let action = field(operation, "action", 32)?;
    let snapshot = || field(operation, "snapshotId", 100).map(str::to_owned);
    let result = match action {
        "jira-boards" => serde_json::to_value(block_on(mobile_board::jira_mobile_boards(
            app.clone(),
            filters,
        ))?)
        .map_err(|_| "Invalid Jira boards".to_string())?,
        "jira-board-read" => {
            let board_scope = serde_json::from_value(json!({
                "scope": operation["scope"],
                "sprintId": operation["sprintId"],
                "pageToken": operation["pageToken"],
            }))
            .map_err(|_| "Invalid Jira board scope")?;
            block_on(mobile_board::jira_mobile_board_read(
                app.clone(),
                window.clone(),
                cwd.into(),
                filters,
                operation["boardId"]
                    .as_u64()
                    .filter(|id| *id > 0)
                    .ok_or("Invalid Jira board")?,
                board_scope,
            ))?
        }
        "jira-issue-transitions" => {
            serde_json::to_value(block_on(mobile_board::jira_mobile_issue_transitions(
                app.clone(),
                window.clone(),
                cwd.into(),
                filters,
                snapshot()?,
                field(operation, "key", 200)?.into(),
            ))?)
            .map_err(|_| "Invalid Jira transitions".to_string())?
        }
        "jira-board-transition" | "jira-board-move" => {
            let at = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_err(|_| "Clock unavailable")?
                .as_millis() as u64;
            // The native board review accepts at most a two-minute approval window.
            let review_deadline = deadline.min(at + 110_000);
            let standing = full_access();
            let prepared = block_on(mobile_board::jira_board_prepare_reviewed(
                app.clone(),
                window.clone(),
                cwd.into(),
                filters.clone(),
                snapshot()?,
                room_jira_mutation(operation)?,
                review_deadline,
                !standing,
                global,
            ))?;
            let Some(approval) = prepared["approvalId"].as_str().map(str::to_owned) else {
                // Declined or refused before submission: nothing was sent to Jira.
                check()?;
                return Ok(prepared);
            };
            let fresh = capture_scope().and_then(|scope| room_jira_filters(&scope));
            if check().is_err()
                || fresh.as_ref().ok() != Some(&filters)
                || (standing && !full_access())
            {
                mobile_board::jira_mobile_board_discard_approval(window.clone(), approval)?;
                return Ok(json!({
                    "outcome": "not-submitted",
                    "reason": "Room authority or Jira visibility changed after approval. Read the board again.",
                }));
            }
            if standing {
                log::info!("Room Inbox inbox.jira.board admitted by native standing consent; relay {relay}");
            }
            begin_receipt()?;
            let committed = block_on(mobile_board::jira_mobile_board_commit(
                app.clone(),
                window.clone(),
                approval,
                filters,
            ));
            match &committed {
                Ok(value) => crate::control::workspace_effect_receipts::complete(
                    relay,
                    &json!({"ok": true, "result": value}),
                )?,
                Err(_) => crate::control::workspace_effect_receipts::mark_unknown(relay),
            }
            committed?
        }
        _ => return Err("Room Inbox operation unavailable".into()),
    };
    check()?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn writes_name_the_consent_gate_by_what_they_send() {
        for (operation, gate) in [
            (json!({"action":"comment"}), "inbox.comment"),
            (json!({"action":"review"}), "inbox.review"),
            (
                json!({"action":"pr-action","prAction":"merge"}),
                "inbox.pullRequest.merge",
            ),
            (
                json!({"action":"pr-action","prAction":"squash"}),
                "inbox.pullRequest.merge",
            ),
            (
                json!({"action":"pr-action","prAction":"rebase"}),
                "inbox.pullRequest.merge",
            ),
            (
                json!({"action":"pr-action","prAction":"close"}),
                "inbox.pullRequest.state",
            ),
            (
                json!({"action":"pr-action","prAction":"ready"}),
                "inbox.pullRequest.state",
            ),
        ] {
            assert_eq!(room_write_gate(&operation), gate);
        }
    }
    #[test]
    fn finite_target_and_original_project_are_required() {
        let input = json!({"requestId":"r","provider":"jira","operation":{"action":"details","cwd":"/p","item":{"provider":"jira","projectPath":"/p","identifier":"ABC-1"}}});
        assert!(parse_operation(&input, "/p").is_ok());
        assert!(parse_operation(&input, "/other").is_err());
        let mut invalid = input.clone();
        invalid["operation"]["action"] = json!("delete");
        assert!(parse_operation(&invalid, "/p").is_err());
        let mut invalid = input;
        invalid["provider"] = json!("github");
        assert!(parse_operation(&invalid, "/p").is_err());
        let check = json!({"requestId":"r", "provider":"jira", "accountProof":"opaque", "operation":{"action":"source-check", "cwd":"/p"}});
        assert!(parse_operation(&check, "/p").is_ok());
        assert!(parse_operation(&check, "/other").is_err());
    }
    #[test]
    fn connection_and_board_reads_need_no_discovery_but_keep_the_project() {
        let providers =
            json!({"requestId":"r","provider":"all","operation":{"action":"providers"}});
        assert!(parse_operation(&providers, "/p").is_ok());
        let mut invalid = providers.clone();
        invalid["accountProof"] = json!("opaque");
        assert!(parse_operation(&invalid, "/p").is_err());
        let mut invalid = providers;
        invalid["operation"]["cwd"] = json!("/p");
        assert!(parse_operation(&invalid, "/p").is_err());
        let board = json!({"requestId":"r","provider":"jira","operation":{"action":"jira-board-read","cwd":"/p","boardId":7,"scope":"board"}});
        assert!(parse_operation(&board, "/p").is_ok());
        assert!(parse_operation(&board, "/other").is_err());
        let mut invalid = board;
        invalid["provider"] = json!("github");
        assert!(parse_operation(&invalid, "/p").is_err());
    }
    #[test]
    fn board_changes_map_to_the_native_mutation_contract() {
        let transition =
            json!({"action":"jira-board-transition","key":"ENG-1","transitionId":"31"});
        assert!(room_jira_mutation(&transition).is_ok());
        let rank =
            json!({"action":"jira-board-move","key":"ENG-1","target":"rank","beforeKey":"ENG-2"});
        assert!(room_jira_mutation(&rank).is_ok());
        assert!(room_jira_mutation(&json!({"action":"jira-board-move","key":"ENG-1"})).is_err());
        let filters = json!({"allowedBoardIds":[7],"projectIds":null,"revision":"x"});
        assert!(room_jira_filters(&filters).is_ok());
        assert!(room_jira_filters(&json!({"projectIds":null})).is_err());
    }
    #[test]
    fn discovery_matches_full_record_identity() {
        let record = json!({"provider":"jira","kind":"jira","number":4,"repo":"","id":"71","identifier":"ABC-4","projectPath":"/p","title":"Untrusted title"});
        let mut item = record.clone();
        assert!(listed_record(std::slice::from_ref(&record), &item, false).is_some());
        item["identifier"] = json!("ABC-5");
        assert!(listed_record(std::slice::from_ref(&record), &item, false).is_none());
        item["identifier"] = json!("ABC-4");
        item["projectPath"] = json!("/other");
        assert!(listed_record(&[record], &item, false).is_none());
    }

    #[test]
    fn global_scan_takes_only_distinct_visible_projects() {
        let scope = json!({
            "visibleProjects":[{"cwd":"/p"},{"cwd":"/other"},{"cwd":"/p"},{"cwd":""}],
            "hiddenProjects":[{"cwd":"/hidden"}],
            "lockedProjects":[{"cwd":"/locked"}],
        });
        assert_eq!(visible_paths(&scope), ["/other", "/p"]);
        let mut input = json!({"requestId":"r","provider":"github","operation":{"action":"list","projects":[]}});
        assert!(parse_operation(&input, "").is_ok());
        input["operation"]["projects"] = json!([{"path":"/hidden"}]);
        assert!(parse_operation(&input, "").is_err());
    }

    #[test]
    fn global_followups_use_the_record_project_and_reject_revoked_visibility() {
        let records = [
            json!({"provider":"github","kind":"pr","number":4,"repo":"org/repo","projectPath":"/p"}),
        ];
        let mut item = records[0].clone();
        item["projectPath"] = json!("/hidden");
        let record = listed_record(&records, &item, true).unwrap();
        let visible = json!({"visibleProjects":[{"cwd":"/p"}]});
        let changed = json!({"visibleProjects":[{"cwd":"/other"}]});
        assert_eq!(discovery_project(&visible, record).unwrap(), "/p");
        assert!(discovery_project(&changed, record).is_err());
        assert!(discovery_project(&visible, &item).is_err());
        let forged = json!({"requestId":"r","provider":"github","operation":{"action":"details","cwd":"/hidden","item":item}});
        assert!(parse_operation(&forged, "").is_err());
    }

    #[test]
    fn room_inbox_visible_project_matches_windows_path_identity() {
        let scope = json!({
            "visibleProjects": [{"cwd": "C:/Users/me/repo"}]
        });
        assert!(ensure_visible_project(&scope, r"C:\Users\me\repo").is_ok());
        assert!(ensure_visible_project(&scope, r"c:\users\me\repo\").is_ok());
        assert_eq!(
            ensure_visible_project(&scope, r"C:\Users\me\secret").unwrap_err(),
            "Room Inbox project unavailable or private"
        );
        assert_eq!(
            ensure_visible_project(&scope, "").unwrap_err(),
            "Room Inbox project unavailable or private"
        );
        let record = json!({"projectPath": r"C:\Users\me\repo"});
        assert_eq!(
            discovery_project(&scope, &record).unwrap(),
            r"C:\Users\me\repo"
        );
        let mixed = json!({"projectPath": r"c:\users\me\repo\"});
        assert_eq!(
            discovery_project(&scope, &mixed).unwrap(),
            r"c:\users\me\repo\"
        );
        let secret = json!({"projectPath": r"C:\Users\me\secret"});
        assert_eq!(
            discovery_project(&scope, &secret).unwrap_err(),
            "Room Inbox project unavailable or private"
        );
    }
}
