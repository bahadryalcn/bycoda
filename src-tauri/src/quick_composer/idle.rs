//! A timeout requests an empty-draft check. Only the same hidden presentation
//! can acknowledge it. The Git picker has no draft and can retire independently.
use super::{
    git_popup, presentation_matches, presentation_stamp, QuickComposerState, QuickWindowOwner,
};
use crate::window::{QUICK_COMPOSER_GIT_LABEL, QUICK_COMPOSER_LABEL};
use std::{sync::atomic::Ordering, time::Duration};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use uuid::Uuid;

pub(super) fn hide(panel: &WebviewWindow) {
    if panel.hide().is_ok() {
        schedule(panel);
    }
}

pub(super) fn schedule(window: &WebviewWindow) {
    let app = window.app_handle().clone();
    let Ok(owner) = QuickWindowOwner::get(&window.as_ref().window().resources_table()) else {
        return;
    };
    let picker = window.label() == QUICK_COMPOSER_GIT_LABEL;
    let stamp = if picker {
        let state = app.state::<QuickComposerState>();
        let Ok(mut current) = state.picker_idle.lock() else {
            return;
        };
        *current = Uuid::new_v4();
        *current
    } else {
        let Some(current) = presentation_stamp(&app) else {
            return;
        };
        current
    };
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(60)).await;
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            let label = if picker {
                QUICK_COMPOSER_GIT_LABEL
            } else {
                QUICK_COMPOSER_LABEL
            };
            let Some(current) = hidden(&handle, label, &owner, stamp) else {
                return;
            };
            if picker {
                let _ = current.destroy();
            } else {
                let _ = handle.emit_to(label, "quick_composer_idle", stamp.to_string());
            }
        });
    });
}

fn hidden(
    app: &AppHandle,
    label: &str,
    owner: &QuickWindowOwner,
    stamp: Uuid,
) -> Option<WebviewWindow> {
    let window = app.get_webview_window(label)?;
    let state = app.state::<QuickComposerState>();
    let same = if label == QUICK_COMPOSER_GIT_LABEL {
        *state.picker_idle.lock().ok()? == stamp
    } else {
        presentation_matches(app, Some(stamp))
    };
    if !same
        || !owner.matches(&window.as_ref().window().resources_table())
        || window.is_visible().ok()?
        || state.capturing.load(Ordering::SeqCst)
        || !git_popup::inactive(app)
    {
        return None;
    }
    Some(window)
}

#[tauri::command]
pub fn quick_composer_release(
    app: AppHandle,
    window: WebviewWindow,
    presentation: Uuid,
) -> Result<(), String> {
    let owner = super::launch_owner(&window)?;
    let handle = app.clone();
    app.run_on_main_thread(move || {
        if let Some(panel) = hidden(&handle, QUICK_COMPOSER_LABEL, &owner, presentation) {
            let _ = panel.destroy();
        }
    })
    .map_err(|err| err.to_string())
}
