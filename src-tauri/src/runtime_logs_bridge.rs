//! Read-only runtime log tool metadata for the renderer; credentials stay with the Host.
use serde_json::{json, Value};
use tauri::AppHandle;

#[tauri::command]
pub async fn harness_runtime_logs_bridge(
    app: AppHandle,
    session_id: String,
) -> Result<Option<Value>, String> {
    crate::harness::run_blocking("harness_runtime_logs_bridge", move || {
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
                    "runtimeLogs.bridge.describe",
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
