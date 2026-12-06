//! Blocking native work runs on a worker thread that outlives its IPC waiter.
//!
//! The Host owns every durable store, so there is no window barrier to qualify
//! any more. The admission is kept as a thin wrapper so the file, attachment and
//! quick-composer commands keep one call shape.

mod admitted_work;
pub(crate) use admitted_work::run as run_admitted_blocking;

/// A reloaded page is a new consumer: retire the old page's subscriptions,
/// control issuer and drag hint here, as window destruction does.
pub(crate) fn on_page_load(
    webview: &tauri::Webview,
    payload: &tauri::webview::PageLoadPayload<'_>,
) {
    use tauri::Manager;
    if !matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
        return;
    }
    let app = webview.app_handle();
    // A reload skips React cleanups, so the old page's local preview child WebViews would
    // outlive it. They live in main-thread state, so retire them there.
    let label = webview.window().label().to_owned();
    let _ = app.run_on_main_thread(move || crate::local_browser_preview::detach_window(&label));
    if let Some(remote) = app.try_state::<crate::remote::RemoteConnections>() {
        remote.detach_window(webview.window().label());
    }
    if let Some(issuer) = crate::control::receipts::page_reloaded(webview) {
        crate::window_transfer::page_reloaded(app, webview.window().label());
        crate::control::page_reloaded(app, &issuer);
        crate::session_window_ownership::release_issuer(&issuer);
    }
}

/// Proof that a native operation was started for a window. It carries no state.
pub(crate) struct NativeWriteAdmission;

impl NativeWriteAdmission {
    /// Returns the operation outcome unchanged.
    pub(crate) fn finish<T>(self, outcome: Result<T, String>) -> Result<T, String> {
        outcome
    }
}

/// Admits a window-scoped native file or buffer operation.
pub(crate) fn admit_window_buffers<W: ?Sized>(_window: &W) -> Result<NativeWriteAdmission, String> {
    Ok(NativeWriteAdmission)
}
