//! One non-activating indicator per workspace. The owner keeps the audio and draft.
use std::{collections::HashMap, sync::Mutex};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

#[path = "dictation_insert.rs"]
mod insert;

const PREFIX: &str = "dictation-island-";
const STATUS: &str = "dictation-island-status";
const ACTION: &str = "dictation-island-action";

#[derive(Default)]
pub struct State {
    targets: Mutex<HashMap<String, (String, insert::Target)>>,
}

pub fn is_island(label: &str) -> bool {
    label.starts_with(PREFIX)
}

fn workspace(window: &WebviewWindow) -> Result<&str, String> {
    let label = window.label();
    if !cfg!(windows) || !crate::window::is_workspace_window(label) {
        return Err("Dictation requires a Windows workspace".into());
    }
    Ok(label)
}

pub fn owner_gone(app: &AppHandle, label: &str) {
    if !crate::window::is_workspace_window(label) {
        return;
    }
    if let Ok(mut targets) = app.state::<State>().targets.lock() {
        targets.remove(label);
    }
    if let Some(island) = app.get_webview_window(&format!("{PREFIX}{label}")) {
        let _ = island.destroy();
    }
}

fn bounds(
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    scale: f64,
    bottom: bool,
    occupied: bool,
) -> (PhysicalPosition<i32>, PhysicalSize<u32>) {
    let px = |v: f64| (v * scale).round() as u32;
    let w = px(328.).min(width);
    let h = px(64.).min(height);
    let room = height - h;
    let offset = if bottom {
        room.saturating_sub(px(12.))
    } else {
        px(if occupied { 80. } else { 8. }).min(room)
    };
    (
        PhysicalPosition::new(x + ((width - w) / 2) as i32, y + offset as i32),
        PhysicalSize::new(w, h),
    )
}

fn reveal(app: &AppHandle, island: &WebviewWindow, bottom: bool) -> Result<(), String> {
    let monitor = insert::foreground_center()
        .and_then(|(x, y)| app.monitor_from_point(x, y).ok().flatten())
        .or_else(|| {
            app.cursor_position()
                .ok()
                .and_then(|p| app.monitor_from_point(p.x, p.y).ok().flatten())
        })
        .or_else(|| app.primary_monitor().ok().flatten())
        .ok_or("No monitor for dictation")?;
    let area = monitor.work_area();
    let occupied = app
        .get_webview_window(crate::desktop_control_window::LABEL)
        .is_some_and(|w| w.is_visible().unwrap_or(false));
    let (pos, size) = bounds(
        area.position.x,
        area.position.y,
        area.size.width,
        area.size.height,
        monitor.scale_factor(),
        bottom,
        occupied,
    );
    island.set_size(size).map_err(|e| e.to_string())?;
    island.set_position(pos).map_err(|e| e.to_string())?;
    crate::desktop_control_window::show_without_focus(island)
}

#[tauri::command]
pub async fn dictation_island_update(
    app: AppHandle,
    window: WebviewWindow,
    view: Option<serde_json::Value>,
    bottom: bool,
    prepare: bool,
) -> Result<(), String> {
    let owner = workspace(&window)?;
    let label = format!("{PREFIX}{owner}");
    let island = match app.get_webview_window(&label) {
        Some(existing) => existing,
        None if view.is_none() && !prepare => return Ok(()),
        None => {
            let island = crate::webview_args::new_app_window(&app, &label, "dictation-island.html")
                .title(&app.package_info().name)
                .inner_size(328., 64.)
                .resizable(false)
                .maximizable(false)
                .minimizable(false)
                .decorations(false)
                .shadow(false)
                .always_on_top(true)
                .visible_on_all_workspaces(true)
                .skip_taskbar(true)
                .visible(false)
                .focused(false)
                .focusable(false)
                .build()
                .map_err(|e| e.to_string())?;
            let handle = app.clone();
            let owner = owner.to_string();
            island.on_window_event(move |event| {
                if matches!(event, tauri::WindowEvent::Destroyed) {
                    let _ = handle.emit_to(owner.as_str(), ACTION, ("closed", ""));
                }
            });
            island
        }
    };
    if prepare {
        return Ok(());
    }
    app.emit_to(label.as_str(), STATUS, &view)
        .map_err(|e| e.to_string())?;
    if view.is_none() {
        island.hide().map_err(|e| e.to_string())?;
    } else if !island.is_visible().unwrap_or(false) {
        reveal(&app, &island, bottom)?;
    }
    Ok(())
}

#[tauri::command]
pub fn dictation_island_action(
    app: AppHandle,
    window: WebviewWindow,
    action: String,
    id: String,
) -> Result<(), String> {
    let owner = window
        .label()
        .strip_prefix(PREFIX)
        .ok_or("Not a dictation indicator")?;
    if !matches!(
        action.as_str(),
        "ready" | "stop" | "cancel" | "copy" | "dismiss"
    ) {
        return Err("Unknown dictation control".into());
    }
    app.emit_to(owner, ACTION, (action, id))
        .map_err(|e| e.to_string())
}

/// Only the workspace can request insertion. No caller-controlled process or window handles.
#[tauri::command]
pub async fn dictation_insert_target(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
) -> Result<String, String> {
    let owner = workspace(&window)?;
    let target = insert::current();
    let state = app.state::<State>();
    let mut targets = state.targets.lock().map_err(|e| e.to_string())?;
    targets.remove(owner);
    match target {
        Ok(Some(target)) => {
            targets.insert(owner.to_string(), (id, target));
            Ok("editable".into())
        }
        Ok(None) => Ok("copy".into()),
        Err(()) => Ok("private".into()),
    }
}

#[tauri::command]
pub async fn dictation_insert_text(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
    text: String,
) -> Result<bool, String> {
    let owner = workspace(&window)?;
    let state = app.state::<State>();
    let target = {
        let mut targets = state.targets.lock().map_err(|e| e.to_string())?;
        if !targets.get(owner).is_some_and(|(key, _)| key == &id) {
            return Ok(false);
        }
        targets.remove(owner)
    };
    Ok(target.is_some_and(|(_, target)| insert::deliver(target, &text)))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn places_above_taskbar_on_negative_origin_and_avoids_control_indicator() {
        let (pos, size) = bounds(-1920, 0, 1920, 1040, 1.5, true, false);
        assert_eq!(pos.x, -1206);
        assert_eq!(pos.y + size.height as i32, 1022);
        assert_eq!(bounds(0, 0, 800, 600, 1., false, true).0.y, 80);
        assert_eq!(bounds(0, 0, 200, 40, 1., true, false).0.y, 0);
    }
}
