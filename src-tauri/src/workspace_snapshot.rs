//! The saved UI layout (`workspace-snapshot.json` in the app data directory). Only the
//! primary workspace window writes it; every window reads it.
use serde_json::Value;
use std::path::Path;
use std::sync::Mutex;

#[path = "server_terminal_restore.rs"]
mod server_terminal_restore;

const WORKSPACE_SNAPSHOT_MAX_BYTES: usize = 2_000_000;
pub(crate) const FILE_NAME: &str = "workspace-snapshot.json";

/// Serializes read-modify-write of the snapshot file inside this process.
static FILE_LOCK: Mutex<()> = Mutex::new(());

fn lock() -> std::sync::MutexGuard<'static, ()> {
    FILE_LOCK
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn read_snapshot(path: &Path) -> Result<Option<Value>, String> {
    crate::json_store::read(path)
}

/// Merges the server-tab restore field, enforces the size cap and stores `snapshot`.
fn save_snapshot(path: &Path, mut snapshot: Value) -> Result<(), String> {
    if !snapshot.is_object() {
        return Err("workspace snapshot must be an object".into());
    }
    let _guard = lock();
    // The primary check by the caller guarantees the writing window owns the snapshot.
    let previous = if snapshot.get("serversRestore").is_some() {
        None
    } else {
        read_snapshot(path)?
    };
    server_terminal_restore::merge(&mut snapshot, previous.as_ref(), true)?;
    let size = serde_json::to_vec(&snapshot)
        .map_err(|e| e.to_string())?
        .len();
    if size > WORKSPACE_SNAPSHOT_MAX_BYTES {
        return Err("workspace snapshot is too large".into());
    }
    crate::json_store::write(path, &snapshot)
}

/// `recovery_receipt` belonged to native turn recovery and is ignored; it stays in the
/// payload so existing callers keep working.
#[tauri::command]
pub async fn workspace_set_snapshot(
    app: tauri::AppHandle,
    window: tauri::Window,
    snapshot: Value,
    recovery_receipt: Option<String>,
) -> Result<(), String> {
    let _ = recovery_receipt;
    crate::harness::run_blocking("workspace_set_snapshot", move || {
        if !crate::window::is_primary_workspace(&app, window.label()) {
            return Err("Only the primary workspace can save its snapshot".into());
        }
        save_snapshot(&crate::json_store::state_path(&app, FILE_NAME)?, snapshot)
    })
    .await
}

#[tauri::command]
pub async fn workspace_get_snapshot(app: tauri::AppHandle) -> Result<Option<Value>, String> {
    crate::harness::run_blocking("workspace_get_snapshot", move || {
        let _guard = lock();
        read_snapshot(&crate::json_store::state_path(&app, FILE_NAME)?)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_file() -> std::path::PathBuf {
        std::env::temp_dir()
            .join(format!("bycoda-snapshot-{}", uuid::Uuid::new_v4()))
            .join(FILE_NAME)
    }

    #[test]
    fn snapshot_roundtrips_and_rejects_non_objects_and_oversize() {
        let path = temp_file();
        assert_eq!(read_snapshot(&path).unwrap(), None);
        save_snapshot(&path, serde_json::json!({"tabs": [1, 2]})).unwrap();
        assert_eq!(
            read_snapshot(&path).unwrap(),
            Some(serde_json::json!({"tabs": [1, 2]}))
        );
        assert!(save_snapshot(&path, serde_json::json!([1])).is_err());
        let huge = "x".repeat(WORKSPACE_SNAPSHOT_MAX_BYTES);
        assert!(save_snapshot(&path, serde_json::json!({ "blob": huge })).is_err());
        assert_eq!(
            read_snapshot(&path).unwrap(),
            Some(serde_json::json!({"tabs": [1, 2]}))
        );
    }

    #[test]
    fn corrupt_snapshot_is_an_error_not_an_empty_layout() {
        let path = temp_file();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, b"{broken").unwrap();
        assert!(read_snapshot(&path).unwrap_err().contains("corrupt"));
    }
}
