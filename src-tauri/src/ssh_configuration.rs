//! Explicit personal group binding. Lock order is connection store, then group file.
use crate::{remote, server_inventory, ssh_group_defaults as groups, ssh_security::SshEndpoint};
use serde::Serialize;
use serde_json::Value;
use std::{
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, Emitter, State};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ConfigurationReview {
    connection_id: String,
    inheritance: Option<groups::Inheritance>,
    configuration: groups::Effective,
}

fn selection(record: &Value) -> Result<Option<groups::Inheritance>, String> {
    record
        .get("metadata")
        .and_then(|value| value.get("sshInheritance"))
        .filter(|value| !value.is_null())
        .map(|value| {
            serde_json::from_value(value.clone())
                .map_err(|_| "Invalid SSH inheritance binding".into())
        })
        .transpose()
}

fn effective(
    app: &AppHandle,
    record: &Value,
    inheritance: Option<&groups::Inheritance>,
) -> Result<groups::Effective, String> {
    effective_with(&groups::file_path(app)?, record, inheritance)
}

pub(crate) fn effective_with(
    groups_path: &Path,
    record: &Value,
    inheritance: Option<&groups::Inheritance>,
) -> Result<groups::Effective, String> {
    let base = server_inventory::project(record)?
        .ssh_endpoint
        .ok_or("Group defaults require a personal SSH connection")?;
    let group = inheritance
        .map(|binding| groups::get(groups_path, &binding.group_id))
        .transpose()?
        .flatten();
    let resolved = groups::resolve(&base, inheritance, group.as_ref())?;
    let _ = crate::ssh_environment::remote_command(&runtime_endpoint(resolved.clone()), None)?;
    Ok(resolved)
}

/// Caller holds the canonical connection-store lock. Never migrates legacy labels.
pub(crate) fn resolve_record(app: &AppHandle, record: &Value) -> Result<SshEndpoint, String> {
    resolve_record_with(&groups::file_path(app)?, record)
}

pub(crate) fn resolve_record_with(
    groups_path: &Path,
    record: &Value,
) -> Result<SshEndpoint, String> {
    let inheritance = selection(record)?;
    if inheritance.is_none() {
        return server_inventory::project(record)?
            .ssh_endpoint
            .ok_or("Not a personal SSH connection".into());
    }
    let resolved = effective_with(groups_path, record, inheritance.as_ref())?;
    Ok(runtime_endpoint(resolved))
}

/// Reviewed personal endpoints include plain saved connections, not only inherited groups.
/// Called while the canonical connection-store lock is held by server_inventory.
pub(crate) fn resolve_record_reviewed(
    app: &AppHandle,
    record: &Value,
    expected: &str,
) -> Result<SshEndpoint, String> {
    let inheritance = selection(record)?;
    checked_runtime_endpoint(effective(app, record, inheritance.as_ref())?, expected)
}

fn checked_runtime_endpoint(
    resolved: groups::Effective,
    expected: &str,
) -> Result<SshEndpoint, String> {
    if resolved.digest != expected {
        return Err("Saved SSH configuration changed; review it again before connecting".into());
    }
    Ok(runtime_endpoint(resolved))
}

pub(crate) fn runtime_endpoint(resolved: groups::Effective) -> SshEndpoint {
    let mut endpoint = resolved.endpoint;
    endpoint.runtime_configuration = Some(std::sync::Arc::new(
        crate::ssh_security::RuntimeConfiguration {
            digest: resolved.digest,
            environment: resolved.environment,
            shell_kind: resolved.shell_kind,
            provenance: resolved.provenance,
        },
    ));
    endpoint
}

#[tauri::command(async)]
pub(crate) fn ssh_group_defaults_list(
    app: AppHandle,
) -> Result<Vec<groups::GroupDefaults>, String> {
    groups::list(&groups::file_path(&app)?)
}

#[tauri::command(async)]
pub(crate) fn ssh_group_defaults_save(
    app: AppHandle,
    connections: State<'_, remote::RemoteConnections>,
    profile: groups::GroupDefaults,
    expected_revision: Option<u64>,
) -> Result<groups::GroupDefaults, String> {
    group_defaults_save_with(
        connections.store.as_ref(),
        &groups::file_path(&app)?,
        profile,
        expected_revision,
        || {
            let _ = app.emit("server-inventory-changed", ());
        },
    )
}

fn group_defaults_save_with(
    connections: &Mutex<()>,
    groups_path: &Path,
    profile: groups::GroupDefaults,
    expected_revision: Option<u64>,
    notify: impl FnOnce(),
) -> Result<groups::GroupDefaults, String> {
    let guard = connections
        .lock()
        .map_err(|_| "Connection store is locked")?;
    let saved = groups::save_cas(groups_path, &profile, expected_revision)?;
    drop(guard);
    notify();
    Ok(saved)
}

#[tauri::command(async)]
pub(crate) fn ssh_group_defaults_remove(
    app: AppHandle,
    connections: State<'_, remote::RemoteConnections>,
    id: String,
    expected_revision: u64,
) -> Result<(), String> {
    group_defaults_remove_with(
        connections.store.as_ref(),
        &groups::file_path(&app)?,
        || remote::store_path(&app),
        id,
        expected_revision,
        || {
            let _ = app.emit("server-inventory-changed", ());
        },
    )
}

fn group_defaults_remove_with(
    connections: &Mutex<()>,
    groups_path: &Path,
    path: impl FnOnce() -> Result<PathBuf, String>,
    id: String,
    expected_revision: u64,
    notify: impl FnOnce(),
) -> Result<(), String> {
    let guard = connections
        .lock()
        .map_err(|_| "Connection store is locked")?;
    let records = remote::read_store_values(&path()?)?;
    if records.iter().any(|record| {
        record
            .pointer("/metadata/sshInheritance/groupId")
            .and_then(Value::as_str)
            == Some(id.as_str())
    }) {
        return Err("This SSH defaults group is still used by a connection".into());
    }
    groups::delete_cas(groups_path, &id, expected_revision)?;
    drop(guard);
    notify();
    Ok(())
}

#[tauri::command(async)]
pub(crate) fn server_ssh_configuration_preview(
    app: AppHandle,
    connections: State<'_, remote::RemoteConnections>,
    connection_id: String,
    inheritance: Option<groups::Inheritance>,
    use_saved: bool,
) -> Result<ConfigurationReview, String> {
    let _guard = connections
        .store
        .lock()
        .map_err(|_| "Connection store is locked")?;
    let records = remote::read_store_values(&remote::store_path(&app)?)?;
    let record = records
        .iter()
        .find(|record| record.get("id").and_then(Value::as_str) == Some(connection_id.as_str()))
        .ok_or("Server no longer exists")?;
    let inheritance = if use_saved {
        selection(record)?
    } else {
        inheritance
    };
    let configuration = effective(&app, record, inheritance.as_ref())?;
    Ok(ConfigurationReview {
        connection_id,
        inheritance,
        configuration,
    })
}

#[tauri::command(async)]
pub(crate) fn server_ssh_inheritance_set(
    app: AppHandle,
    connections: State<'_, remote::RemoteConnections>,
    connection_id: String,
    inheritance: Option<groups::Inheritance>,
    expected_inheritance: Option<groups::Inheritance>,
    expected_configuration_digest: String,
) -> Result<(), String> {
    inheritance_set_with(
        connections.store.as_ref(),
        &groups::file_path(&app)?,
        || remote::store_path(&app),
        ReviewedInheritanceChange {
            connection_id,
            inheritance,
            expected_inheritance,
            expected_configuration_digest,
        },
        || {
            let _ = app.emit("server-inventory-changed", ());
        },
    )
}

#[cfg(test)]
pub(crate) struct ReviewedInheritanceChange {
    pub(crate) connection_id: String,
    pub(crate) inheritance: Option<groups::Inheritance>,
    pub(crate) expected_inheritance: Option<groups::Inheritance>,
    pub(crate) expected_configuration_digest: String,
}

#[cfg(not(test))]
struct ReviewedInheritanceChange {
    connection_id: String,
    inheritance: Option<groups::Inheritance>,
    expected_inheritance: Option<groups::Inheritance>,
    expected_configuration_digest: String,
}

pub(crate) fn inheritance_set_with(
    connections: &Mutex<()>,
    groups_path: &Path,
    path: impl FnOnce() -> Result<PathBuf, String>,
    change: ReviewedInheritanceChange,
    notify: impl FnOnce(),
) -> Result<(), String> {
    let guard = connections
        .lock()
        .map_err(|_| "Connection store is locked")?;
    let path = path()?;
    let mut records = remote::read_store_values(&path)?;
    let record = records
        .iter_mut()
        .find(|record| {
            record.get("id").and_then(Value::as_str) == Some(change.connection_id.as_str())
        })
        .ok_or("Server no longer exists")?;
    let configuration = effective_with(groups_path, record, change.inheritance.as_ref())?;
    apply_reviewed_binding(
        record,
        change.inheritance,
        change.expected_inheritance.as_ref(),
        &change.expected_configuration_digest,
        &configuration.digest,
    )?;
    remote::write_store_values(&path, &records)?;
    drop(guard);
    notify();
    Ok(())
}

fn apply_reviewed_binding(
    record: &mut Value,
    inheritance: Option<groups::Inheritance>,
    expected_inheritance: Option<&groups::Inheritance>,
    expected_digest: &str,
    current_digest: &str,
) -> Result<(), String> {
    if selection(record)?.as_ref() != expected_inheritance {
        return Err("SSH inheritance changed. Review the current connection before saving".into());
    }
    if expected_digest != current_digest {
        return Err("SSH defaults or connection changed. Request a new preview".into());
    }
    if record.get("metadata").is_none() {
        record["metadata"] = serde_json::json!({});
    }
    record["metadata"]["sshInheritance"] =
        serde_json::to_value(inheritance).map_err(|_| "Invalid SSH inheritance binding")?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reviewed_plain_saved_endpoint_detects_target_and_identity_drift() {
        let base: SshEndpoint =
            serde_json::from_value(serde_json::json!({"host":"fixture.invalid","port":22}))
                .unwrap();
        let reviewed = groups::resolve(&base, None, None).unwrap();
        let digest = reviewed.digest.clone();
        assert!(checked_runtime_endpoint(reviewed, &digest).is_ok());
        for field in ["host", "port", "identityFile"] {
            let mut value = serde_json::json!({"host":"fixture.invalid","port":22});
            value[field] = match field {
                "port" => serde_json::json!(2222),
                "host" => serde_json::json!("other.invalid"),
                _ => serde_json::json!("/synthetic/not-read"),
            };
            let changed: SshEndpoint = serde_json::from_value(value).unwrap();
            let effective = groups::resolve(&changed, None, None).unwrap();
            assert!(checked_runtime_endpoint(effective, &digest).is_err());
        }
    }
    #[test]
    fn reviewed_binding_preserves_ids_local_overrides_and_other_session_metadata() {
        let mut record = serde_json::json!({"id":"existing-id","kind":"ssh","sshEndpoint":{"host":"target.example","port":2222,"user":"local-override"},"metadata":{"group":"legacy-label","favorite":true,"tags":["other-session"],"future":{"keep":true}}});
        let original = record.clone();
        let binding = groups::Inheritance {
            group_id: "group-1".into(),
            fields: vec![groups::InheritedField::User],
            environment: false,
        };
        apply_reviewed_binding(
            &mut record,
            Some(binding.clone()),
            None,
            "current",
            "current",
        )
        .unwrap();
        assert_eq!(record["id"], original["id"]);
        assert_eq!(record["sshEndpoint"], original["sshEndpoint"]);
        for key in ["group", "favorite", "tags", "future"] {
            assert_eq!(record["metadata"][key], original["metadata"][key]);
        }
        assert_eq!(selection(&record).unwrap(), Some(binding.clone()));
        apply_reviewed_binding(&mut record, None, Some(&binding), "current", "current").unwrap();
        assert_eq!(selection(&record).unwrap(), None);
        assert_eq!(record["sshEndpoint"], original["sshEndpoint"]);
    }
    #[test]
    fn stale_group_or_binding_review_cannot_overwrite_a_concurrent_change() {
        let mut record = serde_json::json!({"id":"existing-id","metadata":{"sshInheritance":{"groupId":"other-session-group","fields":["port"],"environment":false}}});
        let original = record.clone();
        assert!(apply_reviewed_binding(&mut record, None, None, "current", "current").is_err());
        assert_eq!(record, original);
        let current = selection(&record).unwrap().unwrap();
        assert!(apply_reviewed_binding(
            &mut record,
            None,
            Some(&current),
            "old-group-digest",
            "new-group-digest"
        )
        .is_err());
        assert_eq!(record, original);
    }
}
