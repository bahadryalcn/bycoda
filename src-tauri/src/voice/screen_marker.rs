//! Desktop voice guidance. Only the owning workspace can place or clear a marker.
//! Screen capture and input remain separate, permission-checked Host tools.
use serde::{Deserialize, Serialize};
use tauri::WebviewWindow;

#[cfg(windows)]
#[path = "screen_marker/windows.rs"]
mod native;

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
    if !cfg!(windows) {
        return Err("Screen guidance requires Windows.".into());
    }
    Ok(())
}

/// No title, path, text, coordinates or pixels leave the foreground query.
#[tauri::command]
pub fn voice_screen_target(window: WebviewWindow) -> Result<Target, String> {
    workspace(window.label())?;
    #[cfg(windows)]
    {
        native::foreground()
    }
    #[cfg(not(windows))]
    Err("Screen guidance requires Windows.".into())
}

#[tauri::command]
pub async fn voice_screen_mark(window: WebviewWindow, mark: Option<Mark>) -> Result<(), String> {
    workspace(window.label())?;
    if let Some(mark) = &mark {
        mark.validate()?;
    }
    #[cfg(windows)]
    {
        // Serialize Win32 window creation and destruction on the existing UI message pump.
        let (send, receive) = tokio::sync::oneshot::channel();
        let owner = window.clone();
        window
            .run_on_main_thread(move || {
                let result = if owner.hwnd().is_ok() {
                    native::show(owner.label(), mark)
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
    #[cfg(not(windows))]
    Err("Screen guidance requires Windows.".into())
}

pub fn owner_gone(label: &str) {
    #[cfg(windows)]
    native::clear(label);
    #[cfg(not(windows))]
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
        assert_eq!(workspace("main").is_ok(), cfg!(windows));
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
