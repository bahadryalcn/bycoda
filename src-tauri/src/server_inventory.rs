//! Canonical personal inventory, using the existing remote-machines store and lock.
use crate::{
    remote,
    ssh_security::{self, SshEndpoint},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerMetadata {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ssh_inheritance: Option<crate::ssh_group_defaults::Inheritance>,
    pub group: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub favorite: bool,
    pub last_used_at: Option<u64>,
    #[serde(default)]
    pub forwards: Vec<ForwardRule>,
    #[serde(default)]
    pub activity: Vec<ServerActivity>,
    /// Index into the 9 tab-group colors (src/features/workspace/model/tabGroups.ts); absent = none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color_index: Option<u8>,
    /// Lowercase `#rrggbb`; wins over `color_index` when present.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom_color: Option<String>,
}

/// Number of entries in TAB_GROUP_COLORS; keep in sync with tabGroups.ts.
const SERVER_COLOR_COUNT: u64 = 9;

/// Every window lists the shared server inventory, so each of them has to refresh.
fn emit_inventory_changed(app: &AppHandle) {
    let _ = app.emit("server-inventory-changed", ());
}

/// Applies one color key of a metadata patch. Returns Ok(false) for keys this helper does
/// not own. A JSON null removes the key so the stored record carries no color at all.
fn apply_color_patch(current: &mut Value, key: &str, value: &Value) -> Result<bool, String> {
    if key != "colorIndex" && key != "customColor" {
        return Ok(false);
    }
    let object = current.as_object_mut().ok_or("Invalid metadata")?;
    if value.is_null() {
        object.remove(key);
        return Ok(true);
    }
    let stored = if key == "colorIndex" {
        let index = value
            .as_u64()
            .filter(|index| *index < SERVER_COLOR_COUNT)
            .ok_or("Invalid server color")?;
        Value::from(index)
    } else {
        let color = value
            .as_str()
            .map(str::to_ascii_lowercase)
            .filter(|color| {
                color.len() == 7
                    && color.starts_with('#')
                    && color[1..].bytes().all(|byte| byte.is_ascii_hexdigit())
            })
            .ok_or("Invalid server color")?;
        Value::from(color)
    };
    object.insert(key.to_string(), stored);
    Ok(true)
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerActivity {
    pub id: String,
    pub at: u64,
    pub kind: String,
    #[serde(default)]
    pub bookmarked: bool,
}

fn append_launch(metadata: &mut ServerMetadata, at: u64) {
    metadata.last_used_at = Some(at);
    metadata.activity.push(ServerActivity {
        id: uuid::Uuid::new_v4().to_string(),
        at,
        kind: "terminal-opened".into(),
        bookmarked: false,
    });
    while metadata.activity.len() > 128 {
        let index = metadata
            .activity
            .iter()
            .position(|event| !event.bookmarked)
            .unwrap_or(0);
        metadata.activity.remove(index);
    }
}

#[tauri::command(async)]
pub fn server_activity_bookmark(
    app: AppHandle,
    state: State<'_, remote::RemoteConnections>,
    id: String,
    event_id: String,
    bookmarked: bool,
) -> Result<(), String> {
    let _guard = state
        .store
        .lock()
        .map_err(|_| "Connection store is locked")?;
    let path = remote::store_path(&app)?;
    let mut records = remote::read_store_values(&path)?;
    let record = records
        .iter_mut()
        .find(|record| record.get("id").and_then(Value::as_str) == Some(&id))
        .ok_or("Server no longer exists")?;
    let mut metadata = project(record)?.metadata;
    if bookmarked
        && metadata
            .activity
            .iter()
            .filter(|event| event.bookmarked && event.id != event_id)
            .count()
            >= 32
    {
        return Err("Keep at most 32 activity bookmarks per server".into());
    }
    metadata
        .activity
        .iter_mut()
        .find(|event| event.id == event_id)
        .ok_or("Activity no longer exists")?
        .bookmarked = bookmarked;
    record["metadata"]["activity"] =
        serde_json::to_value(metadata.activity).map_err(|_| "Invalid metadata")?;
    remote::write_store_values(&path, &records)?;
    emit_inventory_changed(&app);
    Ok(())
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ForwardRule {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    pub local_port: u16,
    pub target_host: String,
    pub target_port: u16,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct SshRecord {
    id: String,
    name: String,
    kind: String,
    ssh_endpoint: SshEndpoint,
    #[serde(default)]
    metadata: ServerMetadata,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerRecord {
    pub id: String,
    pub name: String,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub machine: Option<remote::Machine>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ssh_endpoint: Option<SshEndpoint>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub effective_ssh_endpoint: Option<SshEndpoint>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub configuration_error: Option<String>,
    pub metadata: ServerMetadata,
}

fn parse_ssh_record(record: &Value) -> Result<SshRecord, String> {
    serde_json::from_value(record.clone()).map_err(|_| "Invalid saved SSH record".into())
}

pub(crate) fn project(record: &Value) -> Result<ServerRecord, String> {
    if record.get("kind").and_then(Value::as_str) == Some("ssh") {
        let record = parse_ssh_record(record)?;
        ssh_security::validate_endpoint(&record.ssh_endpoint)?;
        Ok(ServerRecord {
            id: record.id,
            name: record.name,
            kind: "ssh".into(),
            machine: None,
            ssh_endpoint: Some(record.ssh_endpoint),
            effective_ssh_endpoint: None,
            configuration_error: None,
            metadata: record.metadata,
        })
    } else {
        let machine = remote::public_inventory_machine(record)?;
        let metadata = record
            .get("metadata")
            .map(|value| serde_json::from_value(value.clone()))
            .transpose()
            .map_err(|_| "Invalid server metadata")?
            .unwrap_or_default();
        Ok(ServerRecord {
            id: machine.id.clone(),
            name: machine.name.clone(),
            kind: "host".into(),
            machine: Some(machine),
            ssh_endpoint: None,
            effective_ssh_endpoint: None,
            configuration_error: None,
            metadata,
        })
    }
}

fn sanitize_configuration_error(error: &str) -> String {
    let cleaned: String = error
        .chars()
        .filter(|c| !c.is_control())
        .take(240)
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        "Saved SSH group configuration could not be resolved; review inheritance before connecting"
            .into()
    } else {
        trimmed.into()
    }
}

fn project_for_inventory(app: &AppHandle, value: &Value) -> Result<ServerRecord, String> {
    project_for_inventory_with(value, |record| {
        crate::ssh_configuration::resolve_record(app, record)
    })
}

fn project_for_inventory_with(
    value: &Value,
    resolve: impl FnOnce(&Value) -> Result<SshEndpoint, String>,
) -> Result<ServerRecord, String> {
    if value.get("kind").and_then(Value::as_str) == Some("ssh") {
        let ssh = parse_ssh_record(value)?;
        let mut record = ServerRecord {
            id: ssh.id,
            name: ssh.name,
            kind: "ssh".into(),
            machine: None,
            ssh_endpoint: Some(ssh.ssh_endpoint),
            effective_ssh_endpoint: None,
            configuration_error: None,
            metadata: ssh.metadata,
        };
        if let Err(error) = ssh_security::validate_endpoint(record.ssh_endpoint.as_ref().unwrap()) {
            record.configuration_error = Some(sanitize_configuration_error(&error));
            return Ok(record);
        }
        match resolve(value) {
            Ok(effective) => record.effective_ssh_endpoint = Some(effective),
            Err(error) => {
                record.effective_ssh_endpoint = None;
                record.configuration_error = Some(sanitize_configuration_error(&error));
            }
        }
        return Ok(record);
    }
    project(value)
}

fn inventory_list_with(
    records: &[Value],
    resolve: impl Fn(&Value) -> Result<SshEndpoint, String>,
) -> Result<Vec<ServerRecord>, String> {
    records
        .iter()
        .map(|record| project_for_inventory_with(record, &resolve))
        .collect()
}

fn reviewed_inventory_with(
    records: &[Value],
    resolve: impl Fn(&Value) -> Result<SshEndpoint, String>,
) -> Result<(Vec<ServerRecord>, String), String> {
    let revision = inventory_revision(records)?;
    let values = inventory_list_with(records, resolve)?;
    Ok((values, revision))
}

#[tauri::command(async)]
pub fn server_inventory_list(
    app: AppHandle,
    state: State<'_, remote::RemoteConnections>,
) -> Result<Vec<ServerRecord>, String> {
    let _guard = state
        .store
        .lock()
        .map_err(|_| "Connection store is locked")?;
    let records = remote::read_store_values(&remote::store_path(&app)?)?;
    records
        .iter()
        .map(|record| project_for_inventory(&app, record))
        .collect()
}

fn inventory_revision(records: &[Value]) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    static SALT: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    let mut hash = Sha256::new();
    hash.update(
        SALT.get_or_init(|| uuid::Uuid::new_v4().to_string())
            .as_bytes(),
    );
    hash.update(serde_json::to_vec(records).map_err(|_| "Invalid server inventory")?);
    Ok(format!("{:x}", hash.finalize()))
}
pub(crate) fn reviewed_inventory(
    app: &AppHandle,
    state: &remote::RemoteConnections,
) -> Result<(Vec<ServerRecord>, String), String> {
    let _guard = state
        .store
        .lock()
        .map_err(|_| "Connection store is locked")?;
    let records = remote::read_store_values(&remote::store_path(app)?)?;
    reviewed_inventory_with(&records, |record| {
        crate::ssh_configuration::resolve_record(app, record)
    })
}

#[tauri::command(async)]
pub fn server_ssh_save(
    app: AppHandle,
    state: State<'_, remote::RemoteConnections>,
    id: Option<String>,
    name: String,
    endpoint: SshEndpoint,
    import_only: Option<bool>,
) -> Result<ServerRecord, String> {
    server_ssh_save_reviewed(app, state, id, name, endpoint, import_only, None)
}
pub(crate) fn server_ssh_save_reviewed(
    app: AppHandle,
    state: State<'_, remote::RemoteConnections>,
    id: Option<String>,
    name: String,
    endpoint: SshEndpoint,
    import_only: Option<bool>,
    expected: Option<&str>,
) -> Result<ServerRecord, String> {
    let path = remote::store_path(&app)?;
    save_ssh_reviewed_with(
        state.store.as_ref(),
        &path,
        id,
        name,
        endpoint,
        import_only,
        expected,
        |record| crate::ssh_configuration::resolve_record(&app, record),
        remote::write_store_values,
        || {
            emit_inventory_changed(&app);
        },
    )
}

#[allow(clippy::too_many_arguments)]
fn save_ssh_reviewed_with(
    store: &std::sync::Mutex<()>,
    path: &std::path::Path,
    id: Option<String>,
    name: String,
    endpoint: SshEndpoint,
    import_only: Option<bool>,
    expected: Option<&str>,
    resolve: impl Fn(&Value) -> Result<SshEndpoint, String>,
    write: impl FnOnce(&std::path::Path, &[Value]) -> Result<(), String>,
    notify: impl FnOnce(),
) -> Result<ServerRecord, String> {
    ssh_security::validate_endpoint(&endpoint)?;
    if name.trim().is_empty() || name.len() > 200 || name.chars().any(char::is_control) {
        return Err("Enter a valid server name".into());
    }
    let guard = store.lock().map_err(|_| "Connection store is locked")?;
    let mut records = remote::read_store_values(path)?;
    if let Some(expected) = expected {
        if inventory_revision(&records)? != expected {
            return Err("Server inventory changed; review again".into());
        }
    }
    if import_only.unwrap_or(false) {
        for record in records
            .iter()
            .filter(|record| record.get("kind").and_then(Value::as_str) == Some("ssh"))
        {
            let saved = match resolve(record) {
                Ok(saved) => saved,
                Err(_) => match parse_ssh_record(record) {
                    Ok(base) => base.ssh_endpoint,
                    Err(_) => continue,
                },
            };
            if same_endpoint(&saved, &endpoint) {
                return Err(
                    "This SSH endpoint is already saved; edit the existing server instead".into(),
                );
            }
        }
    }
    let preserved_metadata = id
        .as_ref()
        .and_then(|id| {
            records
                .iter()
                .find(|record| record.get("id").and_then(Value::as_str) == Some(id))
        })
        .and_then(|record| record.get("metadata"))
        .cloned();
    let metadata = if let Some(id) = &id {
        let old = records
            .iter()
            .find(|r| r.get("id").and_then(Value::as_str) == Some(id))
            .ok_or("Server no longer exists")?;
        if old.get("kind").and_then(Value::as_str) != Some("ssh") {
            return Err("Host-backed machines must use their existing editor".into());
        }
        parse_ssh_record(old)?.metadata
    } else {
        ServerMetadata::default()
    };
    let identity_changed = id.as_ref().is_some_and(|id| {
        records
            .iter()
            .find(|record| record.get("id").and_then(Value::as_str) == Some(id))
            .and_then(|record| record.pointer("/sshEndpoint/identityFile"))
            .and_then(Value::as_str)
            != endpoint.identity_file.as_deref()
    });
    let record = SshRecord {
        id: id.unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
        name: name.trim().into(),
        kind: "ssh".into(),
        ssh_endpoint: endpoint,
        metadata,
    };
    records.retain(|r| r.get("id").and_then(Value::as_str) != Some(&record.id));
    let mut value = serde_json::to_value(record).map_err(|_| "Could not encode SSH record")?;
    if let Some(metadata) = preserved_metadata {
        value["metadata"] = metadata;
    }
    if identity_changed {
        detach_identity_inheritance(&mut value);
    }
    let mut projected = project(&value)?;
    if projected.ssh_endpoint.is_some() {
        projected.effective_ssh_endpoint = Some(resolve(&value)?);
    }
    records.push(value);
    write(path, &records)?;
    drop(guard);
    notify();
    Ok(projected)
}

/// Change just the authentication reference under the canonical store lock.
/// Never copies a stale endpoint, host token, or another session's metadata.
#[tauri::command(async)]
pub fn server_ssh_identity_set(
    app: AppHandle,
    state: State<'_, remote::RemoteConnections>,
    id: String,
    identity_file: Option<String>,
) -> Result<ServerRecord, String> {
    let _guard = state
        .store
        .lock()
        .map_err(|_| "Connection store is locked")?;
    let path = remote::store_path(&app)?;
    let mut records = remote::read_store_values(&path)?;
    let record = records
        .iter_mut()
        .find(|record| record.get("id").and_then(Value::as_str) == Some(&id))
        .ok_or("Server no longer exists")?;
    let updated = with_identity_file(record, identity_file)?;
    let projected = project_with_effective(&app, &updated)?;
    *record = updated;
    remote::write_store_values(&path, &records)?;
    emit_inventory_changed(&app);
    Ok(projected)
}

fn detach_identity_inheritance(record: &mut Value) {
    if let Some(fields) = record
        .pointer_mut("/metadata/sshInheritance/fields")
        .and_then(Value::as_array_mut)
    {
        fields.retain(|field| field.as_str() != Some("identityFile"));
    }
}

fn with_identity_file(record: &Value, identity_file: Option<String>) -> Result<Value, String> {
    let mut updated = record.clone();
    let projected = project(record)?;
    if projected.kind == "ssh" {
        let mut endpoint = projected.ssh_endpoint.ok_or("Missing SSH endpoint")?;
        endpoint.identity_file = identity_file.clone();
        ssh_security::validate_endpoint(&endpoint)?;
        updated["sshEndpoint"]["identityFile"] =
            serde_json::to_value(identity_file).map_err(|_| "Invalid SSH identity reference")?;
        // Selecting a server key is an explicit override of its inherited key.
        // Keep username, port, environment, and all other group choices intact.
        detach_identity_inheritance(&mut updated);
    } else {
        let mut target = projected
            .machine
            .and_then(|machine| machine.ssh)
            .ok_or("Machine has no SSH connection")?;
        target.identity_file = identity_file.clone();
        ssh_security::validate_endpoint(&host_ssh_endpoint(&target))?;
        updated["ssh"]["identityFile"] =
            serde_json::to_value(identity_file).map_err(|_| "Invalid SSH identity reference")?;
    }
    Ok(updated)
}

/// The editor retains base overrides; consumers comparing destinations use the
/// current effective endpoint. Caller holds the connection-store lock.
fn project_with_effective(app: &AppHandle, value: &Value) -> Result<ServerRecord, String> {
    let mut record = project(value)?;
    if record.ssh_endpoint.is_some() {
        record.effective_ssh_endpoint = Some(crate::ssh_configuration::resolve_record(app, value)?);
    }
    Ok(record)
}

fn same_endpoint(left: &SshEndpoint, right: &SshEndpoint) -> bool {
    left.host.eq_ignore_ascii_case(&right.host)
        && left.user == right.user
        && left.port == right.port
        && left.identity_file == right.identity_file
        && left.certificate_file == right.certificate_file
        && left.jump_policies == right.jump_policies
        && left.http_proxy == right.http_proxy
        && left
            .jump_host
            .iter()
            .chain(left.jump_hosts.iter())
            .eq(right.jump_host.iter().chain(right.jump_hosts.iter()))
}

#[tauri::command(async)]
pub fn server_metadata_update(
    app: AppHandle,
    state: State<'_, remote::RemoteConnections>,
    id: String,
    metadata: Value,
) -> Result<(), String> {
    let patch = metadata.as_object().ok_or("Invalid metadata patch")?;
    if patch.keys().any(|key| {
        ![
            "group",
            "tags",
            "favorite",
            "lastUsedAt",
            "forwards",
            "colorIndex",
            "customColor",
        ]
        .contains(&key.as_str())
    }) {
        return Err("Unknown metadata field".into());
    }
    let _guard = state
        .store
        .lock()
        .map_err(|_| "Connection store is locked")?;
    let path = remote::store_path(&app)?;
    let mut records = remote::read_store_values(&path)?;
    let record = records
        .iter_mut()
        .find(|r| r.get("id").and_then(Value::as_str) == Some(&id))
        .ok_or("Server no longer exists")?;
    project(record)?;
    let mut current = record
        .get("metadata")
        .cloned()
        .unwrap_or_else(|| serde_json::json!({}));
    if !current.is_object() {
        return Err("Invalid metadata".into());
    }
    for (key, value) in patch {
        if !apply_color_patch(&mut current, key, value)? {
            current[key] = value.clone();
        }
    }
    let metadata: ServerMetadata =
        serde_json::from_value(current.clone()).map_err(|_| "Invalid metadata")?;
    if metadata.forwards.len() > 32
        || metadata.forwards.iter().any(|rule| {
            rule.id.is_empty()
                || rule.id.len() > 200
                || rule.name.len() > 200
                || rule.local_port == 0
                || match rule.kind.as_deref() {
                    None | Some("local") => {
                        rule.target_port == 0
                            || rule.target_host.is_empty()
                            || !rule
                                .target_host
                                .chars()
                                .all(|c| c.is_ascii_alphanumeric() || ".-_:[]".contains(c))
                    }
                    Some("dynamic") => !rule.target_host.is_empty() || rule.target_port != 0,
                    Some(_) => true,
                }
        })
    {
        return Err("Invalid forwarding rules".into());
    }
    if metadata.tags.len() > 32
        || metadata
            .tags
            .iter()
            .any(|tag| tag.len() > 80 || tag.chars().any(char::is_control))
        || metadata
            .group
            .as_ref()
            .is_some_and(|group| group.len() > 100 || group.chars().any(char::is_control))
    {
        return Err("Server metadata is too large or invalid".into());
    }
    record["metadata"] = current;
    remote::write_store_values(&path, &records)?;
    drop(_guard);
    emit_inventory_changed(&app);
    Ok(())
}

#[tauri::command(async)]
pub fn server_ssh_remove(
    app: AppHandle,
    state: State<'_, remote::RemoteConnections>,
    id: String,
) -> Result<(), String> {
    server_ssh_remove_reviewed(app, state, id, None)
}
pub(crate) fn server_ssh_remove_reviewed(
    app: AppHandle,
    state: State<'_, remote::RemoteConnections>,
    id: String,
    expected: Option<&str>,
) -> Result<(), String> {
    let path = remote::store_path(&app)?;
    remove_ssh_reviewed_with(
        state.store.as_ref(),
        &path,
        id,
        expected,
        remote::write_store_values,
        || {
            emit_inventory_changed(&app);
        },
    )
}

fn remove_ssh_reviewed_with(
    store: &std::sync::Mutex<()>,
    path: &std::path::Path,
    id: String,
    expected: Option<&str>,
    write: impl FnOnce(&std::path::Path, &[Value]) -> Result<(), String>,
    notify: impl FnOnce(),
) -> Result<(), String> {
    let guard = store.lock().map_err(|_| "Connection store is locked")?;
    let mut records = remote::read_store_values(path)?;
    if let Some(expected) = expected {
        if inventory_revision(&records)? != expected {
            return Err("Server inventory changed; review again".into());
        }
    }
    let record = records
        .iter()
        .find(|r| r.get("id").and_then(Value::as_str) == Some(&id))
        .ok_or("Server no longer exists")?;
    if record.get("kind").and_then(Value::as_str) != Some("ssh") {
        return Err("Use the host connection editor for this machine".into());
    }
    records.retain(|r| r.get("id").and_then(Value::as_str) != Some(&id));
    write(path, &records)?;
    drop(guard);
    notify();
    Ok(())
}

pub(crate) fn resolve_ssh_endpoint(app: &AppHandle, id: &str) -> Result<SshEndpoint, String> {
    resolve_endpoint(app, id, None)
}

pub(crate) fn resolve_reviewed_ssh_endpoint(
    app: &AppHandle,
    id: &str,
    expected: &str,
) -> Result<SshEndpoint, String> {
    resolve_endpoint(app, id, Some(expected))
}

fn resolve_endpoint(
    app: &AppHandle,
    id: &str,
    expected: Option<&str>,
) -> Result<SshEndpoint, String> {
    let target = {
        let state = app.state::<remote::RemoteConnections>();
        let _guard = state
            .store
            .lock()
            .map_err(|_| "Connection store is locked")?;
        let records = remote::read_store_values(&remote::store_path(app)?)?;
        let record = records
            .iter()
            .find(|r| r.get("id").and_then(Value::as_str) == Some(id))
            .ok_or("Server no longer exists")?;
        let projected = project(record)?;
        if projected.ssh_endpoint.is_some() {
            if let Some(expected) = expected {
                return ssh_security::prepare_endpoint(
                    crate::ssh_configuration::resolve_record_reviewed(app, record, expected)?,
                );
            }
            return ssh_security::prepare_endpoint(crate::ssh_configuration::resolve_record(
                app, record,
            )?);
        }
        if expected.is_some() {
            return Err("Reviewed mobile SSH requires a personal SSH connection".into());
        }
        projected
            .machine
            .and_then(|machine| machine.ssh)
            .ok_or("Machine has no SSH connection")?
    };
    // `ssh -G` is an external command (it can run `Match exec`), so it runs after the
    // connection store is released.
    let endpoint = configured_host_ssh_endpoint(&target);
    ssh_security::validate_endpoint(&endpoint)?;
    Ok(endpoint)
}

/// The endpoint for a paired machine's SSH features. They run `ssh -F none`, so an alias or a
/// port and user set only in `~/.ssh/config` are resolved here (as the Host tunnel's ssh does).
pub(crate) fn configured_host_ssh_endpoint(target: &crate::remote_ssh::SshTarget) -> SshEndpoint {
    let endpoint = host_ssh_endpoint(target);
    match crate::remote_ssh::ssh_config_dump(target) {
        Some(dump) => apply_ssh_config(endpoint, target, &dump),
        None => endpoint,
    }
}

/// Takes the real host name, user, port, HostKeyAlias, IdentityFile and ProxyJump from
/// `ssh -G` output unless the saved target states them itself, so the `-F none` features
/// dial, authenticate and check the host key the way the Host tunnel's ssh does.
fn apply_ssh_config(
    mut endpoint: SshEndpoint,
    target: &crate::remote_ssh::SshTarget,
    dump: &str,
) -> SshEndpoint {
    let fields = |name: &'static str| {
        dump.lines()
            .filter_map(move |line| line.strip_prefix(name)?.strip_prefix(' '))
            .map(str::trim)
            .filter(|value| !value.is_empty())
    };
    let field = |name: &'static str| fields(name).next();
    if let Some(host) = field("hostname") {
        endpoint.host = host.to_string();
    }
    if endpoint.user.is_none() {
        endpoint.user = field("user").map(str::to_string);
    }
    if target.port.is_none() {
        if let Some(port) = field("port").and_then(|port| port.parse().ok()) {
            endpoint.port = port;
        }
    }
    // The tunnel files the host key under this name; checking the resolved HostName
    // instead fails verification.
    endpoint.host_key_alias = target.host_key_alias.clone().or_else(|| {
        field("hostkeyalias")
            .filter(|alias| !alias.eq_ignore_ascii_case("none"))
            .map(str::to_string)
    });
    // `ssh -G` lists OpenSSH's default keys when the config names none; `ssh -F none`
    // tries those by itself, so only a configured key is passed on. A key with unexpanded
    // `%` tokens cannot be passed literally and is left to the agent.
    if endpoint.identity_file.is_none() {
        endpoint.identity_file = fields("identityfile")
            .find(|path| !default_identity_file(path) && !path.contains('%'))
            .map(str::to_string);
    }
    if let Some(jumps) = field("proxyjump").filter(|value| !value.eq_ignore_ascii_case("none")) {
        let hops: Vec<String> = jumps.split(',').map(|hop| hop.trim().to_string()).collect();
        // Only plain `[user@]host[:port]` hops; an `ssh://` URI form is left out.
        let probe = SshEndpoint {
            host: "jump-check".into(),
            port: 22,
            jump_hosts: hops.clone(),
            ..Default::default()
        };
        if ssh_security::validate_endpoint(&probe).is_ok() {
            endpoint.jump_hosts = hops;
        }
    }
    endpoint
}

fn default_identity_file(path: &str) -> bool {
    let path = std::path::Path::new(path);
    path.parent()
        .and_then(std::path::Path::file_name)
        .is_some_and(|dir| dir == ".ssh")
        && path
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| {
                [
                    "id_rsa",
                    "id_ecdsa",
                    "id_ecdsa_sk",
                    "id_ed25519",
                    "id_ed25519_sk",
                    "id_xmss",
                    "id_dsa",
                ]
                .contains(&name)
            })
}

pub(crate) fn host_ssh_endpoint(target: &crate::remote_ssh::SshTarget) -> SshEndpoint {
    let (user, host) = target
        .target
        .rsplit_once('@')
        .map(|(user, host)| (Some(user.to_string()), host.to_string()))
        .unwrap_or((None, target.target.clone()));
    SshEndpoint {
        host,
        user,
        port: target.port.unwrap_or(22),
        identity_file: target.identity_file.clone(),
        certificate_file: None,
        jump_host: None,
        jump_hosts: Vec::new(),
        host_key_alias: target.host_key_alias.clone(),
        ..Default::default()
    }
}

pub(crate) fn mark_used(app: &AppHandle, id: &str) -> Result<(), String> {
    let state = app.state::<remote::RemoteConnections>();
    let _guard = state
        .store
        .lock()
        .map_err(|_| "Connection store is locked")?;
    let path = remote::store_path(app)?;
    let mut records = remote::read_store_values(&path)?;
    let record = records
        .iter_mut()
        .find(|r| r.get("id").and_then(Value::as_str) == Some(id))
        .ok_or("Server no longer exists")?;
    let mut metadata = project(record)?.metadata;
    append_launch(
        &mut metadata,
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(|_| "Clock unavailable")?
            .as_millis() as u64,
    );
    record["metadata"]["lastUsedAt"] =
        serde_json::to_value(metadata.last_used_at).map_err(|_| "Invalid metadata")?;
    record["metadata"]["activity"] =
        serde_json::to_value(metadata.activity).map_err(|_| "Invalid metadata")?;
    remote::write_store_values(&path, &records)?;
    emit_inventory_changed(app);
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn inventory_review_revision_tracks_all_store_changes() {
        let before = vec![serde_json::json!({"id":"one","token":"secret","name":"Server"})];
        let revision = super::inventory_revision(&before).unwrap();
        assert_eq!(revision, super::inventory_revision(&before).unwrap());
        let mut changed = before.clone();
        changed[0]["name"] = serde_json::json!("Other");
        assert_ne!(revision, super::inventory_revision(&changed).unwrap());
        assert!(!revision.contains("secret"));
    }
    use super::*;
    use serde_json::json;
    #[test]
    fn saved_identity_survives_disk_roundtrip_and_is_reused_by_every_connection_mode() {
        let record = json!({
            "id":"ssh-saved", "name":"Work", "kind":"ssh",
            "sshEndpoint":{"host":"server.invalid","port":2222,"user":"alice","certificateFile":"C:/keys/certificate.pub","jumpHosts":["jump.invalid"]},
            "metadata":{"tags":["work"],"favorite":true,"futureField":"keep"}
        });
        let updated = with_identity_file(&record, Some("C:/keys/work key".into())).unwrap();
        assert_eq!(updated["metadata"], record["metadata"]);
        assert_eq!(
            updated["sshEndpoint"]["jumpHosts"],
            record["sshEndpoint"]["jumpHosts"]
        );
        let path =
            std::env::temp_dir().join(format!("bycoda-ssh-identity-{}.json", uuid::Uuid::new_v4()));
        remote::write_store_values(&path, &[updated]).unwrap();
        for _ in 0..2 {
            let records = remote::read_store_values(&path).unwrap();
            let endpoint = project(&records[0]).unwrap().ssh_endpoint.unwrap();
            for args in [
                ssh_security::connection_args(&endpoint).unwrap(),
                ssh_security::interactive_args(&endpoint).unwrap(),
            ] {
                assert!(args
                    .windows(2)
                    .any(|pair| pair == ["-i", "C:/keys/work key"]));
                assert!(args.contains(&"IdentitiesOnly=yes".into()));
            }
        }
        assert!(with_identity_file(&record, Some("bad\nreference".into())).is_err());
        assert!(record["sshEndpoint"].get("identityFile").is_none());
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn assigning_a_key_overrides_only_key_inheritance_and_can_be_cleared() {
        let record = json!({
            "id":"ssh-saved", "name":"Work", "kind":"ssh",
            "sshEndpoint":{"host":"server.invalid","port":22},
            "metadata":{"sshInheritance":{"groupId":"group","fields":["user","port","identityFile","certificateFile"],"environment":true}}
        });
        let updated = with_identity_file(&record, Some("C:/keys/work".into())).unwrap();
        assert_eq!(
            updated["metadata"]["sshInheritance"]["fields"],
            json!(["user", "port", "certificateFile"])
        );
        assert_eq!(updated["metadata"]["sshInheritance"]["environment"], true);
        let cleared = with_identity_file(&updated, None).unwrap();
        assert!(project(&cleared)
            .unwrap()
            .ssh_endpoint
            .unwrap()
            .identity_file
            .is_none());
    }

    #[test]
    fn host_key_binding_keeps_pairing_credentials_and_reaches_the_ssh_endpoint() {
        let record = json!({
            "id":"host-saved", "name":"Mac", "endpoint":"ssh://alice@mac.invalid", "environmentId":"env", "token":"fixture-token",
            "ssh":{"target":"alice@mac.invalid","port":2222,"remotePort":3776,"alternate":"alice@alternate.invalid"},
            "metadata":{"tags":["mac"],"futureField":"keep"}
        });
        let updated = with_identity_file(&record, Some("C:/keys/mac".into())).unwrap();
        assert_eq!(updated["token"], record["token"]);
        assert_eq!(updated["metadata"], record["metadata"]);
        assert_eq!(updated["ssh"]["alternate"], record["ssh"]["alternate"]);
        let target = project(&updated).unwrap().machine.unwrap().ssh.unwrap();
        assert_eq!(
            host_ssh_endpoint(&target).identity_file.as_deref(),
            Some("C:/keys/mac")
        );
        assert_eq!(host_ssh_endpoint(&target).user.as_deref(), Some("alice"));
        assert!(with_identity_file(&json!({"id":"local","name":"Local","endpoint":"http://localhost","environmentId":"env","token":"fixture"}), Some("C:/keys/work".into())).is_err());
    }
    #[test]
    fn a_paired_machine_saved_as_an_ssh_config_alias_dials_its_configured_host_user_and_port() {
        let alias = crate::remote_ssh::SshTarget {
            target: "devbox".into(),
            identity_file: None,
            port: None,
            remote_port: 3776,
            alternate: None,
            host_key_alias: None,
        };
        let dump = "user alice\nhostname 10.0.0.5\nport 2222\n";
        let endpoint = apply_ssh_config(host_ssh_endpoint(&alias), &alias, dump);
        assert_eq!(endpoint.host, "10.0.0.5");
        assert_eq!(endpoint.user.as_deref(), Some("alice"));
        assert_eq!(endpoint.port, 2222);
        // What the saved target states itself wins over the config.
        let explicit = crate::remote_ssh::SshTarget {
            target: "bob@devbox".into(),
            port: Some(2200),
            ..alias
        };
        let endpoint = apply_ssh_config(host_ssh_endpoint(&explicit), &explicit, dump);
        assert_eq!(endpoint.user.as_deref(), Some("bob"));
        assert_eq!(endpoint.port, 2200);
        assert_eq!(endpoint.host, "10.0.0.5");
    }
    #[test]
    fn an_ssh_config_alias_keeps_its_host_key_alias_key_and_jump_hosts_under_dash_f_none() {
        let alias = crate::remote_ssh::SshTarget {
            target: "devbox".into(),
            identity_file: None,
            port: None,
            remote_port: 3776,
            alternate: None,
            host_key_alias: None,
        };
        let dump = "hostname 10.0.0.5\nport 22\nhostkeyalias devbox-key\n\
                    identityfile ~/.ssh/id_rsa\nidentityfile ~/.ssh/work_ed25519\n\
                    proxyjump bastion.example,ops@inner.example:2200\n";
        let endpoint = apply_ssh_config(host_ssh_endpoint(&alias), &alias, dump);
        assert_eq!(endpoint.host_key_alias.as_deref(), Some("devbox-key"));
        assert_eq!(
            endpoint.identity_file.as_deref(),
            Some("~/.ssh/work_ed25519")
        );
        assert_eq!(
            endpoint.jump_hosts,
            ["bastion.example", "ops@inner.example:2200"]
        );
        let args = ssh_security::connection_args(&endpoint).unwrap();
        assert!(args
            .windows(2)
            .any(|pair| pair == ["-o", "HostKeyAlias=devbox-key"]));
        assert!(args
            .windows(2)
            .any(|pair| pair[0] == "-i" && pair[1].ends_with("work_ed25519")));
        assert!(args
            .windows(2)
            .any(|pair| pair == ["-J", "bastion.example,ops@inner.example:2200"]));
        // Defaults only, `none`, and saved values add nothing the saved target does not state.
        let plain = "hostname 10.0.0.5\nport 22\nhostkeyalias none\n\
                     identityfile ~/.ssh/id_rsa\nidentityfile ~/.ssh/id_ed25519\nproxyjump none\n";
        let endpoint = apply_ssh_config(host_ssh_endpoint(&alias), &alias, plain);
        assert_eq!(endpoint.host_key_alias, None);
        assert_eq!(endpoint.identity_file, None);
        assert!(endpoint.jump_hosts.is_empty());
        let saved = crate::remote_ssh::SshTarget {
            host_key_alias: Some("saved-key".into()),
            identity_file: Some("C:/keys/saved".into()),
            ..alias.clone()
        };
        let endpoint = apply_ssh_config(host_ssh_endpoint(&saved), &saved, dump);
        assert_eq!(endpoint.host_key_alias.as_deref(), Some("saved-key"));
        assert_eq!(endpoint.identity_file.as_deref(), Some("C:/keys/saved"));
        // A hop ssh -F none cannot take literally is left out rather than breaking the endpoint.
        let uri = "hostname 10.0.0.5\nproxyjump ssh://ops@inner.example:2200\n";
        assert!(apply_ssh_config(host_ssh_endpoint(&alias), &alias, uri)
            .jump_hosts
            .is_empty());
    }
    #[test]
    fn forward_mode_extension_keeps_legacy_records_and_canonical_identity() {
        let record = json!({
            "id":"ssh-existing", "name":"Existing", "kind":"ssh",
            "sshEndpoint":{"host":"example.invalid","port":22},
            "metadata":{"forwards":[
                {"id":"old-rule","name":"Local","localPort":5432,"targetHost":"localhost","targetPort":5432},
                {"id":"socks-rule","name":"Proxy","kind":"dynamic","localPort":1080,"targetHost":"","targetPort":0}
            ]}
        });
        let value = serde_json::to_value(project(&record).unwrap()).unwrap();
        assert_eq!(value["id"], "ssh-existing");
        assert_eq!(value["sshEndpoint"]["host"], "example.invalid");
        assert_eq!(
            value["metadata"]["forwards"][0],
            record["metadata"]["forwards"][0]
        );
        assert_eq!(
            value["metadata"]["forwards"][1],
            record["metadata"]["forwards"][1]
        );
    }
    #[test]
    fn launch_retention_preserves_bookmarks_and_contains_no_terminal_contents() {
        let mut metadata = ServerMetadata::default();
        append_launch(&mut metadata, 1);
        metadata.activity[0].bookmarked = true;
        let bookmarked = metadata.activity[0].id.clone();
        for timestamp in 2..200 {
            append_launch(&mut metadata, timestamp);
        }
        assert_eq!(metadata.activity.len(), 128);
        assert!(metadata
            .activity
            .iter()
            .any(|event| event.id == bookmarked && event.bookmarked));
        assert_eq!(metadata.last_used_at, Some(199));
        assert!(metadata
            .activity
            .iter()
            .all(|event| event.kind == "terminal-opened"));
        let encoded = serde_json::to_value(&metadata.activity).unwrap();
        assert!(encoded
            .as_array()
            .unwrap()
            .iter()
            .all(|event| event.as_object().unwrap().len() == 4));
    }
    #[test]
    fn import_identity_uses_inherited_destination_without_losing_base_overrides() {
        use crate::ssh_group_defaults::{
            self as groups, ConnectionDefaults, GroupDefaults, Inheritance, InheritedField,
        };
        let base = SshEndpoint {
            host: "target.example".into(),
            user: Some("local".into()),
            port: 22,
            ..Default::default()
        };
        let group = GroupDefaults {
            id: "g".into(),
            name: "Group".into(),
            revision: 1,
            defaults: ConnectionDefaults {
                user: Some("deploy".into()),
                port: Some(2222),
                identity_file: None,
                certificate_file: None,
            },
            environment: vec![],
            shell_kind: None,
        };
        let binding = Inheritance {
            group_id: "g".into(),
            fields: vec![InheritedField::User, InheritedField::Port],
            environment: false,
        };
        let effective = groups::resolve(&base, Some(&binding), Some(&group))
            .unwrap()
            .endpoint;
        let imported = SshEndpoint {
            user: Some("deploy".into()),
            port: 2222,
            ..base.clone()
        };
        assert!(same_endpoint(&effective, &imported));
        assert!(!same_endpoint(&effective, &base));
        assert_eq!(base.user.as_deref(), Some("local"));
        assert_eq!(base.port, 22);
    }
    #[test]
    fn import_deduplication_preserves_user_and_identity_scopes() {
        let endpoint = SshEndpoint {
            host: "Server.EXAMPLE".into(),
            user: Some("alice".into()),
            port: 22,
            identity_file: None,
            jump_host: None,
            jump_hosts: Vec::new(),
            certificate_file: None,
            ..Default::default()
        };
        let mut other = endpoint.clone();
        other.host = "server.example".into();
        assert!(same_endpoint(&endpoint, &other));
        other.user = Some("bob".into());
        assert!(!same_endpoint(&endpoint, &other));
        other = endpoint.clone();
        other.identity_file = Some("/different/key".into());
        assert!(!same_endpoint(&endpoint, &other));
        other = endpoint.clone();
        other.port = 2222;
        assert!(!same_endpoint(&endpoint, &other));
    }
    #[test]
    fn ssh_record_has_no_fake_host_environment_or_credential() {
        let record = json!({"id":"ssh-id","name":"Server","kind":"ssh","sshEndpoint":{"host":"example.invalid","port":22},"metadata":{"favorite":true,"tags":[]}});
        let value = serde_json::to_value(project(&record).unwrap()).unwrap();
        assert!(value.get("machine").is_none());
        assert!(value.get("environmentId").is_none());
        assert!(value.get("token").is_none());
        assert_eq!(value["id"], "ssh-id");
    }
    #[test]
    fn server_color_patch_sets_normalizes_and_clears() {
        let mut current = json!({"group":"Work","favorite":true});
        assert!(apply_color_patch(&mut current, "colorIndex", &json!(3)).unwrap());
        assert!(apply_color_patch(&mut current, "customColor", &json!("#AABBCC")).unwrap());
        assert!(!apply_color_patch(&mut current, "favorite", &json!(false)).unwrap());
        assert_eq!(current["colorIndex"], 3);
        assert_eq!(current["customColor"], "#aabbcc");
        assert_eq!(current["group"], "Work");
        let parsed: ServerMetadata = serde_json::from_value(current.clone()).unwrap();
        assert_eq!(parsed.color_index, Some(3));
        assert_eq!(parsed.custom_color.as_deref(), Some("#aabbcc"));
        assert!(apply_color_patch(&mut current, "colorIndex", &json!(0)).unwrap());
        assert_eq!(current["colorIndex"], 0);

        assert!(apply_color_patch(&mut current, "colorIndex", &Value::Null).unwrap());
        assert!(apply_color_patch(&mut current, "customColor", &Value::Null).unwrap());
        assert!(current.get("colorIndex").is_none());
        assert!(current.get("customColor").is_none());
        assert_eq!(current["group"], "Work");
        let cleared: ServerMetadata = serde_json::from_value(current).unwrap();
        assert_eq!(cleared.color_index, None);
        assert_eq!(cleared.custom_color, None);
        let encoded = serde_json::to_value(&cleared).unwrap();
        assert!(encoded.get("colorIndex").is_none());
        assert!(encoded.get("customColor").is_none());
    }

    #[test]
    fn server_color_patch_rejects_invalid_values() {
        let mut current = json!({});
        for index in [json!(9), json!(-1), json!("3"), json!(1.5), json!(true)] {
            assert!(apply_color_patch(&mut current, "colorIndex", &index).is_err());
        }
        for color in [
            json!("#abc"),
            json!("#aabbccdd"),
            json!("aabbcc"),
            json!("#gggggg"),
            json!("#aabbc "),
            json!(16777215),
        ] {
            assert!(apply_color_patch(&mut current, "customColor", &color).is_err());
        }
        assert_eq!(current, json!({}));
    }

    #[test]
    fn legacy_host_projection_never_returns_credentials() {
        let record = json!({"id":"host-id","name":"Host","endpoint":"https://host.invalid","environmentId":"env","token":"must-not-leave-native"});
        let value = serde_json::to_string(&project(&record).unwrap()).unwrap();
        assert!(!value.contains("must-not-leave-native"));
        assert!(value.contains("host-id"));
    }

    #[test]
    fn inventory_lists_isolate_broken_groups_keep_writes_strict_and_allow_unbinding() {
        use crate::ssh_configuration::{
            effective_with, inheritance_set_with, resolve_record_with, ReviewedInheritanceChange,
        };
        use crate::ssh_group_defaults::{
            self as groups, ConnectionDefaults, GroupDefaults, Inheritance, InheritedField,
            LiteralEnvironment, RemoteShellKind,
        };
        let root = std::env::temp_dir().join(format!(
            "bycoda-inventory-broken-group-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let groups_path = root.join("ssh-group-defaults.json");
        let store_path = root.join("remote_machines.json");

        // Save an over-budget PowerShell group (two valid 3 KiB values exceed 8000 bytes after double encoding).
        let over_budget_group = GroupDefaults {
            id: "over-budget".into(),
            revision: 0,
            name: "Over Budget".into(),
            defaults: ConnectionDefaults {
                user: Some("ops".into()),
                port: Some(2222),
                ..Default::default()
            },
            environment: vec![
                LiteralEnvironment {
                    name: "APP_A".into(),
                    value: "a".repeat(3072),
                },
                LiteralEnvironment {
                    name: "APP_B".into(),
                    value: "b".repeat(3072),
                },
            ],
            shell_kind: Some(RemoteShellKind::Powershell),
        };
        let over_budget_file = json!({
            "groups": [{
                "id": over_budget_group.id,
                "revision": 1,
                "name": over_budget_group.name,
                "defaults": over_budget_group.defaults,
                "environment": over_budget_group.environment,
                "shellKind": "powershell",
            }]
        });
        std::fs::write(&groups_path, serde_json::to_vec(&over_budget_file).unwrap()).unwrap();

        let missing_binding = Inheritance {
            group_id: "missing-group".into(),
            fields: vec![InheritedField::User],
            environment: false,
        };
        let over_budget_binding = Inheritance {
            group_id: "over-budget".into(),
            fields: vec![InheritedField::User],
            environment: true,
        };
        let records = vec![
            json!({
                "id": "paired-host",
                "name": "Paired Host",
                "endpoint": "https://host.invalid",
                "environmentId": "env-1",
                "token": "secret-token"
            }),
            json!({
                "id": "healthy-ssh",
                "name": "Healthy SSH",
                "kind": "ssh",
                "sshEndpoint": {"host": "healthy.invalid", "port": 22, "user": "alice"},
                "metadata": {"tags": [], "favorite": false}
            }),
            json!({
                "id": "broken-missing",
                "name": "Broken Missing",
                "kind": "ssh",
                "sshEndpoint": {"host": "missing.invalid", "port": 22},
                "metadata": {"tags": [], "favorite": false, "sshInheritance": missing_binding}
            }),
            json!({
                "id": "broken-budget",
                "name": "Broken Budget",
                "kind": "ssh",
                "sshEndpoint": {"host": "budget.invalid", "port": 22},
                "metadata": {"tags": [], "favorite": false, "sshInheritance": over_budget_binding}
            }),
        ];
        remote::write_store_values(&store_path, &records).unwrap();

        // Both list projections isolate broken group resolution while keeping healthy rows and revision.
        let list =
            inventory_list_with(&records, |record| resolve_record_with(&groups_path, record))
                .unwrap();
        let (reviewed, revision) =
            reviewed_inventory_with(&records, |record| resolve_record_with(&groups_path, record))
                .unwrap();
        assert_eq!(list.len(), 4);
        assert_eq!(reviewed.len(), 4);
        assert_eq!(revision.len(), 64);

        for rows in [&list, &reviewed] {
            let host = rows.iter().find(|r| r.id == "paired-host").unwrap();
            assert!(host.machine.is_some());
            assert!(host.configuration_error.is_none());

            let healthy = rows.iter().find(|r| r.id == "healthy-ssh").unwrap();
            assert_eq!(
                healthy
                    .effective_ssh_endpoint
                    .as_ref()
                    .map(|e| e.host.as_str()),
                Some("healthy.invalid")
            );
            assert!(healthy.configuration_error.is_none());

            let missing = rows.iter().find(|r| r.id == "broken-missing").unwrap();
            assert_eq!(
                missing.ssh_endpoint.as_ref().map(|e| e.host.as_str()),
                Some("missing.invalid")
            );
            assert!(missing.effective_ssh_endpoint.is_none());
            assert!(missing
                .configuration_error
                .as_deref()
                .is_some_and(|e| e.contains("no longer exists")));

            let budget = rows.iter().find(|r| r.id == "broken-budget").unwrap();
            assert_eq!(
                budget.ssh_endpoint.as_ref().map(|e| e.host.as_str()),
                Some("budget.invalid")
            );
            assert!(budget.effective_ssh_endpoint.is_none());
            assert!(budget
                .configuration_error
                .as_deref()
                .is_some_and(|e| e.contains("PowerShell command budget")));
        }

        // Strict resolution still fails for broken records.
        assert!(resolve_record_with(&groups_path, &records[2]).is_err());
        assert!(resolve_record_with(&groups_path, &records[3]).is_err());

        // Explicit unbinding succeeds for both missing and over-budget groups.
        let lock = std::sync::Mutex::new(());
        for (id, binding, record) in [
            ("broken-missing", missing_binding, &records[2]),
            ("broken-budget", over_budget_binding, &records[3]),
        ] {
            let clean_preview = effective_with(&groups_path, record, None).unwrap();
            let mut notified = false;
            inheritance_set_with(
                &lock,
                &groups_path,
                || Ok(store_path.clone()),
                ReviewedInheritanceChange {
                    connection_id: id.into(),
                    inheritance: None,
                    expected_inheritance: Some(binding),
                    expected_configuration_digest: clean_preview.digest,
                },
                || notified = true,
            )
            .unwrap();
            assert!(notified);
        }

        let repaired = remote::read_store_values(&store_path).unwrap();
        let after = inventory_list_with(&repaired, |record| {
            resolve_record_with(&groups_path, record)
        })
        .unwrap();
        assert!(after.iter().all(|row| row.configuration_error.is_none()));
        assert!(groups::list(&groups_path).is_ok());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn ssh_save_and_remove_broadcast_after_unlocking_and_never_notify_on_rejection() {
        let root = std::env::temp_dir().join(format!(
            "bycoda-inventory-broadcast-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("remote_machines.json");
        remote::write_store_values(&path, &[]).unwrap();
        let store = std::sync::Mutex::new(());
        let plain_resolve = |record: &Value| {
            project(record)?
                .ssh_endpoint
                .ok_or_else(|| "Not a personal SSH connection".into())
        };
        let endpoint = SshEndpoint {
            host: "broadcast.invalid".into(),
            user: Some("alice".into()),
            port: 22,
            ..Default::default()
        };

        // Create notifies once after releasing store lock.
        let mut notifications = 0usize;
        let created = save_ssh_reviewed_with(
            &store,
            &path,
            None,
            "Primary".into(),
            endpoint.clone(),
            None,
            None,
            plain_resolve,
            remote::write_store_values,
            || {
                assert!(
                    store.try_lock().is_ok(),
                    "store lock must be released before notifying"
                );
                notifications += 1;
            },
        )
        .unwrap();
        assert_eq!(notifications, 1);

        // Edit notifies once after releasing store lock.
        let revision = inventory_revision(&remote::read_store_values(&path).unwrap()).unwrap();
        let edited = save_ssh_reviewed_with(
            &store,
            &path,
            Some(created.id.clone()),
            "Primary Renamed".into(),
            endpoint.clone(),
            None,
            Some(&revision),
            plain_resolve,
            remote::write_store_values,
            || {
                assert!(store.try_lock().is_ok());
                notifications += 1;
            },
        )
        .unwrap();
        assert_eq!(edited.name, "Primary Renamed");
        assert_eq!(notifications, 2);

        // Stale revision and write errors never notify.
        assert!(save_ssh_reviewed_with(
            &store,
            &path,
            Some(created.id.clone()),
            "Stale".into(),
            endpoint.clone(),
            None,
            Some(&revision),
            plain_resolve,
            remote::write_store_values,
            || notifications += 1,
        )
        .is_err());
        assert!(save_ssh_reviewed_with(
            &store,
            &path,
            Some(created.id.clone()),
            "Write Error".into(),
            endpoint,
            None,
            None,
            plain_resolve,
            |_, _| Err("disk full".into()),
            || notifications += 1,
        )
        .is_err());
        assert!(remove_ssh_reviewed_with(
            &store,
            &path,
            created.id.clone(),
            Some(&revision),
            remote::write_store_values,
            || notifications += 1,
        )
        .is_err());
        assert!(remove_ssh_reviewed_with(
            &store,
            &path,
            created.id.clone(),
            None,
            |_, _| Err("disk full".into()),
            || notifications += 1,
        )
        .is_err());
        assert_eq!(notifications, 2);

        // Removal notifies once after releasing store lock.
        let current_revision =
            inventory_revision(&remote::read_store_values(&path).unwrap()).unwrap();
        remove_ssh_reviewed_with(
            &store,
            &path,
            created.id,
            Some(&current_revision),
            remote::write_store_values,
            || {
                assert!(store.try_lock().is_ok());
                notifications += 1;
            },
        )
        .unwrap();
        assert_eq!(notifications, 3);
        assert!(remote::read_store_values(&path).unwrap().is_empty());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn legacy_braced_certificate_path_loads_as_editable_error_row_beside_healthy_servers() {
        let root = std::env::temp_dir().join(format!(
            "bycoda-legacy-cert-inventory-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let store_path = root.join("connections.json");
        let groups_path = root.join("ssh-groups.json");

        let legacy_cert = serde_json::json!({
            "id": "legacy-cert-row",
            "name": "Legacy Cert Server",
            "kind": "ssh",
            "sshEndpoint": {
                "host": "legacy.invalid",
                "port": 22,
                "certificateFile": "${HOME}/cert.pub"
            },
            "metadata": { "tags": ["legacy"], "favorite": true }
        });
        let healthy = serde_json::json!({
            "id": "healthy-row",
            "name": "Healthy Server",
            "kind": "ssh",
            "sshEndpoint": {
                "host": "healthy.invalid",
                "port": 22,
                "user": "alice"
            },
            "metadata": { "tags": [], "favorite": false }
        });
        let raw = vec![legacy_cert.clone(), healthy.clone()];
        remote::write_store_values(&store_path, &raw).unwrap();

        // Inventory list keeps both rows: healthy resolves, legacy loads editable with an error.
        let listed = inventory_list_with(&raw, |record| {
            crate::ssh_configuration::resolve_record_with(&groups_path, record)
        })
        .unwrap();
        assert_eq!(listed.len(), 2);
        let legacy_row = listed.iter().find(|r| r.id == "legacy-cert-row").unwrap();
        assert_eq!(
            legacy_row
                .ssh_endpoint
                .as_ref()
                .and_then(|e| e.certificate_file.as_deref()),
            Some("${HOME}/cert.pub")
        );
        assert!(legacy_row.effective_ssh_endpoint.is_none());
        assert!(
            legacy_row
                .configuration_error
                .as_deref()
                .is_some_and(|e| e.contains("variable expansion")),
            "{:?}",
            legacy_row.configuration_error
        );
        let healthy_row = listed.iter().find(|r| r.id == "healthy-row").unwrap();
        assert!(healthy_row.configuration_error.is_none());
        assert_eq!(
            healthy_row
                .effective_ssh_endpoint
                .as_ref()
                .map(|e| e.host.as_str()),
            Some("healthy.invalid")
        );

        // Strict use/resolution and new saves still reject the braced variable path.
        assert!(project(&legacy_cert).is_err());
        assert!(crate::ssh_configuration::resolve_record_with(&groups_path, &legacy_cert).is_err());

        // Editing the legacy row to replace the certificate path succeeds and preserves metadata.
        let store = std::sync::Mutex::new(());
        let fixed = save_ssh_reviewed_with(
            &store,
            &store_path,
            Some("legacy-cert-row".into()),
            "Legacy Cert Server".into(),
            SshEndpoint {
                host: "legacy.invalid".into(),
                port: 22,
                certificate_file: Some("~/cert.pub".into()),
                ..Default::default()
            },
            None,
            None,
            |record| crate::ssh_configuration::resolve_record_with(&groups_path, record),
            remote::write_store_values,
            || {},
        )
        .unwrap();
        assert!(fixed.configuration_error.is_none());
        assert_eq!(
            fixed
                .effective_ssh_endpoint
                .as_ref()
                .and_then(|e| e.certificate_file.as_deref()),
            Some("~/cert.pub")
        );
        assert!(fixed.metadata.favorite);

        let _ = std::fs::remove_dir_all(&root);
    }
}
