//! Desktop notifications for turns that end or stall while the window is in
//! the background.
//!
//! macOS goes through `UNUserNotificationCenter` directly: the app already
//! links it for the Dock badge, it reports the real authorization state, and
//! a delegate turns a click into a jump back to the session. Linux uses the
//! freedesktop notification bus, which has no permission model. Windows uses
//! the WinRT toast API via `tauri-winrt-notification`, which likewise has no
//! runtime permission prompt: toasts are controlled from Windows Settings.

use rusqlite::OptionalExtension;
use serde::Serialize;
use tauri::{AppHandle, Manager};

/// Emitted to every window when the user clicks a notification. Payload is
/// the session id; the window that owns that session handles it.
#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
pub const CLICK_EVENT: &str = "bycoda:notification-click";

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
fn handle_click(app: &AppHandle, identifier: &str) {
    use tauri::Emitter;
    let _ = app.emit(CLICK_EVENT, identifier);
}

#[cfg(target_os = "macos")]
pub use platform::install_delegate;

/// Each platform constructs only the variants it can reach, so the lint is
/// silenced for the whole enum rather than per target.
#[allow(dead_code)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Permission {
    /// Never asked, or not yet answered.
    Prompt,
    Granted,
    /// Declined at the prompt, or alerts switched off in System Settings.
    Denied,
    /// No notification backend on this platform.
    Unsupported,
}

#[tauri::command]
pub async fn notification_permission(app: AppHandle) -> Permission {
    read_notification_permission(&app)
        .await
        .unwrap_or(platform::PERMISSION_FALLBACK)
}

/// Read-only capability and OS permission probe. Never requests permission.
#[tauri::command]
pub async fn assistant_notification_capability(app: AppHandle) -> serde_json::Value {
    serde_json::json!({"version":1,"permission":notification_permission(app).await})
}

#[tauri::command]
pub async fn request_notification_permission(app: AppHandle) -> Permission {
    ask_notification_permission(&app)
        .await
        .unwrap_or(platform::PERMISSION_FALLBACK)
}

/// An observed OS state, without the notification delivery fallback.
pub(crate) async fn read_notification_permission(app: &AppHandle) -> Option<Permission> {
    platform::permission(app).await
}

pub(crate) async fn ask_notification_permission(app: &AppHandle) -> Option<Permission> {
    platform::request_permission(app).await
}

/// Returns true only once the platform reports the banner as scheduled.
/// Foreground suppression returns false so the frontend retains its in-app cue.
#[tauri::command]
pub async fn show_notification(
    app: AppHandle,
    session_id: String,
    title: String,
    subtitle: String,
    body: String,
    sound: bool,
) -> Result<bool, String> {
    // Check every bycoda window: another workspace or the quick composer also
    // means the user is already in the app. Do not trust a webview's cached focus.
    if app
        .webview_windows()
        .into_values()
        .any(|window| window.is_focused().unwrap_or(false))
    {
        return Ok(false);
    }
    platform::show(&app, &session_id, &title, &subtitle, &body, sound)
        .await
        .map(|()| true)
}

/// Durable native receipt for a privacy-qualified Assistant notification. The
/// same canonical ID and scope never produce a second OS enqueue after an
/// unknown outcome. This owner reports OS queue acceptance, not presentation.
pub(crate) fn assistant_notification_once(
    app: &AppHandle,
    key: &str,
    scope_hash: &str,
    work: impl FnOnce() -> Result<bool, String> + Send + 'static,
) -> Result<&'static str, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|_| "Notification storage unavailable")?;
    std::fs::create_dir_all(&dir).map_err(|_| "Notification storage unavailable")?;
    assistant_notification_once_at(
        dir.join("assistant-notification-receipts-v1.db"),
        key,
        scope_hash,
        work,
    )
}
fn assistant_notification_once_at(
    file: std::path::PathBuf,
    key: &str,
    scope_hash: &str,
    work: impl FnOnce() -> Result<bool, String> + Send + 'static,
) -> Result<&'static str, String> {
    static SERIAL: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = SERIAL
        .lock()
        .map_err(|_| "Notification owner unavailable")?;
    let conn = rusqlite::Connection::open(&file).map_err(|_| "Notification storage unavailable")?;
    conn.execute_batch("PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS receipts(id TEXT PRIMARY KEY, scope_hash TEXT NOT NULL, state TEXT NOT NULL)").map_err(|_| "Notification storage unavailable")?;
    let previous: Option<(String, String)> = conn
        .query_row(
            "SELECT scope_hash,state FROM receipts WHERE id=?1",
            [key],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|_| "Notification storage unavailable")?;
    if let Some((existing, state)) = previous {
        if existing != scope_hash {
            return Err("Notification identity was reused with changed scope".into());
        }
        return match state.as_str() {
            "accepted" => Ok("accepted"),
            "pending" => Ok("unknown"),
            "suppressed" => Ok("suppressed"),
            _ => Err("Invalid notification receipt".into()),
        };
    }
    // A crash after this commit is unknown and is never replayed automatically.
    conn.execute(
        "INSERT INTO receipts(id,scope_hash,state) VALUES(?1,?2,'pending')",
        rusqlite::params![key, scope_hash],
    )
    .map_err(|_| "Notification storage unavailable")?;
    let key = key.to_owned();
    let hash = scope_hash.to_owned();
    std::thread::Builder::new().name("assistant-notification".into()).spawn(move || {
        let outcome = work();
        if let Ok(shown) = outcome {
            let state = if shown { "accepted" } else { "suppressed" };
            if let Ok(db) = rusqlite::Connection::open(file) {
                let _ = db.execute("UPDATE receipts SET state=?1 WHERE id=?2 AND scope_hash=?3 AND state='pending'", rusqlite::params![state,key,hash]);
            }
        }
    }).map_err(|_| "Notification owner acceptance is uncertain")?;
    // Native has accepted ownership; this is not OS delivery or display.
    Ok("accepted")
}
pub(crate) fn assistant_notification_status(
    app: &AppHandle,
    key: &str,
    scope_hash: &str,
) -> Result<&'static str, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|_| "Notification storage unavailable")?;
    let file = dir.join("assistant-notification-receipts-v1.db");
    if !file.exists() {
        return Ok("unknown");
    }
    let conn =
        rusqlite::Connection::open_with_flags(file, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(|_| "Notification storage unavailable")?;
    let value: Option<(String, String)> = conn
        .query_row(
            "SELECT scope_hash,state FROM receipts WHERE id=?1",
            [key],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|_| "Notification storage unavailable")?;
    match value {
        None => Ok("unknown"),
        Some((hash, _)) if hash != scope_hash => {
            Err("Notification identity was reused with changed scope".into())
        }
        Some((_, state)) if state == "accepted" => Ok("accepted"),
        Some((_, state)) if state == "suppressed" => Ok("suppressed"),
        Some((_, state)) if state == "pending" => Ok("unknown"),
        _ => Err("Invalid notification receipt".into()),
    }
}

/// Opens the app's page in the OS notification settings, where the user can
/// re-enable alerts after declining the prompt.
#[tauri::command]
pub fn open_notification_settings(app: AppHandle) -> Result<(), String> {
    platform::open_settings(&app)
}

/// How loudly to ask for the taskbar button's attention.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Flash {
    None,
    /// A few flashes, then the button stays highlighted.
    Info,
    /// Flashes until the window is brought forward.
    Critical,
}

/// Windows taskbar signal: an overlay badge with the number of sessions that
/// need the user, plus an optional flash. Tauri's `set_badge_count` is not
/// supported on Windows, so the badge is drawn here and handed to
/// `set_overlay_icon`. Other platforms use the Dock badge command instead.
/// A flash is skipped by the windowing layer while the window is active.
#[tauri::command]
pub fn set_taskbar_attention(
    #[allow(unused_variables)] window: tauri::WebviewWindow,
    #[allow(unused_variables)] count: u32,
    #[allow(unused_variables)] flash: Flash,
) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use tauri::image::Image;
        use tauri::UserAttentionType;
        let icon = if count > 0 {
            Some(Image::new_owned(badge_rgba(count)?, BADGE_SIZE, BADGE_SIZE))
        } else {
            None
        };
        window
            .set_overlay_icon(icon)
            .map_err(|err| err.to_string())?;
        let attention = match flash {
            Flash::None => return Ok(()),
            Flash::Info => UserAttentionType::Informational,
            Flash::Critical => UserAttentionType::Critical,
        };
        window
            .request_user_attention(Some(attention))
            .map_err(|err| err.to_string())?;
    }
    Ok(())
}

#[cfg(any(target_os = "windows", test))]
const BADGE_SIZE: u32 = 32;

/// Pre-rendered Segoe UI badges, with optical padding and antialiased edges.
/// Embedding the atlas keeps rendering independent of installed fonts, theme,
/// and display settings. Regenerate with scripts/build/generate-taskbar-badges.ps1.
#[cfg(any(target_os = "windows", test))]
fn badge_rgba(count: u32) -> Result<Vec<u8>, String> {
    use std::sync::OnceLock;
    static ATLAS: OnceLock<Result<image::RgbaImage, String>> = OnceLock::new();
    if count == 0 {
        return Ok(vec![0; (BADGE_SIZE * BADGE_SIZE * 4) as usize]);
    }
    let atlas = ATLAS.get_or_init(|| {
        image::load_from_memory(include_bytes!("../icons/taskbar-badges.png"))
            .map(|image| image.into_rgba8())
            .map_err(|error| format!("Could not decode taskbar badges: {error}"))
    });
    let atlas = atlas.as_ref().map_err(Clone::clone)?;
    let slot = count.min(10) - 1;
    Ok(
        image::imageops::crop_imm(atlas, slot * BADGE_SIZE, 0, BADGE_SIZE, BADGE_SIZE)
            .to_image()
            .into_raw(),
    )
}

#[cfg(test)]
mod badge_tests {
    use super::{badge_rgba, BADGE_SIZE};

    #[test]
    fn every_badge_has_transparent_padding_and_smooth_edges() {
        for count in 1..=10 {
            let pixels = badge_rgba(count).unwrap();
            assert_eq!(pixels.len(), (BADGE_SIZE * BADGE_SIZE * 4) as usize);
            let row = (BADGE_SIZE * 4) as usize;
            assert!(pixels[..row].iter().all(|&byte| byte == 0));
            assert!(pixels[pixels.len() - row..].iter().all(|&byte| byte == 0));
            assert!(pixels
                .as_chunks::<4>()
                .0
                .iter()
                .any(|pixel| pixel[3] > 0 && pixel[3] < 255));
            assert!(pixels.as_chunks::<4>().0.contains(&[255, 255, 255, 255]));
        }
    }

    #[test]
    fn zero_clears_and_counts_above_nine_share_the_overflow_badge() {
        assert!(badge_rgba(0).unwrap().iter().all(|&byte| byte == 0));
        assert_ne!(badge_rgba(1).unwrap(), badge_rgba(2).unwrap());
        assert_ne!(badge_rgba(9).unwrap(), badge_rgba(10).unwrap());
        assert_eq!(badge_rgba(10).unwrap(), badge_rgba(u32::MAX).unwrap());
    }
}
#[cfg(target_os = "macos")]
mod platform {
    use std::cell::RefCell;
    use std::ptr::NonNull;
    use std::sync::mpsc;
    use std::time::Duration;

    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::{Bool, NSObject, NSObjectProtocol, ProtocolObject};
    use objc2::{define_class, AnyThread, DefinedClass, MainThreadMarker};
    use objc2_foundation::{NSArray, NSError, NSSet, NSString};
    use objc2_user_notifications::{
        UNAlertStyle, UNAuthorizationOptions, UNAuthorizationStatus, UNMutableNotificationContent,
        UNNotification, UNNotificationAction, UNNotificationActionOptions, UNNotificationCategory,
        UNNotificationCategoryOptions, UNNotificationPresentationOptions, UNNotificationRequest,
        UNNotificationResponse, UNNotificationSetting, UNNotificationSettings, UNNotificationSound,
        UNUserNotificationCenter, UNUserNotificationCenterDelegate,
    };
    use tauri::AppHandle;

    use super::Permission;

    /// Request identifiers carry the session so a click can find it without
    /// touching `userInfo`. Each request gets a fresh suffix: reusing one
    /// replaces the previous banner, and macOS drops replacements that land
    /// while the app is frontmost.
    const ID_PREFIX: &str = "session:";

    fn request_identifier(session_id: &str) -> String {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        format!("{ID_PREFIX}{session_id}/{nanos}")
    }

    fn session_from_identifier(identifier: &str) -> Option<&str> {
        let rest = identifier.strip_prefix(ID_PREFIX)?;
        Some(rest.split('/').next().unwrap_or(rest))
    }

    /// Category with a single "Show" button, so the banner offers the jump
    /// explicitly instead of relying on a click on the body.
    const CATEGORY: &str = "bycoda.session";
    const SHOW_ACTION: &str = "bycoda.session.show";

    fn options() -> UNAuthorizationOptions {
        UNAuthorizationOptions::Alert
            | UNAuthorizationOptions::Sound
            | UNAuthorizationOptions::Badge
    }

    fn map_permission(
        authorization: UNAuthorizationStatus,
        alert_setting: UNNotificationSetting,
        alert_style: UNAlertStyle,
    ) -> Permission {
        match authorization {
            UNAuthorizationStatus::NotDetermined => Permission::Prompt,
            UNAuthorizationStatus::Denied => Permission::Denied,
            // Authorization alone does not guarantee a visible alert on
            // macOS: users can leave alerts enabled but select no alert style.
            _ if alert_setting == UNNotificationSetting::Disabled
                || alert_style == UNAlertStyle::None =>
            {
                Permission::Denied
            }
            _ => Permission::Granted,
        }
    }

    fn map_settings(settings: &UNNotificationSettings) -> Permission {
        map_permission(
            settings.authorizationStatus(),
            settings.alertSetting(),
            settings.alertStyle(),
        )
    }

    /// Completion handlers run on a UN background queue. The ObjC objects
    /// are released before any `.await` so the command future stays `Send`;
    /// only the channel crosses into the async runtime.
    fn query_permission() -> mpsc::Receiver<Permission> {
        let (tx, rx) = mpsc::channel();
        let handler = RcBlock::new(move |settings: NonNull<UNNotificationSettings>| {
            let settings = unsafe { settings.as_ref() };
            let _ = tx.send(map_settings(settings));
        });
        UNUserNotificationCenter::currentNotificationCenter()
            .getNotificationSettingsWithCompletionHandler(&handler);
        rx
    }

    fn start_request() -> mpsc::Receiver<()> {
        let (tx, rx) = mpsc::channel();
        let handler = RcBlock::new(move |_granted: Bool, _error: *mut NSError| {
            let _ = tx.send(());
        });
        UNUserNotificationCenter::currentNotificationCenter()
            .requestAuthorizationWithOptions_completionHandler(options(), &handler);
        rx
    }

    /// A dispatch still unanswered by now has already lost to the in-app cue,
    /// so the caller gives up rather than leaving the turn silent.
    const DISPATCH_TIMEOUT: Duration = Duration::from_secs(5);

    /// `None` waits indefinitely, which only the permission prompt needs: its
    /// handler does not run until the user answers the system dialog. Every
    /// read-only query is bounded, because callers park a thread on it.
    async fn wait<T: Send + 'static>(
        rx: mpsc::Receiver<T>,
        timeout: Option<Duration>,
    ) -> Option<T> {
        tauri::async_runtime::spawn_blocking(move || match timeout {
            Some(timeout) => rx.recv_timeout(timeout).ok(),
            None => rx.recv().ok(),
        })
        .await
        .ok()
        .flatten()
    }

    pub(super) const PERMISSION_FALLBACK: Permission = Permission::Denied;

    pub(super) async fn permission(_app: &AppHandle) -> Option<Permission> {
        wait(query_permission(), Some(DISPATCH_TIMEOUT)).await
    }

    pub(super) async fn request_permission(app: &AppHandle) -> Option<Permission> {
        wait(start_request(), None).await;
        permission(app).await
    }

    /// Hands the request to the center and reports what its completion
    /// handler says. Authorization is settled before this runs, so an
    /// undetermined status never turns a finished turn into a system prompt.
    fn start_show(
        session_id: &str,
        title: &str,
        subtitle: &str,
        body: &str,
        sound: bool,
    ) -> mpsc::Receiver<Result<(), String>> {
        let content = UNMutableNotificationContent::new();
        content.setTitle(&NSString::from_str(title));
        content.setSubtitle(&NSString::from_str(subtitle));
        content.setBody(&NSString::from_str(body));
        content.setCategoryIdentifier(&NSString::from_str(CATEGORY));
        if sound {
            content.setSound(Some(&UNNotificationSound::defaultSound()));
        }
        let identifier = NSString::from_str(&request_identifier(session_id));
        let request = UNNotificationRequest::requestWithIdentifier_content_trigger(
            &identifier,
            &content,
            None,
        );
        let (tx, rx) = mpsc::channel();
        let handler = RcBlock::new(move |error: *mut NSError| {
            let result = match NonNull::new(error) {
                Some(error) => Err(format!("notification rejected: {}", unsafe {
                    error.as_ref()
                })),
                None => Ok(()),
            };
            let _ = tx.send(result);
        });
        UNUserNotificationCenter::currentNotificationCenter()
            .addNotificationRequest_withCompletionHandler(&request, Some(&handler));
        rx
    }

    pub(super) async fn show(
        _app: &AppHandle,
        session_id: &str,
        title: &str,
        subtitle: &str,
        body: &str,
        sound: bool,
    ) -> Result<(), String> {
        // Asked here rather than trusted from the frontend, whose cached
        // permission goes stale when alerts are switched off in System
        // Settings and whose badge-only case the center accepts silently.
        if wait(query_permission(), Some(DISPATCH_TIMEOUT)).await != Some(Permission::Granted) {
            return Err("notifications are not authorized".into());
        }
        wait(
            start_show(session_id, title, subtitle, body, sound),
            Some(DISPATCH_TIMEOUT),
        )
        .await
        .unwrap_or_else(|| Err("notification dispatch timed out".into()))
    }

    pub(super) fn open_settings(app: &AppHandle) -> Result<(), String> {
        let url = format!(
            "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id={}",
            app.config().identifier
        );
        std::process::Command::new("open")
            .arg(url)
            .spawn()
            .map(|mut child| {
                std::thread::spawn(move || {
                    let _ = child.wait();
                });
            })
            .map_err(|err| err.to_string())
    }

    struct DelegateIvars {
        app: AppHandle,
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[name = "BycodaNotificationDelegate"]
        #[ivars = DelegateIvars]
        struct Delegate;

        unsafe impl NSObjectProtocol for Delegate {}

        unsafe impl UNUserNotificationCenterDelegate for Delegate {
            /// macOS calls this when a notification arrives in the foreground.
            /// The app may have gained focus after scheduling; retain in-app
            /// attention without a duplicate system banner or sound.
            #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
            fn will_present(
                &self,
                _center: &UNUserNotificationCenter,
                _notification: &UNNotification,
                completion: &block2::DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
            ) {
                completion.call((UNNotificationPresentationOptions::empty(),));
            }

            #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
            fn did_receive(
                &self,
                _center: &UNUserNotificationCenter,
                response: &UNNotificationResponse,
                completion: &block2::DynBlock<dyn Fn()>,
            ) {
                let identifier = response.notification().request().identifier().to_string();
                if let Some(session_id) = session_from_identifier(&identifier) {
                    super::handle_click(&self.ivars().app, session_id);
                }
                completion.call(());
            }
        }
    );

    thread_local! {
        static DELEGATE: RefCell<Option<Retained<Delegate>>> = const { RefCell::new(None) };
    }

    /// Must run on the main thread once the app is ready; the center keeps a
    /// weak reference, so the delegate is retained here for the app lifetime.
    pub fn install_delegate(app: &AppHandle) {
        if MainThreadMarker::new().is_none() {
            return;
        }
        let delegate = Delegate::alloc().set_ivars(DelegateIvars { app: app.clone() });
        let delegate: Retained<Delegate> = unsafe { objc2::msg_send![super(delegate), init] };
        let center = UNUserNotificationCenter::currentNotificationCenter();
        center.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        DELEGATE.with(|slot| *slot.borrow_mut() = Some(delegate));

        let show = UNNotificationAction::actionWithIdentifier_title_options(
            &NSString::from_str(SHOW_ACTION),
            &NSString::from_str("Show"),
            UNNotificationActionOptions::Foreground,
        );
        let category =
            UNNotificationCategory::categoryWithIdentifier_actions_intentIdentifiers_options(
                &NSString::from_str(CATEGORY),
                &NSArray::from_retained_slice(&[show]),
                &NSArray::new(),
                UNNotificationCategoryOptions::empty(),
            );
        center.setNotificationCategories(&NSSet::from_retained_slice(&[category]));
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use objc2::runtime::AnyProtocol;
        use objc2::{sel, ClassType};

        #[test]
        fn a_bounded_wait_gives_up_when_the_handler_never_answers() {
            // The sender stays alive, like a center whose handler never runs.
            let (_tx, rx) = mpsc::channel::<Permission>();
            let answer = tauri::async_runtime::block_on(wait(rx, Some(Duration::from_millis(20))));
            assert_eq!(answer, None);
        }

        #[test]
        fn identifier_round_trips_the_session() {
            let id = request_identifier("549ae7ac");
            assert_eq!(session_from_identifier(&id), Some("549ae7ac"));
            assert_eq!(session_from_identifier("other"), None);
        }

        #[test]
        fn permission_requires_a_visible_alert_style() {
            assert_eq!(
                map_permission(
                    UNAuthorizationStatus::Authorized,
                    UNNotificationSetting::Enabled,
                    UNAlertStyle::None,
                ),
                Permission::Denied,
            );
            assert_eq!(
                map_permission(
                    UNAuthorizationStatus::Authorized,
                    UNNotificationSetting::Enabled,
                    UNAlertStyle::Banner,
                ),
                Permission::Granted,
            );
        }

        #[test]
        fn wait_reports_what_the_completion_handler_sent() {
            let (tx, rx) = mpsc::channel();
            tx.send(Err::<(), String>("rejected".into())).unwrap();
            let got = tauri::async_runtime::block_on(wait(rx, None));
            assert_eq!(got, Some(Err("rejected".into())));
        }

        #[test]
        fn wait_gives_up_when_the_completion_handler_never_runs() {
            let (tx, rx) = mpsc::channel::<Result<(), String>>();
            let got = tauri::async_runtime::block_on(wait(rx, Some(Duration::from_millis(20))));
            assert_eq!(got, None);
            drop(tx);
        }

        #[test]
        fn delegate_registers_protocol_methods() {
            let cls = Delegate::class();
            let proto =
                AnyProtocol::get(c"UNUserNotificationCenterDelegate").expect("protocol loaded");
            assert!(cls.conforms_to(proto));
            assert!(cls.responds_to(sel!(
                userNotificationCenter:willPresentNotification:withCompletionHandler:
            )));
            assert!(cls.responds_to(sel!(
                userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:
            )));
        }
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use tauri::AppHandle;

    use super::Permission;

    pub(super) const PERMISSION_FALLBACK: Permission = Permission::Granted;

    pub(super) async fn permission(_app: &AppHandle) -> Option<Permission> {
        None
    }

    pub(super) async fn request_permission(app: &AppHandle) -> Option<Permission> {
        permission(app).await
    }

    pub(super) async fn show(
        app: &AppHandle,
        session_id: &str,
        title: &str,
        subtitle: &str,
        body: &str,
        sound: bool,
    ) -> Result<(), String> {
        let mut notification = notify_rust::Notification::new();
        notification
            .appname("bycoda")
            .summary(&format!("{title}: {subtitle}"))
            // The body is agent output; servers render it as markup.
            .body(&escape_markup(body))
            .icon("bycoda")
            // Servers only report the click when a "default" action exists.
            .action("default", "Show");
        if sound {
            notification.sound_name("message-new-instant");
        }
        let handle = notification
            .show_async()
            .await
            .map_err(|err| err.to_string())?;
        let app = app.clone();
        let session_id = session_id.to_string();
        tauri::async_runtime::spawn(async move {
            handle
                .wait_for_action_async(|action| {
                    if action.is_default_action() {
                        super::handle_click(&app, &session_id);
                    }
                })
                .await;
        });
        Ok(())
    }

    /// The freedesktop spec parses the body as a subset of HTML.
    fn escape_markup(text: &str) -> String {
        let mut out = String::with_capacity(text.len());
        for ch in text.chars() {
            match ch {
                '&' => out.push_str("&amp;"),
                '<' => out.push_str("&lt;"),
                '>' => out.push_str("&gt;"),
                _ => out.push(ch),
            }
        }
        out
    }

    pub(super) fn open_settings(_app: &AppHandle) -> Result<(), String> {
        Err("no notification settings page on this platform".into())
    }

    #[cfg(test)]
    mod tests {
        use super::escape_markup;

        #[test]
        fn escapes_markup_in_bodies() {
            assert_eq!(
                escape_markup("<b>x</b> & y"),
                "&lt;b&gt;x&lt;/b&gt; &amp; y"
            );
        }
    }
}

#[cfg(target_os = "windows")]
mod platform {
    use tauri::AppHandle;

    use super::{handle_click, Permission};

    /// Action payload for the explicit "Show" button. The body click carries
    /// no arguments, so the session id is also captured in the activation
    /// closure; the payload is a fallback for routing, not the primary path.
    /// Reminder identifiers (`reminder:<session>:<due>`) flow through the
    /// same path and are routed by `handle_click`.
    const SHOW_ACTION_PREFIX: &str = "show:";

    /// Wraps the session id in the "Show" button's activation payload.
    fn show_action(session_id: &str) -> String {
        format!("{SHOW_ACTION_PREFIX}{session_id}")
    }

    /// Reads the session id back out of a "Show" button payload.
    fn session_from_action(action: &str) -> Option<&str> {
        action.strip_prefix(SHOW_ACTION_PREFIX)
    }

    /// Collapses the WinRT setting onto the frontend's decision. Only
    /// `Enabled` is unblocked; `None` is "could not ask" and defers to the
    /// dispatch.
    fn blocked_from_setting(
        setting: Option<windows::UI::Notifications::NotificationSetting>,
    ) -> Option<bool> {
        use windows::UI::Notifications::NotificationSetting;
        match setting {
            Some(NotificationSetting::Enabled) => Some(false),
            // DisabledForApplication / ForUser / ByGroupPolicy / ByManifest.
            Some(_) => Some(true),
            None => None,
        }
    }

    /// Whether Windows blocks toasts for this AppUserModelID. `None` means the
    /// system could not be asked — an unknown ID (`tauri dev` before the
    /// shortcut exists) or a WinRT failure — and the dispatch itself decides.
    fn toasts_blocked(app_id: &str) -> Option<bool> {
        use windows::core::HSTRING;
        use windows::UI::Notifications::ToastNotificationManager;
        let notifier =
            ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(app_id)).ok()?;
        blocked_from_setting(notifier.Setting().ok())
    }

    pub(super) const PERMISSION_FALLBACK: Permission = Permission::Granted;

    /// Asks the toast system, which reflects the per-app toggle, the user-wide
    /// switch and group policy.
    pub(super) async fn permission(app: &AppHandle) -> Option<Permission> {
        let app_id = app.config().identifier.clone();
        let blocked = tauri::async_runtime::spawn_blocking(move || toasts_blocked(&app_id))
            .await
            .ok()
            .flatten();
        blocked.map(|blocked| {
            if blocked {
                Permission::Denied
            } else {
                Permission::Granted
            }
        })
    }

    pub(super) async fn request_permission(app: &AppHandle) -> Option<Permission> {
        // Windows has no authorization dialog; Settings owns the decision.
        permission(app).await
    }

    pub(super) async fn show(
        app: &AppHandle,
        session_id: &str,
        title: &str,
        subtitle: &str,
        body: &str,
        sound: bool,
    ) -> Result<(), String> {
        // `Toast` is `!Send`, so construct and dispatch it inside the blocking
        // thread; only owned `Send` data crosses into the closure.
        let app = app.clone();
        let app_id = app.config().identifier.clone();
        let session_id = session_id.to_string();
        let title = title.to_string();
        let subtitle = subtitle.to_string();
        let body = body.to_string();
        tauri::async_runtime::spawn_blocking(move || {
            show_blocking(&app, &app_id, &session_id, &title, &subtitle, &body, sound)
        })
        .await
        .map_err(|err| err.to_string())?
    }

    /// Dispatches on the blocking thread a `Toast` needs, honouring a Windows
    /// block first so the caller's in-app cue stands in when no banner shows.
    fn show_blocking(
        app: &AppHandle,
        app_id: &str,
        session_id: &str,
        title: &str,
        subtitle: &str,
        body: &str,
        sound: bool,
    ) -> Result<(), String> {
        use tauri_winrt_notification::Toast;

        if toasts_blocked(app_id) == Some(true) {
            return Err("notifications are disabled in Windows settings".into());
        }

        // Installed NSIS builds resolve the bundle identifier through the
        // Start Menu shortcut's AppUserModelID. `tauri dev` has no shortcut,
        // so fall back to the PowerShell host ID (wrong branding, but visible)
        // when the real ID fails.
        match show_with_app_id(app, app_id, session_id, title, subtitle, body, sound) {
            Ok(()) => Ok(()),
            Err(first) if app_id != Toast::POWERSHELL_APP_ID => show_with_app_id(
                app,
                Toast::POWERSHELL_APP_ID,
                session_id,
                title,
                subtitle,
                body,
                sound,
            )
            .map_err(|fallback| format!("{first}; dev fallback: {fallback}")),
            Err(first) => Err(first),
        }
    }

    /// Builds and shows one toast under `app_id`, wiring the "Show" button to
    /// the shared click router.
    fn show_with_app_id(
        app: &AppHandle,
        app_id: &str,
        session_id: &str,
        title: &str,
        subtitle: &str,
        body: &str,
        sound: bool,
    ) -> Result<(), String> {
        use tauri_winrt_notification::{Sound, Toast};

        let app = app.clone();
        let owned_session = session_id.to_string();
        let sound = if sound { Some(Sound::Default) } else { None };
        // The default icon comes from the AppUserModelID registration; an
        // explicit icon needs an absolute non-UNC path and is left out for v1.
        Toast::new(app_id)
            .title(title)
            .text1(subtitle)
            .text2(body)
            .sound(sound)
            .add_button("Show", &show_action(session_id))
            .on_activated(move |action| {
                let session = action
                    .as_deref()
                    .and_then(session_from_action)
                    .unwrap_or(&owned_session)
                    .to_string();
                handle_click(&app, session.as_str());
                Ok(())
            })
            .show()
            .map_err(|err| err.to_string())
    }

    /// Opens Settings > System > Notifications, where the per-app toggle lives.
    pub(super) fn open_settings(_app: &AppHandle) -> Result<(), String> {
        crate::privacy_settings::open_notifications()
    }

    #[cfg(test)]
    mod tests {
        use windows::UI::Notifications::NotificationSetting;

        use super::{blocked_from_setting, session_from_action, show_action};

        #[test]
        fn show_action_round_trips_the_session() {
            let action = show_action("549ae7ac");
            assert_eq!(session_from_action(&action), Some("549ae7ac"));
            assert_eq!(session_from_action("other"), None);
        }

        #[test]
        fn show_action_preserves_reminder_identifiers() {
            let action = show_action("reminder:549ae7ac:1700000000");
            assert_eq!(
                session_from_action(&action),
                Some("reminder:549ae7ac:1700000000")
            );
        }

        #[test]
        fn only_an_enabled_setting_is_unblocked() {
            assert_eq!(
                blocked_from_setting(Some(NotificationSetting::Enabled)),
                Some(false)
            );
            assert_eq!(
                blocked_from_setting(Some(NotificationSetting::DisabledForApplication)),
                Some(true)
            );
            assert_eq!(
                blocked_from_setting(Some(NotificationSetting::DisabledForUser)),
                Some(true)
            );
            assert_eq!(
                blocked_from_setting(Some(NotificationSetting::DisabledByGroupPolicy)),
                Some(true)
            );
            assert_eq!(blocked_from_setting(None), None);
        }
    }
}

#[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
mod platform {
    use tauri::AppHandle;

    use super::Permission;

    pub(super) const PERMISSION_FALLBACK: Permission = Permission::Unsupported;

    pub(super) async fn permission(_app: &AppHandle) -> Option<Permission> {
        None
    }

    pub(super) async fn request_permission(app: &AppHandle) -> Option<Permission> {
        permission(app).await
    }

    pub(super) async fn show(
        _app: &AppHandle,
        _session_id: &str,
        _title: &str,
        _subtitle: &str,
        _body: &str,
        _sound: bool,
    ) -> Result<(), String> {
        Err("notifications are not supported on this platform".into())
    }

    pub(super) fn open_settings(_app: &AppHandle) -> Result<(), String> {
        Err("notifications are not supported on this platform".into())
    }
}

#[cfg(test)]
mod assistant_receipt_tests {
    use super::*;
    #[test]
    fn pending_receipt_never_replays_and_final_acceptance_is_durable() {
        let directory =
            std::env::temp_dir().join(format!("bycoda-notification-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&directory).unwrap();
        let file = directory.join("receipts.db");
        let (release, wait) = std::sync::mpsc::channel();
        let (started, entered) = std::sync::mpsc::channel();
        assert_eq!(
            assistant_notification_once_at(file.clone(), "event", "scope", move || {
                started.send(()).unwrap();
                wait.recv().unwrap();
                Ok(true)
            })
            .unwrap(),
            "accepted"
        );
        entered.recv().unwrap();
        assert_eq!(
            assistant_notification_once_at(file.clone(), "event", "scope", || panic!("replayed"))
                .unwrap(),
            "unknown"
        );
        assert!(
            assistant_notification_once_at(file.clone(), "event", "changed", || Ok(true)).is_err()
        );
        release.send(()).unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
        loop {
            let db = rusqlite::Connection::open(&file).unwrap();
            let state: String = db
                .query_row("SELECT state FROM receipts WHERE id='event'", [], |row| {
                    row.get(0)
                })
                .unwrap();
            if state == "accepted" {
                break;
            }
            assert!(std::time::Instant::now() < deadline);
            std::thread::yield_now();
        }
        assert_eq!(
            assistant_notification_once_at(file.clone(), "event", "scope", || panic!("replayed"))
                .unwrap(),
            "accepted"
        );
        assert_eq!(
            assistant_notification_once_at(file.clone(), "suppressed", "scope", || Ok(false))
                .unwrap(),
            "accepted"
        );
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
        loop {
            let db = rusqlite::Connection::open(&file).unwrap();
            let state: String = db
                .query_row(
                    "SELECT state FROM receipts WHERE id='suppressed'",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            if state == "suppressed" {
                break;
            }
            assert!(std::time::Instant::now() < deadline);
            std::thread::yield_now();
        }
        assert_eq!(
            assistant_notification_once_at(file.clone(), "suppressed", "scope", || panic!(
                "replayed"
            ))
            .unwrap(),
            "suppressed"
        );
        std::fs::remove_dir_all(directory).unwrap();
    }
}
