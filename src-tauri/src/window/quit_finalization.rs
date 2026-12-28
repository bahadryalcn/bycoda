use super::{
    begin_run, resurface_prompt, watch_stage, workspace_labels, workspace_windows, Stage,
    ALLOW_EXIT, POLL_TIMEOUT, QUIT_COUNTER, QUIT_POLL, QUIT_RUN,
};
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, EventTarget, Manager, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

/// What the run that finalizes does once the windows saved and work stopped.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
enum Finish {
    Exit = 0,
    Restart = 1,
    /// Let the page holding the downloaded update start its installer.
    InstallUpdate = 2,
}

impl Finish {
    fn accept_label(self) -> &'static str {
        match self {
            Finish::Exit => "Quit",
            Finish::Restart => "Restart",
            Finish::InstallUpdate => "Install update",
        }
    }

    fn from_stored(value: u8) -> Self {
        match value {
            1 => Finish::Restart,
            2 => Finish::InstallUpdate,
            _ => Finish::Exit,
        }
    }
}

/// How the run that finalizes ends. Each started run stores its own kind, so an
/// aborted restart cannot turn a later quit into one.
static FINISH: AtomicU8 = AtomicU8::new(Finish::Exit as u8);
/// Set once the app has committed to exiting or relaunching.
static FINALIZING: AtomicBool = AtomicBool::new(false);
/// The window whose page downloaded the update the installing run hands over to.
static UPDATE_OWNER: Mutex<Option<String>> = Mutex::new(None);
/// Set once a handed-over update install fell back to relaunching the installed version.
static UPDATE_FALLBACK: AtomicBool = AtomicBool::new(false);
/// The page launches the Windows installer and the updater plugin then exits the
/// process. A page that never gets there must not leave a stopped app open.
const UPDATE_INSTALL_TIMEOUT: Duration = Duration::from_secs(30);
const UPDATE_INSTALL: &str = "app_update_install";

fn begin_finalization(finalizing: &AtomicBool) -> bool {
    !finalizing.swap(true, Ordering::SeqCst)
}

fn store_finish(finish: Finish) {
    FINISH.store(finish as u8, Ordering::SeqCst);
}

fn stored_finish() -> Finish {
    Finish::from_stored(FINISH.load(Ordering::SeqCst))
}

/// Ask every window what it has running, then decide once for all of them.
pub fn request_quit(app: &AppHandle) {
    start_run(app, Finish::Exit);
}

#[tauri::command]
pub fn request_app_quit(app: AppHandle) {
    request_quit(&app);
}

/// Quit through the same save-and-confirm run as a manual quit, then relaunch.
/// Settings that only take effect at window creation (Window glass) use this.
#[tauri::command]
pub fn request_app_restart(app: AppHandle) {
    start_run(&app, Finish::Restart);
}

/// Quit through the same save-and-confirm run as a manual quit, then ask the calling
/// page to install the update it downloaded. On Windows the updater plugin exits the
/// process as soon as the installer starts, so installing must wait until the windows
/// saved their drafts and the user agreed to stop terminals and agents.
#[tauri::command]
pub fn request_app_update_install(app: AppHandle, window: WebviewWindow) {
    *UPDATE_OWNER
        .lock()
        .unwrap_or_else(|error| error.into_inner()) = Some(window.label().to_owned());
    start_run(&app, Finish::InstallUpdate);
}

/// The page could not start the installer: relaunch the version that is still installed.
#[tauri::command]
pub fn abandon_update_install(app: AppHandle) {
    if FINALIZING.load(Ordering::SeqCst)
        && stored_finish() == Finish::InstallUpdate
        && begin_finalization(&UPDATE_FALLBACK)
    {
        app.restart();
    }
}

/// Relaunch without polling the windows, for a dead webview that cannot answer.
/// The caller owns asking the user. A quit already finalizing stays a quit.
#[cfg(windows)]
pub fn restart_now(app: AppHandle) {
    if begin_finalization(&FINALIZING) {
        store_finish(Finish::Restart);
        finalize(app);
    }
}

#[cfg(windows)]
pub(crate) fn is_finalizing() -> bool {
    FINALIZING.load(Ordering::SeqCst)
}

fn start_run(app: &AppHandle, finish: Finish) {
    #[cfg(windows)]
    if crate::webview_recovery::is_rebuilding() {
        // The native windows still own work while their webviews are replaced.
        log::info!("quit request skipped during WebView2 recovery");
        return;
    }
    let labels = workspace_labels(app);
    if labels.is_empty() && crate::host_lifecycle::owned_pid().is_some() {
        // A dock-only app must still be able to ask before interrupting its Host. A window
        // opened here cannot exist before this main-thread call returns, so the decision runs
        // off the main thread (the activity read is a blocking HTTP call).
        if WINDOWLESS_QUIT_ASKING.swap(true, Ordering::SeqCst) {
            // A repeated tray Quit or window close joins the question already on screen.
            return;
        }
        let app = app.clone();
        std::thread::spawn(move || {
            let _asking = WindowlessQuitAsking;
            let activity = crate::host_lifecycle::quit_activity();
            let confirmed = match no_window_quit(&activity) {
                NoWindowQuit::Finalize => true,
                // The Host is busy or unreadable: ask natively, since no page can answer.
                NoWindowQuit::Ask => app
                    .dialog()
                    .message(windowless_quit_message(&activity))
                    .title("bycoda")
                    .kind(MessageDialogKind::Warning)
                    .buttons(MessageDialogButtons::OkCancelCustom(
                        finish.accept_label().to_owned(),
                        "Keep running".to_owned(),
                    ))
                    .blocking_show(),
            };
            if confirmed {
                store_finish(finish);
                confirm_quit(app);
            } else {
                // Keep the work and show it, so the app is not left running without a window.
                log::info!("windowless quit declined: the owned Host keeps its work");
                let _ = super::show_hidden_or_open_new(&app);
            }
        });
        return;
    }
    if labels.is_empty() {
        store_finish(finish);
        confirm_quit(app.clone());
        return;
    }
    let id = QUIT_COUNTER.fetch_add(1, Ordering::Relaxed);
    if !begin_run(
        &mut QUIT_RUN.lock().unwrap_or_else(|error| error.into_inner()),
        id,
        labels,
    ) {
        resurface_prompt(app);
        return;
    }
    store_finish(finish);
    // One webview tearing down fails the whole emit, and exiting on that would
    // kill every other window's work without asking. Let the poll time out
    // instead: an unanswered poll still requires confirmation.
    // ast-grep-ignore: rust-emit-broadcast -- the quit poll must reach every workspace window
    let _ = app.emit(QUIT_POLL, id);
    watch_stage(app, id, Stage::Polling, POLL_TIMEOUT);
}

/// Set while a windowless quit reads the Host's activity or waits on its native question.
static WINDOWLESS_QUIT_ASKING: AtomicBool = AtomicBool::new(false);
/// Clears `WINDOWLESS_QUIT_ASKING` however the asking thread ends.
struct WindowlessQuitAsking;
impl Drop for WindowlessQuitAsking {
    fn drop(&mut self) {
        WINDOWLESS_QUIT_ASKING.store(false, Ordering::SeqCst);
    }
}

#[derive(Debug, PartialEq, Eq)]
enum NoWindowQuit {
    Finalize,
    Ask,
}

/// Quit with no workspace window and an owned Host: stop it without asking only when it
/// reports no work.
fn no_window_quit(activity: &crate::host_lifecycle::Activity) -> NoWindowQuit {
    if activity.count() == 0 && !activity.unknown {
        NoWindowQuit::Finalize
    } else {
        NoWindowQuit::Ask
    }
}

/// The native confirmation for a windowless quit, naming the work that would stop.
fn windowless_quit_message(activity: &crate::host_lifecycle::Activity) -> String {
    if activity.unknown {
        return "bycoda could not check whether its Host is running work. Agents, terminals and automations it runs will stop.".into();
    }
    let counted = |count: u32, one: &str, many: &str| match count {
        0 => None,
        1 => Some(format!("1 {one}")),
        _ => Some(format!("{count} {many}")),
    };
    let work: Vec<String> = [
        counted(activity.sessions, "agent", "agents"),
        counted(activity.shells, "terminal", "terminals"),
        counted(activity.automations, "automation", "automations"),
    ]
    .into_iter()
    .flatten()
    .collect();
    format!(
        "bycoda's Host is still running {}. It will stop.",
        work.join(", ")
    )
}

/// Persist already happened in JS. Show windows so window-state doesn't save hidden.
pub fn confirm_quit(app: AppHandle) {
    if begin_finalization(&FINALIZING) {
        finalize(app);
    }
}

fn finalize(app: AppHandle) {
    crate::host_lifecycle::begin_quit();
    *QUIT_RUN.lock().unwrap_or_else(|error| error.into_inner()) = None;
    if crate::host_lifecycle::owned_pid().is_some() {
        for window in workspace_windows(&app) {
            let _ = window.hide();
        }
    }
    // Belt and braces. `RunEvent::Exit` reaps too, and it also runs before the
    // process is gone, but a macOS terminate that skips the run loop would not
    // reach it — and `kill_all`'s SIGKILL wait only works while we're alive.
    std::thread::spawn(move || {
        crate::host_lifecycle::finish_quit();
        if let Some(host) = app.try_state::<crate::pty::PtyHost>() {
            host.kill_all();
        }
        for window in workspace_windows(&app) {
            let _ = window.show();
        }
        ALLOW_EXIT.store(true, Ordering::SeqCst);
        match stored_finish() {
            #[cfg(target_os = "macos")]
            Finish::Restart => super::macos_relaunch::restart(&app),
            #[cfg(not(target_os = "macos"))]
            Finish::Restart => app.restart(),
            Finish::InstallUpdate => hand_over_update_install(&app),
            Finish::Exit => app.exit(0),
        }
    });
}

/// Ask the page that holds the downloaded package to start the installer, which exits
/// the process. If it cannot be asked or never gets there, relaunch the installed version.
fn hand_over_update_install(app: &AppHandle) {
    let owner = UPDATE_OWNER
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .take();
    let asked = owner.is_some_and(|label| {
        app.emit_to(EventTarget::webview_window(&label), UPDATE_INSTALL, ())
            .is_ok()
    });
    if asked {
        std::thread::sleep(UPDATE_INSTALL_TIMEOUT);
    }
    if begin_finalization(&UPDATE_FALLBACK) {
        log::warn!("update installer did not start; relaunching the installed version");
        app.restart();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finalization_can_only_start_once() {
        let finalizing = AtomicBool::new(false);
        assert!(begin_finalization(&finalizing));
        assert!(!begin_finalization(&finalizing));
    }

    #[test]
    fn every_finish_survives_its_stored_form() {
        for finish in [Finish::Exit, Finish::Restart, Finish::InstallUpdate] {
            assert_eq!(Finish::from_stored(finish as u8), finish);
        }
        assert_eq!(Finish::from_stored(u8::MAX), Finish::Exit);
    }

    #[test]
    fn a_windowless_quit_stops_the_host_only_when_it_reports_no_work() {
        use crate::host_lifecycle::Activity;
        assert_eq!(no_window_quit(&Activity::default()), NoWindowQuit::Finalize);
        let busy = Activity {
            automations: 1,
            ..Activity::default()
        };
        assert_eq!(no_window_quit(&busy), NoWindowQuit::Ask);
        let unknown = Activity {
            unknown: true,
            ..Activity::default()
        };
        assert_eq!(no_window_quit(&unknown), NoWindowQuit::Ask);
    }

    #[test]
    fn a_windowless_quit_names_the_work_it_would_stop() {
        use crate::host_lifecycle::Activity;
        let busy = Activity {
            sessions: 2,
            automations: 1,
            ..Activity::default()
        };
        assert_eq!(
            windowless_quit_message(&busy),
            "bycoda's Host is still running 2 agents, 1 automation. It will stop."
        );
        let unknown = Activity {
            unknown: true,
            ..Activity::default()
        };
        assert!(windowless_quit_message(&unknown).contains("could not check"));
        assert_eq!(Finish::Restart.accept_label(), "Restart");
    }
}
