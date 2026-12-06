//! Manual reviewed SSH runbooks in `ssh-runbooks.json` (definitions, run records, review
//! intents and the durable run-id claim ledger).
//! Definitions contain the explicitly saved script; run records contain metadata only.
use crate::{
    json_store,
    native_window_lifecycle::admit_window_buffers,
    ssh_execution::{
        self, ClaimResult, ExecutionLimits, ResolvedTarget, RunPersistence, RunStatus,
        RunbookSnapshot, TargetState,
    },
    ssh_group_defaults::RemoteShellKind,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use tauri::{AppHandle, Emitter, State};

/// Renderer-visible event emitted after every durable change.
const CHANGED: &str = "bycoda:automations-changed";
const LEDGER_FILE: &str = "ssh-runbooks.json";
const MAX_RUNBOOKS: usize = 256;

fn now_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}
fn validate_id(value: &str, label: &str) -> Result<(), String> {
    if value.is_empty()
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    {
        return Err(format!("Invalid {label} id"));
    }
    Ok(())
}

/// Everything this module persists. `runbooks` holds definition values, `runs` holds run and
/// review-intent records, `claims` holds `"{automation_id}\u{1f}{event_key}"` ledger entries.
#[derive(Default, Serialize, Deserialize)]
struct Ledger {
    #[serde(default)]
    runbooks: BTreeMap<String, Value>,
    #[serde(default)]
    runs: BTreeMap<String, Value>,
    #[serde(default)]
    claims: BTreeSet<String>,
}
/// Serializes read-modify-write of the ledger file inside this process.
static FILE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
fn lock() -> std::sync::MutexGuard<'static, ()> {
    FILE_LOCK
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}
fn load(path: &Path) -> Result<Ledger, String> {
    Ok(json_store::read::<Ledger>(path)?.unwrap_or_default())
}
/// Loads the ledger, applies `change` and writes the file only when `change` succeeds, so a
/// failed change leaves no partial state.
fn with_ledger<T>(
    path: &Path,
    change: impl FnOnce(&mut Ledger) -> Result<T, String>,
) -> Result<T, String> {
    let _guard = lock();
    let mut ledger = load(path)?;
    let result = change(&mut ledger)?;
    json_store::write(path, &ledger)?;
    Ok(result)
}
fn read_ledger<T>(
    path: &Path,
    read: impl FnOnce(&Ledger) -> Result<T, String>,
) -> Result<T, String> {
    let _guard = lock();
    read(&load(path)?)
}
fn ledger_path(app: &AppHandle) -> Result<PathBuf, String> {
    json_store::state_path(app, LEDGER_FILE)
}
fn claim_key(automation_id: &str, event_key: &str) -> String {
    format!("{automation_id}\u{1f}{event_key}")
}
/// Run-id claims are global: no runbook may reuse an identifier another one claimed.
fn run_claimed(ledger: &Ledger, event_key: &str) -> bool {
    ledger.claims.iter().any(|claim| {
        claim
            .split_once('\u{1f}')
            .is_some_and(|(_, key)| key == event_key)
    })
}
fn is_listed_runbook(value: &Value) -> bool {
    value.get("executor").and_then(Value::as_str) == Some("ssh")
        && value.get("sshRunbookDeleted").and_then(Value::as_bool) != Some(true)
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Triggers {
    #[serde(default)]
    pub startup_server_ids: Vec<String>,
    pub interval_minutes: Option<u32>,
    pub next_run_at: Option<i64>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct SshRunbook {
    #[serde(default)]
    pub triggers: Option<Triggers>,
    pub revision: u64,
    pub script: String,
    pub shell: RemoteShellKind,
    pub target_ids: Vec<String>,
    pub limits: ExecutionLimits,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Profile {
    #[serde(default)]
    pub triggers: Option<Triggers>,
    pub id: String,
    pub name: String,
    pub revision: u64,
    pub script: String,
    pub shell: RemoteShellKind,
    pub target_ids: Vec<String>,
    pub limits: ExecutionLimits,
}
impl Profile {
    fn metadata(&self) -> SshRunbook {
        SshRunbook {
            triggers: self.triggers.clone(),
            revision: self.revision,
            script: self.script.clone(),
            shell: self.shell,
            target_ids: self.target_ids.clone(),
            limits: self.limits,
        }
    }
    fn snapshot(&self) -> RunbookSnapshot {
        RunbookSnapshot {
            automation_id: self.id.clone(),
            revision: self.revision,
            script: self.script.clone(),
            shell: self.shell,
        }
    }
}
fn validate(profile: &Profile) -> Result<(), String> {
    validate_id(&profile.id, "runbook")?;
    if profile.id.len() > 200
        || profile.name.trim().is_empty()
        || profile.name.len() > 200
        || profile.name.chars().any(char::is_control)
        || profile.revision > i64::MAX as u64
        || profile.script.trim().is_empty()
        || profile.script.len() > 64 * 1024
        || profile
            .script
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
        || profile.script.contains("-----BEGIN")
        || profile.script.contains("-----END")
        || !(1..=16).contains(&profile.target_ids.len())
        || !(1..=4).contains(&profile.limits.concurrency)
        || !(1..=86_400).contains(&profile.limits.timeout_seconds)
    {
        return Err("Invalid SSH runbook name, script, targets or limits".into());
    }
    let mut ids = std::collections::HashSet::new();
    for id in &profile.target_ids {
        validate_id(id, "server")?;
        if id.len() > 200 || !ids.insert(id) {
            return Err("Choose unique canonical server identifiers".into());
        }
    }
    if let Some(triggers) = &profile.triggers {
        let unique: std::collections::HashSet<_> = triggers.startup_server_ids.iter().collect();
        if unique.len() != triggers.startup_server_ids.len()
            || unique.iter().any(|id| !ids.contains(id))
            || triggers
                .interval_minutes
                .is_some_and(|minutes| !(1..=525600).contains(&minutes))
        {
            return Err("Invalid SSH startup association or schedule interval".into());
        }
    }
    Ok(())
}
fn definition(ledger: &Ledger, id: &str) -> Option<Value> {
    ledger.runbooks.get(id).cloned()
}
fn profile_from(value: &Value) -> Result<Profile, String> {
    if value.get("sshRunbookDeleted").and_then(Value::as_bool) == Some(true) {
        return Err("Runbook was deleted; create a new runbook identifier".into());
    }
    if value.get("executor").and_then(Value::as_str) != Some("ssh") {
        return Err("This automation is not an SSH runbook".into());
    }
    let metadata: SshRunbook = serde_json::from_value(
        value
            .get("sshRunbook")
            .cloned()
            .ok_or("Missing SSH runbook definition")?,
    )
    .map_err(|_| "Invalid SSH runbook definition")?;
    let profile = Profile {
        triggers: metadata.triggers,
        id: value
            .get("id")
            .and_then(Value::as_str)
            .ok_or("Missing runbook ID")?
            .into(),
        name: value
            .get("name")
            .and_then(Value::as_str)
            .ok_or("Missing runbook name")?
            .into(),
        revision: metadata.revision,
        script: metadata.script,
        shell: metadata.shell,
        target_ids: metadata.target_ids,
        limits: metadata.limits,
    };
    validate(&profile)?;
    if profile.revision == 0 {
        return Err("Invalid saved runbook revision".into());
    }
    Ok(profile)
}
fn get(ledger: &Ledger, id: &str) -> Result<Profile, String> {
    let value = definition(ledger, id).ok_or("Runbook no longer exists")?;
    let profile = profile_from(&value)?;
    if profile.id != id {
        return Err("Saved runbook identity is inconsistent".into());
    }
    Ok(profile)
}
fn save(ledger: &mut Ledger, profile: &Profile, expected: Option<u64>) -> Result<Profile, String> {
    validate(profile)?;
    if profile.revision != expected.unwrap_or(0)
        || expected == Some(0)
        || profile.revision >= i64::MAX as u64
    {
        return Err("Runbook changed; reload before saving".into());
    }
    let old = definition(ledger, &profile.id);
    if let Some(value) = &old {
        let current = profile_from(value)?;
        if Some(current.revision) != expected {
            return Err("Runbook changed; reload before saving".into());
        }
    } else if expected.is_some() {
        return Err("Runbook no longer exists".into());
    }
    if old.is_none() && ledger.runbooks.len() >= MAX_RUNBOOKS {
        return Err("Runbook changed; reload before saving".into());
    }
    let now = now_millis();
    let mut value=old.unwrap_or_else(||json!({"id":profile.id,"name":"","prompt":"","harness":"","model":"","modelSettings":{},"cwd":"","workspaceMode":"current","worktreeCwd":"","sessionFolderId":"","reuseSession":false,"runtimeMode":"supervised","triggerKind":"time","triggerEvent":"","scheduleKind":"daily","minute":0,"time":"09:00","dayOfWeek":1,"triggers":[],"missedRunGraceMinutes":0,"maxRunMinutes":0,"maxRunsPerDay":0,"enabled":false,"nextRunAt":0,"createdAt":now,"updatedAt":now}));
    let mut saved = profile.clone();
    saved.name = saved.name.trim().into();
    saved.revision += 1;
    if let Some(triggers) = &mut saved.triggers {
        let old_triggers = value
            .get("sshRunbook")
            .and_then(|v| v.get("triggers"))
            .cloned()
            .and_then(|v| serde_json::from_value::<Triggers>(v).ok());
        triggers.next_run_at = triggers.interval_minutes.map(|minutes| {
            old_triggers
                .as_ref()
                .filter(|old| old.interval_minutes == Some(minutes))
                .and_then(|old| old.next_run_at)
                .unwrap_or_else(|| now.saturating_add(i64::from(minutes) * 60_000))
        });
    }
    value["name"] = json!(saved.name);
    value["executor"] = json!("ssh");
    value["sshRunbook"] = serde_json::to_value(saved.metadata()).map_err(|_| "Invalid runbook")?;
    value["enabled"] = json!(false);
    value["nextRunAt"] = json!(0);
    value["triggers"] = json!([]);
    value["updatedAt"] = json!(now);
    ledger.runbooks.insert(saved.id.clone(), value);
    Ok(saved)
}
fn ensure_not_active(ledger: &Ledger, id: &str) -> Result<(), String> {
    let active = ledger.runs.values().any(|run| {
        run.get("automationId").and_then(Value::as_str) == Some(id)
            && run.get("executor").and_then(Value::as_str) == Some("ssh")
            && matches!(
                run.get("status").and_then(Value::as_str),
                Some("pending" | "running")
            )
    });
    if active {
        Err(
            "Cancel active SSH executions and wait for them to finish before deleting this runbook"
                .into(),
        )
    } else {
        Ok(())
    }
}
fn remove(ledger: &mut Ledger, id: &str, expected: u64) -> Result<(), String> {
    validate_id(id, "runbook")?;
    if expected == 0 || expected > i64::MAX as u64 {
        return Err("Invalid runbook revision".into());
    }
    // Runs claimed by an earlier process (quit or crash) can never finish and
    // nothing else looks them up again, so settle them before the active check.
    let dead: Vec<String> = ledger
        .runs
        .iter()
        .filter(|(run_id, run)| {
            run.get("automationId").and_then(Value::as_str) == Some(id)
                && run.get("executor").and_then(Value::as_str) == Some("ssh")
                && matches!(
                    run.get("status").and_then(Value::as_str),
                    Some("pending" | "running")
                )
                && claimed_before_process(ledger, run_id)
        })
        .map(|(run_id, _)| run_id.clone())
        .collect();
    for run_id in &dead {
        recover_run(ledger, run_id)?;
    }
    ensure_not_active(ledger, id)?;
    // Keep the owner of durable run-ID claims while removing its script.
    // Hidden identity tombstones cannot be reopened or recreated as runbooks.
    let stale = || "Runbook changed; reload before deleting".to_string();
    let value = ledger.runbooks.get_mut(id).ok_or_else(stale)?;
    if value.get("executor").and_then(Value::as_str) != Some("ssh")
        || value
            .pointer("/sshRunbook/revision")
            .and_then(Value::as_u64)
            != Some(expected)
    {
        return Err(stale());
    }
    let object = value.as_object_mut().ok_or_else(stale)?;
    object.remove("sshRunbook");
    object.insert("sshRunbookDeleted".into(), json!(true));
    object.insert("name".into(), json!(""));
    object.insert("enabled".into(), json!(false));
    object.insert("triggers".into(), json!([]));
    object.insert("nextRunAt".into(), json!(0));
    Ok(())
}
fn decode_run(value: &Value) -> Result<RunStatus, String> {
    if value.get("executor").and_then(Value::as_str) != Some("ssh") {
        return Err("Run identifier belongs to another executor".into());
    }
    let status: RunStatus = serde_json::from_value(
        value
            .get("sshExecution")
            .cloned()
            .ok_or("Missing SSH run metadata")?,
    )
    .map_err(|_| "Invalid SSH run metadata")?;
    if status.run_id != value["id"].as_str().unwrap_or("")
        || status.automation_id != value["automationId"].as_str().unwrap_or("")
    {
        return Err("SSH run identity is inconsistent".into());
    }
    Ok(status)
}
fn read_run(ledger: &Ledger, id: &str) -> Result<Option<RunStatus>, String> {
    let found = ledger.runs.get(id).map(decode_run).transpose()?;
    if found.as_ref().is_some_and(|status| status.run_id != id) {
        return Err("Execution belongs to another native window or run".into());
    }
    Ok(found)
}
fn summary(status: &RunStatus) -> &'static str {
    if !status.finished() {
        "running"
    } else if status.targets.iter().any(|t| {
        t.state == TargetState::Unknown
            || t.state == TargetState::Failed
            || (t.state == TargetState::Exited && t.exit_code != Some(0))
    }) {
        "failed"
    } else if status
        .targets
        .iter()
        .any(|t| t.state == TargetState::Cancelled)
    {
        "cancelled"
    } else {
        "succeeded"
    }
}
fn claim(ledger: &mut Ledger, status: &RunStatus) -> Result<ClaimResult, String> {
    if let Some(existing) = read_run(ledger, &status.run_id)? {
        return Ok(ClaimResult::Existing(existing));
    }
    let book = get(ledger, &status.automation_id)?;
    if book.revision != status.revision
        || book.target_ids
            != status
                .targets
                .iter()
                .map(|t| t.server_id.clone())
                .collect::<Vec<_>>()
    {
        return Err("Runbook changed; request a fresh review".into());
    }
    let now = claim_stamp();
    let event_key = format!("ssh-run:{}", status.run_id);
    if run_claimed(ledger, &event_key) {
        return Err("Run identifier was already claimed; history is no longer available and execution will not be replayed".into());
    }
    ledger
        .claims
        .insert(claim_key(&status.automation_id, &event_key));
    let value = json!({"id":status.run_id,"automationId":status.automation_id,"trigger":"manual","scheduledFor":now,"createdAt":now,"startedAt":now,"status":"running","executor":"ssh","sshExecution":status});
    ledger.runs.insert(status.run_id.clone(), value);
    Ok(ClaimResult::Claimed)
}
fn abandon_missing(
    ledger: &mut Ledger,
    owner: &str,
    run_id: &str,
    automation_id: &str,
    revision: u64,
) -> Result<(), String> {
    use sha2::{Digest, Sha256};
    let valid = |id: &str| {
        !id.is_empty()
            && id.len() <= 200
            && id
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"-_:/.".contains(&byte))
    };
    if !valid(run_id)
        || !valid(automation_id)
        || owner.is_empty()
        || owner.len() > 200
        || revision == 0
        || revision > i64::MAX as u64
    {
        return Err("Invalid missing execution identity".into());
    }
    let value = definition(ledger, automation_id).ok_or("Runbook no longer exists")?;
    if value.get("executor").and_then(Value::as_str) != Some("ssh") {
        return Err("This automation is not an SSH runbook".into());
    }
    if ledger.runs.contains_key(run_id) {
        return Err(
            "Execution already exists; refresh its status before taking another action".into(),
        );
    }
    let event_key = format!("ssh-run:{run_id}");
    let identity = serde_json::to_vec(&(owner, run_id, automation_id, revision))
        .map_err(|_| "Invalid missing execution identity")?;
    let marker = claim_key(
        automation_id,
        &format!("ssh-abandoned:{:x}", Sha256::digest(identity)),
    );
    if run_claimed(ledger, &event_key) {
        return if ledger.claims.contains(&marker) {
            Ok(())
        } else {
            Err(
                "Run identifier was already claimed; its execution cannot be abandoned as missing"
                    .into(),
            )
        };
    }
    ledger.claims.insert(claim_key(automation_id, &event_key));
    ledger.claims.insert(marker);
    Ok(())
}
fn update(ledger: &mut Ledger, status: &RunStatus) -> Result<(), String> {
    let value = ledger
        .runs
        .get_mut(&status.run_id)
        .ok_or("SSH run metadata no longer exists")?;
    let old = decode_run(value)?;
    if old.owner != status.owner
        || old.digest != status.digest
        || old.automation_id != status.automation_id
        || old.revision != status.revision
    {
        return Err("SSH run identity changed".into());
    }
    value["sshExecution"] = serde_json::to_value(status).map_err(|_| "Invalid run metadata")?;
    value["status"] = json!(summary(status));
    if status.finished() {
        value["completedAt"] = json!(now_millis());
    }
    Ok(())
}
static PROCESS_EPOCH: OnceLock<i64> = OnceLock::new();
/// Claims stamped no earlier than this process's epoch, so a live run never looks pre-restart.
fn claim_stamp() -> i64 {
    now_millis().max(*PROCESS_EPOCH.get_or_init(now_millis))
}
/// Only a run claimed by an earlier process can be dead; this process's own runs stay live.
fn claimed_before_process(ledger: &Ledger, id: &str) -> bool {
    ledger
        .runs
        .get(id)
        .and_then(|run| run.get("createdAt"))
        .and_then(Value::as_i64)
        .is_some_and(|created| created < *PROCESS_EPOCH.get_or_init(now_millis))
}
fn recover_run(ledger: &mut Ledger, id: &str) -> Result<(), String> {
    if let Some(mut status) = read_run(ledger, id)? {
        for target in &mut status.targets {
            if matches!(target.state, TargetState::Queued | TargetState::Running) {
                target.state = TargetState::Unknown;
                target.exit_code = None;
                target.reason = Some("interrupted_after_restart".into());
            }
        }
        update(ledger, &status)?;
    }
    Ok(())
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Intent {
    pub id: String,
    pub automation_id: String,
    pub revision: u64,
    pub trigger: String,
    pub server_id: Option<String>,
    pub created_at: i64,
    pub status: String,
}
fn read_intent(ledger: &Ledger, id: &str) -> Result<Intent, String> {
    let value = ledger
        .runs
        .get(id)
        .ok_or("SSH review intent no longer exists")?;
    serde_json::from_value(
        value
            .get("sshIntent")
            .cloned()
            .ok_or("Not an SSH review intent")?,
    )
    .map_err(|_| "Invalid SSH review intent".into())
}
fn validate_intent(ledger: &Ledger, id: &str, profile: &Profile) -> Result<Intent, String> {
    let intent = read_intent(ledger, id)?;
    if intent.status != "pendingReview"
        || intent.automation_id != profile.id
        || intent.revision != profile.revision
    {
        return Err("SSH review intent changed; dismiss it and request a fresh review".into());
    }
    Ok(intent)
}
fn write_intent(ledger: &mut Ledger, intent: &Intent, insert: bool) -> Result<(), String> {
    let value = json!({"id":intent.id,"automationId":intent.automation_id,"createdAt":intent.created_at,
        "trigger":intent.trigger,"scheduledFor":intent.created_at,"executor":"ssh",
        "status":if intent.status == "pendingReview" {"awaiting_review"} else {"cancelled"},"sshIntent":intent});
    if insert == ledger.runs.contains_key(&intent.id) {
        return Err("Invalid SSH review intent".into());
    }
    ledger.runs.insert(intent.id.clone(), value);
    Ok(())
}
fn create_intent(
    ledger: &mut Ledger,
    profile: &Profile,
    trigger: &str,
    server_id: Option<String>,
    now: i64,
) -> Result<Intent, String> {
    let wanted_server = server_id.as_deref().unwrap_or("");
    let existing = ledger
        .runs
        .iter()
        .find(|(_, run)| {
            let intent = run.get("sshIntent");
            let field = |name: &str| intent.and_then(|i| i.get(name));
            run.get("automationId").and_then(Value::as_str) == Some(profile.id.as_str())
                && field("status").and_then(Value::as_str) == Some("pendingReview")
                && field("revision").and_then(Value::as_u64) == Some(profile.revision)
                && field("trigger").and_then(Value::as_str) == Some(trigger)
                && field("serverId").and_then(Value::as_str).unwrap_or("") == wanted_server
        })
        .map(|(id, _)| id.clone());
    if let Some(id) = existing {
        return read_intent(ledger, &id);
    }
    let intent = Intent {
        id: uuid::Uuid::new_v4().to_string(),
        automation_id: profile.id.clone(),
        revision: profile.revision,
        trigger: trigger.into(),
        server_id,
        created_at: now,
        status: "pendingReview".into(),
    };
    write_intent(ledger, &intent, true)?;
    Ok(intent)
}
fn pending_intents(ledger: &mut Ledger, now: i64) -> Result<Vec<Intent>, String> {
    let profiles = ledger
        .runbooks
        .values()
        .filter(|value| is_listed_runbook(value))
        .take(MAX_RUNBOOKS)
        .map(profile_from)
        .collect::<Result<Vec<_>, String>>()?;
    for profile in profiles {
        if let Some(triggers) = &profile.triggers {
            if let (Some(minutes), Some(due)) = (triggers.interval_minutes, triggers.next_run_at) {
                if due <= now {
                    create_intent(ledger, &profile, "scheduled", None, now)?;
                    let next = now.saturating_add(i64::from(minutes) * 60_000);
                    if let Some(value) = ledger.runbooks.get_mut(&profile.id) {
                        let current = value
                            .pointer("/sshRunbook/revision")
                            .and_then(Value::as_u64);
                        if current == Some(profile.revision) {
                            if let Some(slot) = value.pointer_mut("/sshRunbook/triggers/nextRunAt")
                            {
                                *slot = json!(next);
                            }
                        }
                    }
                }
            }
        }
    }
    let mut pending: Vec<(i64, &String)> = ledger
        .runs
        .iter()
        .filter(|(_, run)| {
            run.pointer("/sshIntent/status").and_then(Value::as_str) == Some("pendingReview")
        })
        .map(|(id, run)| {
            (
                run.get("createdAt").and_then(Value::as_i64).unwrap_or(0),
                id,
            )
        })
        .collect();
    pending.sort_by_key(|entry| std::cmp::Reverse(entry.0));
    pending.truncate(MAX_RUNBOOKS);
    pending
        .into_iter()
        .map(|(_, id)| read_intent(ledger, id))
        .collect()
}

struct DesktopPersistence {
    app: AppHandle,
    path: PathBuf,
    intent_id: Option<String>,
}
fn claim_with_intent(
    ledger: &mut Ledger,
    status: &RunStatus,
    intent_id: Option<&str>,
) -> Result<ClaimResult, String> {
    let mut intent = intent_id
        .map(|id| {
            let profile = get(ledger, &status.automation_id)?;
            validate_intent(ledger, id, &profile)
        })
        .transpose()?;
    let result = claim(ledger, status)?;
    if matches!(result, ClaimResult::Claimed) {
        if let Some(intent) = &mut intent {
            intent.status = "consumed".into();
            write_intent(ledger, intent, false)?;
        }
    }
    Ok(result)
}
impl RunPersistence for DesktopPersistence {
    fn claim(&self, status: &RunStatus) -> Result<ClaimResult, String> {
        let result = with_ledger(&self.path, |ledger| {
            claim_with_intent(ledger, status, self.intent_id.as_deref())
        })?;
        let _ = self.app.emit(CHANGED, ());
        Ok(result)
    }
    fn update(&self, status: &RunStatus) -> Result<(), String> {
        with_ledger(&self.path, |ledger| update(ledger, status))?;
        let _ = self.app.emit(CHANGED, ());
        Ok(())
    }
    fn load(&self, owner: &str, id: &str) -> Result<Option<RunStatus>, String> {
        load_run_with(&self.path, owner, id)
    }
}
fn load_run_with(path: &Path, owner: &str, id: &str) -> Result<Option<RunStatus>, String> {
    let (found, dead) = read_ledger(path, |ledger| {
        let found = read_run(ledger, id)?;
        if found.as_ref().is_some_and(|s| s.owner != owner) {
            return Err("Execution belongs to another native window".into());
        }
        let dead =
            found.as_ref().is_some_and(|s| !s.finished()) && claimed_before_process(ledger, id);
        Ok((found, dead))
    })?;
    if dead {
        return with_ledger(path, |ledger| {
            recover_run(ledger, id)?;
            read_run(ledger, id)
        });
    }
    Ok(found)
}
fn persistence(app: &AppHandle) -> Result<Arc<dyn RunPersistence>, String> {
    Ok(Arc::new(DesktopPersistence {
        app: app.clone(),
        path: ledger_path(app)?,
        intent_id: None,
    }))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TargetPreview {
    server_id: String,
    endpoint: crate::ssh_security::SshEndpoint,
    configuration: Option<crate::ssh_security::RuntimeConfiguration>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Preview {
    review: ssh_execution::ExecutionReview,
    profile: Profile,
    targets: Vec<TargetPreview>,
}
fn resolve(
    app: &AppHandle,
    id: &str,
    revision: u64,
) -> Result<(Profile, Vec<ResolvedTarget>), String> {
    validate_id(id, "runbook")?;
    // Release the ledger lock before taking the canonical connection store: never invert
    // the store -> ledger order used by group resolution.
    let path = ledger_path(app)?;
    let profile = read_ledger(&path, |ledger| get(ledger, id))?;
    if profile.revision != revision {
        return Err("Runbook changed; reload before reviewing or starting".into());
    }
    let targets = profile
        .target_ids
        .iter()
        .map(|id| {
            Ok(ResolvedTarget {
                server_id: id.clone(),
                proxy_grant: None,
                endpoint: crate::server_inventory::resolve_ssh_endpoint(app, id)?,
            })
        })
        .collect::<Result<Vec<_>, String>>()?;
    Ok((profile, targets))
}
#[tauri::command(async)]
pub(crate) fn ssh_runbooks_list(app: AppHandle) -> Result<Vec<Profile>, String> {
    let path = ledger_path(&app)?;
    read_ledger(&path, |ledger| {
        let mut values: Vec<&Value> = ledger
            .runbooks
            .values()
            .filter(|value| is_listed_runbook(value))
            .collect();
        // Stable sort over id-ordered values: updatedAt descending, then id.
        values.sort_by_key(|value| {
            std::cmp::Reverse(value.get("updatedAt").and_then(Value::as_i64).unwrap_or(0))
        });
        if values.len() > MAX_RUNBOOKS {
            return Err("Too many SSH runbooks".into());
        }
        values.into_iter().map(profile_from).collect()
    })
}
#[tauri::command(async)]
pub(crate) fn ssh_runbook_save(
    app: AppHandle,
    profile: Profile,
    expected_revision: Option<u64>,
) -> Result<Profile, String> {
    let path = ledger_path(&app)?;
    ssh_runbook_save_with(&path, profile, expected_revision, || {
        let _ = app.emit(CHANGED, ());
    })
}

fn ssh_runbook_save_with(
    path: &Path,
    profile: Profile,
    expected_revision: Option<u64>,
    notify: impl FnOnce(),
) -> Result<Profile, String> {
    let saved = with_ledger(path, |ledger| save(ledger, &profile, expected_revision))?;
    notify();
    Ok(saved)
}
#[tauri::command(async)]
pub(crate) fn ssh_runbook_remove(
    app: AppHandle,
    id: String,
    expected_revision: u64,
) -> Result<(), String> {
    let path = ledger_path(&app)?;
    ssh_runbook_remove_with(&path, id, expected_revision, || {
        let _ = app.emit(CHANGED, ());
    })
}

fn ssh_runbook_remove_with(
    path: &Path,
    id: String,
    expected_revision: u64,
    notify: impl FnOnce(),
) -> Result<(), String> {
    with_ledger(path, |ledger| remove(ledger, &id, expected_revision))?;
    notify();
    Ok(())
}
#[tauri::command(async)]
pub(crate) fn ssh_runbook_preview(
    app: AppHandle,
    window: tauri::Window,
    reviews: State<'_, ssh_execution::SshExecutionReviews>,
    automation_id: String,
    expected_revision: u64,
    intent_id: Option<String>,
) -> Result<Preview, String> {
    let owner_lease = crate::ssh_window_lifecycle::capture(window.label())?;
    let (profile, targets) = resolve(&app, &automation_id, expected_revision)?;
    if let Some(id) = intent_id.as_deref() {
        let path = ledger_path(&app)?;
        read_ledger(&path, |ledger| validate_intent(ledger, id, &profile))?;
    }
    let review = owner_lease.with_live(|| {
        reviews.preview(
            window.label(),
            &profile.snapshot(),
            &targets,
            profile.limits,
        )
    })?;
    let targets = targets
        .into_iter()
        .map(|target| TargetPreview {
            server_id: target.server_id,
            configuration: target.endpoint.runtime_configuration.as_deref().cloned(),
            endpoint: target.endpoint,
        })
        .collect();
    Ok(Preview {
        review,
        profile,
        targets,
    })
}
#[tauri::command(async)]
pub(crate) fn ssh_runbook_start(
    app: AppHandle,
    window: tauri::Window,
    reviews: State<'_, ssh_execution::SshExecutionReviews>,
    executions: State<'_, Arc<ssh_execution::SshExecutions>>,
    credentials: State<'_, crate::ssh_http_proxy_credentials::HttpProxyCredentials>,
    automation_id: String,
    expected_revision: u64,
    review_id: String,
    run_id: String,
    intent_id: Option<String>,
    proxy_approvals: Option<Vec<ProxyApproval>>,
) -> Result<RunStatus, String> {
    let mut admission = Some(admit_window_buffers(&window)?);
    let result = (|| {
        let owner_lease = crate::ssh_window_lifecycle::capture(window.label())?;
        validate_id(&run_id, "run")?;
        let path = ledger_path(&app)?;
        let (profile, mut targets) = resolve(&app, &automation_id, expected_revision)?;
        // Duplicate durable requests return metadata without consuming credentials again.
        let review_digest = ssh_execution::digest(&profile.snapshot(), &targets, profile.limits)?;
        if let Some(status) = existing_run(
            executions.inner().as_ref(),
            window.label(),
            &run_id,
            persistence(&app)?.as_ref(),
        )? {
            if status.automation_id != automation_id
                || status.revision != expected_revision
                || status.digest != review_digest
            {
                return Err("Run identifier belongs to another execution".into());
            }
            return Ok(status);
        }
        let mut seen = std::collections::HashSet::new();
        for approval in proxy_approvals.unwrap_or_default() {
            if !seen.insert(approval.server_id.clone()) {
                return Err("Duplicate target proxy approval".into());
            }
            let target = targets
                .iter_mut()
                .find(|t| t.server_id == approval.server_id)
                .ok_or("Unknown proxy approval target")?;
            let operation = crate::ssh_http_proxy_credentials::ProxyOperation::Runbook {
                run_id: run_id.clone(),
                automation_id: automation_id.clone(),
                revision: expected_revision,
                review_digest: review_digest.clone(),
                server_id: target.server_id.clone(),
            };
            target.proxy_grant = Some(Arc::new(credentials.consume(
                window.label(),
                &approval.ticket_id,
                Some(&target.server_id),
                &target.endpoint,
                &operation,
            )?));
        }
        if let Some(id) = intent_id.as_deref() {
            read_ledger(&path, |ledger| validate_intent(ledger, id, &profile))?;
        }
        owner_lease.with_live(|| {
            executions.inner().start(
                &reviews,
                window.label(),
                &review_id,
                run_id,
                profile.snapshot(),
                targets,
                profile.limits,
                Arc::new(DesktopPersistence {
                    app: app.clone(),
                    path,
                    intent_id,
                }),
                admission
                    .take()
                    .ok_or("SSH persistence admission already transferred")?,
            )
        })
    })();
    match admission {
        Some(admission) => admission.finish(result),
        None => result, // The accepted engine owns the original admission through its workers.
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ProxyApproval {
    server_id: String,
    ticket_id: String,
}

#[tauri::command(async)]
pub(crate) fn ssh_runbook_pending_intents(app: AppHandle) -> Result<Vec<Intent>, String> {
    let path = ledger_path(&app)?;
    ssh_runbook_pending_intents_with(&path, now_millis)
}

fn ssh_runbook_pending_intents_with(
    path: &Path,
    now: impl FnOnce() -> i64,
) -> Result<Vec<Intent>, String> {
    with_ledger(path, |ledger| pending_intents(ledger, now()))
}
#[tauri::command(async)]
pub(crate) fn ssh_runbook_trigger_intent(
    app: AppHandle,
    automation_id: String,
    expected_revision: u64,
    server_id: String,
) -> Result<Intent, String> {
    let path = ledger_path(&app)?;
    ssh_runbook_trigger_intent_with(&path, automation_id, expected_revision, server_id, || {
        let _ = app.emit(CHANGED, ());
    })
}

fn ssh_runbook_trigger_intent_with(
    path: &Path,
    automation_id: String,
    expected_revision: u64,
    server_id: String,
    notify: impl FnOnce(),
) -> Result<Intent, String> {
    let intent = with_ledger(path, |ledger| {
        let profile = get(ledger, &automation_id)?;
        if profile.revision != expected_revision
            || !profile
                .triggers
                .as_ref()
                .is_some_and(|t| t.startup_server_ids.contains(&server_id))
        {
            return Err("Startup association changed; reload before requesting review".into());
        }
        create_intent(ledger, &profile, "startup", Some(server_id), now_millis())
    })?;
    notify();
    Ok(intent)
}
#[tauri::command(async)]
pub(crate) fn ssh_runbook_dismiss_intent(app: AppHandle, intent_id: String) -> Result<(), String> {
    let path = ledger_path(&app)?;
    ssh_runbook_dismiss_intent_with(&path, intent_id, || {
        let _ = app.emit(CHANGED, ());
    })
}

fn ssh_runbook_dismiss_intent_with(
    path: &Path,
    intent_id: String,
    notify: impl FnOnce(),
) -> Result<(), String> {
    with_ledger(path, |ledger| {
        let mut intent = read_intent(ledger, &intent_id)?;
        if intent.status != "pendingReview" {
            return Err("Review intent is no longer pending".into());
        }
        intent.status = "dismissed".into();
        write_intent(ledger, &intent, false)
    })?;
    notify();
    Ok(())
}
// Only a successful missing durable lookup can continue a fresh start. Errors
// preserve the original unknown/foreign-owner result before credentials are consumed.
fn existing_run(
    executions: &ssh_execution::SshExecutions,
    owner: &str,
    run_id: &str,
    persistence: &dyn RunPersistence,
) -> Result<Option<RunStatus>, String> {
    match executions.cached_status(owner, run_id)? {
        Some(status) => Ok(Some(status)),
        None => load_existing_run(persistence, owner, run_id),
    }
}

fn load_existing_run(
    persistence: &dyn RunPersistence,
    owner: &str,
    run_id: &str,
) -> Result<Option<RunStatus>, String> {
    let found = persistence.load(owner, run_id)?;
    if found
        .as_ref()
        .is_some_and(|status| status.owner != owner || status.run_id != run_id)
    {
        return Err("Execution belongs to another native window or run".into());
    }
    Ok(found)
}

fn status_with(
    executions: &ssh_execution::SshExecutions,
    owner: &str,
    run_id: &str,
    persistence: &dyn RunPersistence,
    admit: impl FnOnce() -> Result<crate::native_window_lifecycle::NativeWriteAdmission, String>,
) -> Result<RunStatus, String> {
    validate_id(run_id, "run")?;
    if let Some(status) = executions.cached_status(owner, run_id)? {
        return Ok(status); // Pure original-run control remains usable while admission is closed.
    }
    let admission = admit()?;
    admission.finish(
        load_existing_run(persistence, owner, run_id)
            .and_then(|found| found.ok_or_else(|| "Execution not found".into())),
    )
}

#[tauri::command(async)]
pub(crate) fn ssh_runbook_status(
    app: AppHandle,
    window: tauri::Window,
    executions: State<'_, Arc<ssh_execution::SshExecutions>>,
    run_id: String,
) -> Result<RunStatus, String> {
    let store = persistence(&app)?;
    status_with(
        executions.inner().as_ref(),
        window.label(),
        &run_id,
        store.as_ref(),
        || admit_window_buffers(&window),
    )
}
#[tauri::command(async)]
pub(crate) fn ssh_runbook_cancel(
    window: tauri::Window,
    executions: State<'_, Arc<ssh_execution::SshExecutions>>,
    run_id: String,
    server_id: Option<String>,
) -> Result<(), String> {
    validate_id(&run_id, "run")?;
    executions.cancel(window.label(), &run_id, server_id.as_deref())
}

#[tauri::command(async)]
pub(crate) fn ssh_runbook_abandon_missing(
    app: AppHandle,
    window: tauri::Window,
    run_id: String,
    automation_id: String,
    revision: u64,
) -> Result<(), String> {
    let path = ledger_path(&app)?;
    let lease = crate::ssh_window_lifecycle::capture(window.label())?;
    lease.with_live(|| {
        ssh_runbook_abandon_missing_with(
            &path,
            window.label(),
            &run_id,
            &automation_id,
            revision,
            || {
                let _ = app.emit(CHANGED, ());
            },
        )
    })
}

fn ssh_runbook_abandon_missing_with(
    path: &Path,
    owner: &str,
    run_id: &str,
    automation_id: &str,
    revision: u64,
    notify: impl FnOnce(),
) -> Result<(), String> {
    with_ledger(path, |ledger| {
        abandon_missing(ledger, owner, run_id, automation_id, revision)
    })?;
    notify();
    Ok(())
}

#[cfg(test)]
mod tests;
