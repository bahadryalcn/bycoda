//! Desktop voice guidance. Only the owning workspace can place or clear a marker.
//! Screen capture and input remain separate, permission-checked Host tools.
use serde::{Deserialize, Serialize};
use tauri::WebviewWindow;

#[cfg(windows)]
#[path = "screen_marker/windows.rs"]
mod native;

#[cfg(target_os = "macos")]
#[path = "screen_marker/macos.rs"]
mod native;

#[cfg(all(test, not(target_os = "macos")))]
#[path = "screen_marker/macos.rs"]
mod macos_tests;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    app: String,
    window_id: String,
    pid: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Mark {
    window_id: String,
    pid: String,
    width: u32,
    height: u32,
    x: f64,
    y: f64,
    label: Option<String>,
}

impl Mark {
    fn validate(&self) -> Result<(), String> {
        if !matches!(self.window_id.parse::<usize>(), Ok(1..))
            || !matches!(self.pid.parse::<u32>(), Ok(1..))
            || self.width == 0
            || self.height == 0
            || !(0.0..=1.0).contains(&self.x)
            || !(0.0..=1.0).contains(&self.y)
            || self
                .label
                .as_deref()
                .is_some_and(|text| text.chars().count() > 80 || text.chars().any(char::is_control))
        {
            return Err("Invalid voice screen marker.".into());
        }
        Ok(())
    }
}

fn workspace(label: &str) -> Result<(), String> {
    if !crate::window::is_workspace_window(label) {
        return Err("Screen guidance requires a workspace window.".into());
    }
    if !cfg!(any(windows, target_os = "macos")) {
        return Err("Screen guidance requires Windows or macOS.".into());
    }
    Ok(())
}

/// No title, path, text, coordinates or pixels leave the foreground query.
#[tauri::command]
pub fn voice_screen_target(window: WebviewWindow) -> Result<Target, String> {
    workspace(window.label())?;
    #[cfg(any(windows, target_os = "macos"))]
    {
        native::foreground()
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    Err("Screen guidance requires Windows or macOS.".into())
}

#[tauri::command]
pub async fn voice_screen_mark(window: WebviewWindow, mark: Option<Mark>) -> Result<(), String> {
    workspace(window.label())?;
    if let Some(mark) = &mark {
        mark.validate()?;
    }
    #[cfg(any(windows, target_os = "macos"))]
    {
        // Serialize native overlay creation and destruction on the existing UI event loop.
        let (send, receive) = tokio::sync::oneshot::channel();
        let owner = window.clone();
        window
            .run_on_main_thread(move || {
                #[cfg(windows)]
                let result = if owner.hwnd().is_ok() {
                    native::show(owner.label(), mark)
                } else {
                    Err("The voice workspace is closed.".into())
                };
                #[cfg(target_os = "macos")]
                let result = if owner.ns_window().is_ok() {
                    native::show(&owner, mark)
                } else {
                    Err("The voice workspace is closed.".into())
                };
                let _ = send.send(result);
            })
            .map_err(|_| "The voice workspace is closed.")?;
        receive
            .await
            .map_err(|_| "The voice workspace is closed.")?
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    Err("Screen guidance requires Windows or macOS.".into())
}

pub fn owner_gone(label: &str) {
    #[cfg(any(windows, target_os = "macos"))]
    native::clear(label);
    #[cfg(not(any(windows, target_os = "macos")))]
    let _ = label;
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_a_workspace_can_request_screen_guidance() {
        assert!(workspace("voice-overlay-main").is_err());
        assert!(workspace("permission-helper-1").is_err());
        assert_eq!(
            workspace("main").is_ok(),
            cfg!(any(windows, target_os = "macos"))
        );
    }

    #[test]
    fn rejects_malformed_targets_or_marks_before_native_calls() {
        let input = json!({"windowId":"123","pid":"90","width":800,"height":600,
            "x":0.0,"y":1.0,"label":"Ayarlar"});
        assert!(serde_json::from_value::<Mark>(input.clone())
            .unwrap()
            .validate()
            .is_ok());
        for (key, value) in [
            ("windowId", json!("0")),
            ("pid", json!("bad")),
            ("width", json!(0)),
            ("label", json!("a\nb")),
            ("label", json!("x".repeat(81))),
            ("x", json!(-0.01)),
            ("y", json!(1.01)),
            ("action", json!("click")),
        ] {
            let mut bad = input.clone();
            bad[key] = value;
            assert!(
                serde_json::from_value::<Mark>(bad).map_or(true, |mark| mark.validate().is_err())
            );
        }
    }
}
