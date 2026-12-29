//! Native tray actions for hidden windows, recent sessions and availability.

use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, sync::Mutex};
use tauri::menu::{CheckMenuItemBuilder, MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::tray::TrayIconBuilder;
#[cfg(windows)]
use tauri::tray::{MouseButton, MouseButtonState, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};

const SHOW: &str = "tray_show";
const QUIT: &str = "tray_quit";
const NOTIFICATIONS: &str = "tray_notifications";
const SESSION_PREFIX: &str = "tray_session_";
const OPEN_EVENT: &str = "bycoda:tray-open-session";
const PRESENCE_REFRESH: &str = "tray_presence_refresh";
const PRESENCE_PREFIX: &str = "tray_presence_choice_";

#[cfg(windows)]
pub(crate) mod windows;

#[cfg(windows)]
fn windows_tray_icon_size(width: i32, height: i32) -> Option<(u32, u32, u32)> {
    let width = u32::try_from(width).ok().filter(|value| *value > 0)?;
    let height = u32::try_from(height).ok().filter(|value| *value > 0)?;
    let source = [16, 20, 24, 32, 40, 48, 64]
        .into_iter()
        .find(|size| *size >= width.max(height))?;
    Some((width, height, source))
}

#[cfg(windows)]
fn windows_tray_icon_for_size(width: i32, height: i32) -> Option<tauri::image::Image<'static>> {
    let (width, height, source) = windows_tray_icon_size(width, height)?;
    let bytes: &[u8] = match source {
        16 => include_bytes!("../icons/windows/16.png"),
        20 => include_bytes!("../icons/windows/20.png"),
        24 => include_bytes!("../icons/windows/24.png"),
        32 => include_bytes!("../icons/windows/32.png"),
        40 => include_bytes!("../icons/windows/40.png"),
        48 => include_bytes!("../icons/windows/48.png"),
        64 => include_bytes!("../icons/windows/64.png"),
        _ => return None,
    };
    let decoded = image::load_from_memory(bytes).ok()?.into_rgba8();
    if decoded.dimensions() != (source, source) {
        return None;
    }
    let pixels = if (width, height) == (source, source) {
        decoded
    } else {
        // Nonstandard metrics scale once from the next larger optical asset.
        image::imageops::resize(
            &decoded,
            width,
            height,
            image::imageops::FilterType::Lanczos3,
        )
    };
    Some(tauri::image::Image::new_owned(
        pixels.into_raw(),
        width,
        height,
    ))
}

#[cfg(windows)]
fn windows_tray_icon() -> Option<tauri::image::Image<'static>> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_CXSMICON, SM_CYSMICON};
    // SAFETY: GetSystemMetrics reads system values and takes no pointers.
    let (width, height) = unsafe { (GetSystemMetrics(SM_CXSMICON), GetSystemMetrics(SM_CYSMICON)) };
    windows_tray_icon_for_size(width, height)
}

#[derive(Clone, Deserialize, Debug)]
#[serde(default, rename_all = "camelCase")]
pub struct PresenceLabels {
    availability: String,
    here: String,
    away: String,
    dnd: String,
    idle: String,
    offline: String,
    pending: String,
    failed: String,
    retry: String,
    refresh: String,
    setup_incomplete: String,
    read_failed: String,
}
impl Default for PresenceLabels {
    fn default() -> Self {
        Self {
            availability: "Availability".into(),
            here: "Here".into(),
            away: "Away".into(),
            dnd: "Do not disturb".into(),
            idle: "Idle".into(),
            offline: "Offline".into(),
            pending: "Updating…".into(),
            failed: "Not confirmed".into(),
            retry: "Retry".into(),
            refresh: "Refresh".into(),
            setup_incomplete: "Finish Assistant setup".into(),
            read_failed: "Could not refresh availability".into(),
        }
    }
}

fn presence_hint<'a>(
    presence: &crate::assistant_presence::View,
    labels: &'a PresenceLabels,
) -> Option<&'a str> {
    if presence.pending || presence.write_error {
        return None;
    }
    if presence.status_error {
        return Some(&labels.read_failed);
    }
    if presence
        .status
        .as_ref()
        .is_some_and(|status| !status.setup_complete)
    {
        return Some(&labels.setup_incomplete);
    }
    None
}

#[cfg(test)]
fn presence_notice_labels<'a>(
    presence: &crate::assistant_presence::View,
    labels: &'a PresenceLabels,
) -> Vec<&'a str> {
    let mut notes = Vec::new();
    if presence.pending {
        notes.push(labels.pending.as_str());
    }
    if presence.write_error {
        notes.push(labels.failed.as_str());
    }
    if let Some(hint) = presence_hint(presence, labels) {
        notes.push(hint);
    }
    notes
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SessionStatus {
    Working,
    Input,
    Done,
    Active,
    Retrying,
    Failed,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionRow {
    pub(crate) id: String,
    pub(crate) key: String,
    pub(crate) label: String,
    pub(crate) status: SessionStatus,
    pub(crate) updated_at: u64,
    pub(crate) owned: bool,
}

#[derive(Clone, Deserialize)]
pub struct Labels {
    recent: String,
    empty: String,
    working: String,
    input: String,
    done: String,
    active: String,
    #[serde(default = "failed_label")]
    failed: String,
    #[serde(default = "retrying_label")]
    retrying: String,
    notifications: String,
    #[serde(default)]
    presence: PresenceLabels,
}

impl Default for Labels {
    fn default() -> Self {
        Self {
            recent: "Last sessions".into(),
            empty: "No recent sessions".into(),
            working: "Working".into(),
            input: "Needs input".into(),
            done: "Done".into(),
            active: "Active".into(),
            failed: failed_label(),
            retrying: retrying_label(),
            notifications: "Notifications".into(),
            presence: PresenceLabels::default(),
        }
    }
}

fn failed_label() -> String {
    "Failed".into()
}
fn retrying_label() -> String {
    "Retrying".into()
}

#[derive(Default)]
struct TrayState {
    windows: BTreeMap<String, Vec<SessionRow>>,
    // Opaque menu IDs avoid interpreting session/title content as actions.
    targets: BTreeMap<String, (String, String)>,
    generation: u64,
    labels: Labels,
    /// What the installed menu shows; an update that changes none of it (only
    /// timestamps, say) skips rebuilding the native menu.
    rendered: Option<String>,
    presence: crate::assistant_presence::View,
    presence_targets: BTreeMap<String, (String, crate::assistant_presence::Choice)>,
    #[cfg(windows)]
    parked: windows::ParkedWindows,
}

fn merged_rows(windows: &BTreeMap<String, Vec<SessionRow>>) -> Vec<(String, SessionRow)> {
    let mut rows: BTreeMap<String, (String, SessionRow)> = BTreeMap::new();
    for (window, snapshot) in windows {
        for row in snapshot {
            let replace = rows.get(&row.key).is_none_or(|(_, current)| {
                (row.owned && !current.owned)
                    || (row.owned == current.owned && row.updated_at > current.updated_at)
            });
            if replace {
                rows.insert(row.key.clone(), (window.clone(), row.clone()));
            }
        }
    }
    let rank = |status| match status {
        SessionStatus::Input => 0,
        SessionStatus::Failed => 1,
        SessionStatus::Retrying => 2,
        SessionStatus::Working => 3,
        SessionStatus::Done => 4,
        SessionStatus::Active => 5,
    };
    let mut rows: Vec<_> = rows.into_values().collect();
    rows.sort_by(|a, b| {
        rank(a.1.status)
            .cmp(&rank(b.1.status))
            .then(b.1.updated_at.cmp(&a.1.updated_at))
            .then(a.1.key.cmp(&b.1.key))
    });
    rows
}

fn compact_label(label: &str) -> String {
    let mut chars = label.chars().filter(|c| !c.is_control());
    let mut text: String = chars.by_ref().take(100).collect();
    if chars.next().is_some() {
        text.pop();
        text.push('…');
    }
    text
}

fn visible_rows(rows: Vec<(String, SessionRow)>) -> Vec<(String, SessionRow)> {
    let mut idle = 0;
    rows.into_iter()
        .filter(|(_, row)| {
            if matches!(row.status, SessionStatus::Done | SessionStatus::Active) {
                idle += 1;
                idle <= 10
            } else {
                true
            }
        })
        .collect()
}

/// Everything the menu and tooltip display, in display order.
fn menu_signature(rows: &[(String, SessionRow)], labels: &Labels, summary: &str) -> String {
    let shown: Vec<_> = rows
        .iter()
        .map(|(window, row)| (window, &row.id, row.status, &row.label))
        .collect();
    format!(
        "{:?}",
        (
            summary,
            [
                &labels.recent,
                &labels.empty,
                &labels.working,
                &labels.input,
                &labels.done,
                &labels.active,
                &labels.failed,
                &labels.retrying,
                &labels.notifications,
            ],
            shown,
        )
    )
}

/// Snapshot of everything one menu build needs, taken while holding the state
/// lock so the (main-thread-blocking) native calls can run without it.
struct Plan {
    generation: u64,
    rendered: String,
    summary: String,
    rows: Vec<(String, SessionRow)>,
    labels: Labels,
    presence: crate::assistant_presence::View,
    #[cfg(windows)]
    parked: Vec<String>,
}

type Built = (
    tauri::menu::Menu<tauri::Wry>,
    BTreeMap<String, (String, String)>,
    BTreeMap<String, (String, crate::assistant_presence::Choice)>,
);

impl TrayState {
    /// Decides whether the menu must be rebuilt. `None` when what it shows is
    /// unchanged; otherwise a snapshot tagged with a fresh generation.
    fn plan(&mut self) -> Option<Plan> {
        let rows = merged_rows(&self.windows);
        let count = |status| rows.iter().filter(|(_, row)| row.status == status).count();
        let working = count(SessionStatus::Working) + count(SessionStatus::Retrying);
        let summary = format!(
            "{} {} · {} {} · {} {}",
            working,
            self.labels.working,
            count(SessionStatus::Failed),
            self.labels.failed,
            count(SessionStatus::Input),
            self.labels.input
        );
        let rows = visible_rows(rows);
        let rendered = format!(
            "{}{:?}{:?}",
            menu_signature(&rows, &self.labels, &summary),
            (
                &self.presence.source_token,
                &self.presence.status,
                self.presence.pending,
                self.presence.status_error,
                self.presence.write_error,
                self.presence.retry
            ),
            self.labels.presence
        );
        #[cfg(windows)]
        let rendered = format!("{rendered}{:?}", self.parked.labels);
        if self.rendered.as_deref() == Some(rendered.as_str()) {
            return None;
        }
        self.generation = self.generation.wrapping_add(1);
        Some(Plan {
            generation: self.generation,
            rendered,
            summary,
            rows,
            labels: self.labels.clone(),
            presence: self.presence.clone(),
            #[cfg(windows)]
            parked: self.parked.labels.clone(),
        })
    }

    /// Records the installed menu only when no newer plan was made meanwhile.
    fn commit(
        &mut self,
        plan: Plan,
        targets: BTreeMap<String, (String, String)>,
        presence_targets: BTreeMap<String, (String, crate::assistant_presence::Choice)>,
    ) -> bool {
        if self.generation != plan.generation {
            return false;
        }
        self.targets = targets;
        self.presence_targets = presence_targets;
        self.rendered = Some(plan.rendered);
        true
    }
}

fn locked(state: &Mutex<TrayState>) -> std::sync::MutexGuard<'_, TrayState> {
    state.lock().unwrap_or_else(|error| error.into_inner())
}

/// Never holds the state lock across native menu calls: those dispatch to the
/// main thread, which takes the same lock in its event handlers.
fn refresh(app: &AppHandle, shared: &Mutex<TrayState>) -> tauri::Result<()> {
    let Some(tray) = app.tray_by_id("main") else {
        return Ok(());
    };
    let name = app.package_info().name.clone();
    // A racing refresh may install a menu after ours; retry on the latest state.
    for _ in 0..3 {
        let Some(plan) = locked(shared).plan() else {
            return Ok(());
        };
        let (menu, targets, presence_targets) = build_menu(app, &name, &plan)?;
        tray.set_menu(Some(menu))?;
        tray.set_tooltip(Some(format!("{name} · {}", plan.summary)))?;
        #[cfg(target_os = "macos")]
        tray.set_title(Some(""))?;
        let mut state = locked(shared);
        if state.commit(plan, targets, presence_targets) {
            return Ok(());
        }
        state.rendered = None;
    }
    Ok(())
}

/// Rebuilds the menu with the current native-language labels.
pub(crate) fn refresh_language(app: &AppHandle) -> tauri::Result<()> {
    let Some(state) = app.try_state::<Mutex<TrayState>>() else {
        return Ok(());
    };
    locked(&state).rendered = None;
    refresh(app, &state)
}

fn build_menu(app: &AppHandle, name: &str, plan: &Plan) -> tauri::Result<Built> {
    let mut menu = MenuBuilder::new(app).item(
        &MenuItemBuilder::with_id(SHOW, crate::native_language::menu_text("Show", name))
            .build(app)?,
    );
    #[cfg(windows)]
    if !plan.parked.is_empty() {
        menu = menu.item(&windows::menu(app, &plan.parked)?);
    }
    let mut targets = BTreeMap::new();
    let mut presence_targets = BTreeMap::new();
    if plan.rows.is_empty() {
        menu = menu.separator().item(
            &MenuItemBuilder::new(&plan.labels.empty)
                .enabled(false)
                .build(app)?,
        );
    }
    // Live work stays one click away. Idle history is tucked into a submenu.
    for (status, heading) in [
        (SessionStatus::Input, &plan.labels.input),
        (SessionStatus::Failed, &plan.labels.failed),
        (SessionStatus::Retrying, &plan.labels.retrying),
        (SessionStatus::Working, &plan.labels.working),
        (SessionStatus::Done, &plan.labels.done),
        (SessionStatus::Active, &plan.labels.recent),
    ] {
        let group: Vec<_> = plan
            .rows
            .iter()
            .enumerate()
            .filter(|(_, (_, row))| row.status == status)
            .collect();
        if group.is_empty() {
            continue;
        }
        let heading = format!("{heading} ({})", group.len());
        if status == SessionStatus::Active {
            let mut recent = SubmenuBuilder::new(app, &heading);
            for (index, (window, row)) in group {
                let id = format!("{SESSION_PREFIX}{}_{index}", plan.generation);
                recent = recent
                    .item(&MenuItemBuilder::with_id(&id, compact_label(&row.label)).build(app)?);
                targets.insert(id, (window.clone(), row.id.clone()));
            }
            menu = menu.separator().item(&recent.build()?);
        } else {
            menu = menu
                .separator()
                .item(&MenuItemBuilder::new(&heading).enabled(false).build(app)?);
            for (index, (window, row)) in group {
                let id = format!("{SESSION_PREFIX}{}_{index}", plan.generation);
                menu = menu
                    .item(&MenuItemBuilder::with_id(&id, compact_label(&row.label)).build(app)?);
                targets.insert(id, (window.clone(), row.id.clone()));
            }
        }
    }
    let labels = &plan.labels.presence;
    // A failed refresh keeps the last confirmed status; no status means the Host is unreachable.
    let effective = plan.presence.status.as_ref().map(|status| &status.state);
    let caption = match effective {
        Some(crate::assistant_presence::Presence::Present) => &labels.here,
        Some(crate::assistant_presence::Presence::Away) => &labels.away,
        Some(crate::assistant_presence::Presence::Dnd) => &labels.dnd,
        Some(crate::assistant_presence::Presence::Idle) => &labels.idle,
        None => &labels.offline,
    };
    let mut presence = SubmenuBuilder::new(app, format!("{}: {}", labels.availability, caption));
    let available = plan.presence.source_token.is_some()
        && plan
            .presence
            .status
            .as_ref()
            .is_some_and(|status| status.setup_complete)
        && !plan.presence.pending
        && !plan.presence.status_error
        && !plan.presence.write_error;
    // The mark is the owner's choice; the caption above shows the effective state.
    let selected = plan
        .presence
        .status
        .as_ref()
        .and_then(crate::assistant_presence::Status::selected);
    for (index, (choice, label)) in [
        (crate::assistant_presence::Choice::Present, &labels.here),
        (crate::assistant_presence::Choice::Away, &labels.away),
        (crate::assistant_presence::Choice::Dnd, &labels.dnd),
    ]
    .into_iter()
    .enumerate()
    {
        let id = format!("{PRESENCE_PREFIX}{}_{index}", plan.generation);
        presence = presence.item(
            &CheckMenuItemBuilder::with_id(&id, label)
                .checked(selected == Some(choice))
                .enabled(available)
                .build(app)?,
        );
        if let Some(token) = &plan.presence.source_token {
            presence_targets.insert(id, (token.clone(), choice));
        }
    }
    if plan.presence.pending {
        presence = presence.item(
            &MenuItemBuilder::new(&labels.pending)
                .enabled(false)
                .build(app)?,
        );
    }
    if plan.presence.write_error {
        presence = presence.item(
            &MenuItemBuilder::new(&labels.failed)
                .enabled(false)
                .build(app)?,
        );
        if let (Some(choice), Some(token)) = (plan.presence.retry, &plan.presence.source_token) {
            let id = format!("{PRESENCE_PREFIX}{}_retry", plan.generation);
            presence = presence.item(
                &MenuItemBuilder::with_id(&id, &labels.retry)
                    .enabled(!plan.presence.pending)
                    .build(app)?,
            );
            presence_targets.insert(id, (token.clone(), choice));
        }
    }
    if let Some(hint) = presence_hint(&plan.presence, labels) {
        presence = presence.item(&MenuItemBuilder::new(hint).enabled(false).build(app)?);
    }
    presence = presence.separator().item(
        &MenuItemBuilder::with_id(PRESENCE_REFRESH, &labels.refresh)
            .enabled(!plan.presence.pending && !plan.presence.write_error)
            .build(app)?,
    );
    let menu = menu
        .item(&presence.build()?)
        .separator()
        .item(&MenuItemBuilder::with_id(NOTIFICATIONS, &plan.labels.notifications).build(app)?)
        .item(
            &MenuItemBuilder::with_id(QUIT, crate::native_language::menu_text("Quit", name))
                .build(app)?,
        )
        .build()?;
    Ok((menu, targets, presence_targets))
}

pub(crate) fn presence_update(app: &AppHandle, view: crate::assistant_presence::View) {
    let Some(state) = app.try_state::<Mutex<TrayState>>() else {
        return;
    };
    {
        let mut guard = locked(&state);
        if view.revision < guard.presence.revision {
            return;
        }
        guard.presence = view;
    }
    if let Err(error) = refresh(app, &state) {
        log::warn!("Availability menu refresh failed: {error}");
    }
}

/// Async: runs off the main thread; the menu is only rebuilt when what it shows changed.
#[tauri::command]
pub async fn tray_sessions_update(
    app: AppHandle,
    window: tauri::WebviewWindow,
    rows: Vec<SessionRow>,
    labels: Labels,
) -> Result<(), String> {
    let state = app.state::<Mutex<TrayState>>();
    {
        let mut guard = locked(&state);
        guard.windows.insert(window.label().to_string(), rows);
        guard.labels = labels;
    }
    refresh(&app, &state).map_err(|e| e.to_string())
}

pub fn window_closed(app: &AppHandle, label: &str) {
    let state = app.state::<Mutex<TrayState>>();
    {
        let mut guard = locked(&state);
        guard.windows.remove(label);
        #[cfg(windows)]
        guard.parked.remove(label);
    }
    if let Err(error) = refresh(app, &state) {
        log::warn!("Session menu refresh failed: {error}");
    }
}

pub fn install(app: &AppHandle) -> tauri::Result<()> {
    app.manage(Mutex::new(TrayState::default()));
    // The product name differs per build (Bycoda, Bycoda Fork, Bycoda Dev).
    let name = &app.package_info().name;
    let show = MenuItemBuilder::with_id(SHOW, format!("Show {name}")).build(app)?;
    let quit = MenuItemBuilder::with_id(QUIT, format!("Quit {name}")).build(app)?;
    let menu = MenuBuilder::new(app).items(&[&show, &quit]).build()?;

    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip(name)
        .menu(&menu)
        // Windows left click reopens; macOS/Linux expose the session menu.
        .show_menu_on_left_click(!cfg!(target_os = "windows"))
        .on_menu_event(|app, event| match event.id().as_ref() {
            SHOW => {
                #[cfg(windows)]
                windows::reopen(app);
                #[cfg(not(windows))]
                let _ = crate::window::show_hidden_or_open_new(app);
            }
            QUIT => crate::window::request_quit(app),
            #[cfg(windows)]
            id if windows::dispatch(app, id) => {}
            PRESENCE_REFRESH => {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    let _ = crate::assistant_presence::refresh_captured(app).await;
                });
            }
            id if id.starts_with(PRESENCE_PREFIX) => {
                let target = app
                    .state::<Mutex<TrayState>>()
                    .lock()
                    .unwrap_or_else(|error| error.into_inner())
                    .presence_targets
                    .get(id)
                    .cloned();
                if let Some((token, choice)) = target {
                    let app = app.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = crate::assistant_presence::set_captured(app, token, choice).await;
                    });
                }
            }
            NOTIFICATIONS => {
                let windows = crate::window::workspace_windows(app);
                if let Some(window) = windows
                    .iter()
                    .find(|w| w.is_focused().unwrap_or(false))
                    .or_else(|| windows.first())
                {
                    let _ = window.unminimize();
                    let _ = window.show();
                    let _ = window.set_focus();
                    let _ = app.emit_to(window.label(), "bycoda:tray-notifications", ());
                }
            }
            id if id.starts_with(SESSION_PREFIX) => {
                let target = app
                    .state::<Mutex<TrayState>>()
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .targets
                    .get(id)
                    .cloned();
                if let Some((label, session_id)) = target {
                    if let Some(window) = app.get_webview_window(&label) {
                        let _ = window.unminimize();
                        let _ = window.show();
                        let _ = window.set_focus();
                        let _ = app.emit_to(window.label(), OPEN_EVENT, session_id);
                    }
                }
            }
            _ => {}
        });

    #[cfg(windows)]
    {
        tray = tray.on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                windows::reopen(tray.app_handle());
            }
        });
    }

    #[cfg(windows)]
    let icon = windows_tray_icon().or_else(|| app.default_window_icon().cloned());
    #[cfg(not(windows))]
    let icon = app.default_window_icon().cloned();
    if let Some(icon) = icon {
        tray = tray.icon(icon);
    }
    #[cfg(target_os = "macos")]
    {
        // Three compact bars with transparent surroundings: a template adapts
        // to both light and dark menu bars without a boxed application icon.
        let mut rgba = vec![0u8; 20 * 20 * 4];
        for (top, right) in [(4, 15), (9, 12), (14, 16)] {
            for y in top..top + 2 {
                for x in 4..right {
                    rgba[(y * 20 + x) * 4 + 3] = 255;
                }
            }
        }
        tray = tray
            .icon(tauri::image::Image::new_owned(rgba, 20, 20))
            .icon_as_template(true);
    }

    tray.build(app)?;
    refresh(app, &app.state::<Mutex<TrayState>>())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn windows_tray_uses_exact_small_icon_assets_for_standard_dpi_sizes() {
        for size in [16, 20, 24, 32, 40, 48, 64] {
            let icon = windows_tray_icon_for_size(size, size).expect("valid native-size PNG");
            assert_eq!((icon.width(), icon.height()), (size as u32, size as u32));
            assert_eq!(icon.rgba().len(), size as usize * size as usize * 4);
            assert_eq!(
                windows_tray_icon_size(size, size),
                Some((size as u32, size as u32, size as u32))
            );
        }
    }

    #[cfg(windows)]
    #[test]
    fn windows_tray_nonstandard_metrics_never_upscale_a_smaller_asset() {
        assert_eq!(windows_tray_icon_size(18, 18), Some((18, 18, 20)));
        assert_eq!(windows_tray_icon_size(20, 24), Some((20, 24, 24)));
        let icon = windows_tray_icon_for_size(18, 18).expect("resized optical PNG");
        assert_eq!((icon.width(), icon.height()), (18, 18));
        for (width, height) in [
            (0, 16),
            (16, 0),
            (-1, 16),
            (16, -1),
            (65, 65),
            (i32::MAX, 16),
        ] {
            assert!(windows_tray_icon_for_size(width, height).is_none());
        }
    }

    fn row(id: &str, key: &str, status: SessionStatus, owned: bool, updated_at: u64) -> SessionRow {
        SessionRow {
            id: id.into(),
            key: key.into(),
            label: id.into(),
            status,
            owned,
            updated_at,
        }
    }

    #[test]
    fn menu_signature_ignores_timestamps_but_not_what_is_shown() {
        let labels = Labels::default();
        let shown = |status, updated_at| {
            menu_signature(
                &[("main".into(), row("a", "a", status, true, updated_at))],
                &labels,
                "1 working",
            )
        };
        assert_eq!(
            shown(SessionStatus::Working, 1),
            shown(SessionStatus::Working, 99)
        );
        assert_ne!(
            shown(SessionStatus::Working, 1),
            shown(SessionStatus::Input, 1)
        );
    }

    #[test]
    fn plan_skips_unchanged_menu_and_commit_requires_latest_generation() {
        let mut state = TrayState::default();
        let first = state.plan().expect("first plan renders");
        assert!(state.plan().is_some(), "uncommitted menu is planned again");
        // The second plan superseded the first, so committing it must be refused.
        assert!(!state.commit(first, BTreeMap::new(), BTreeMap::new()));
        let latest = state.plan().expect("still uncommitted");
        assert!(state.commit(latest, BTreeMap::new(), BTreeMap::new()));
        assert!(state.plan().is_none(), "committed menu is not rebuilt");
        state.rendered = None;
        assert!(state.plan().is_some(), "cleared memo forces a rebuild");
    }

    #[test]
    fn tooltip_shows_only_working_failed_and_input_counts() {
        let mut state = TrayState::default();
        state.windows.insert(
            "main".into(),
            vec![
                row("working", "working", SessionStatus::Working, true, 1),
                row("retrying", "retrying", SessionStatus::Retrying, true, 1),
                row("failed", "failed", SessionStatus::Failed, true, 1),
                row("input", "input", SessionStatus::Input, true, 1),
                row("done", "done", SessionStatus::Done, true, 1),
                row("idle", "idle", SessionStatus::Active, false, 1),
            ],
        );
        let plan = state.plan().expect("tray plan");
        assert_eq!(plan.summary, "2 Working · 1 Failed · 1 Needs input");
    }

    #[test]
    fn plan_captures_rows_and_presence_before_state_changes() {
        let mut state = TrayState::default();
        state.windows.insert(
            "main".into(),
            vec![row("one", "one", SessionStatus::Working, true, 1)],
        );
        state.presence.source_token = Some("first".into());
        state.presence.status = Some(crate::assistant_presence::Status {
            state: crate::assistant_presence::Presence::Present,
            setup_complete: true,
            assistant_name: None,
            choice: None,
        });
        let plan = state.plan().expect("menu plan");
        state.windows.clear();
        state.presence.source_token = Some("second".into());
        state.presence.status = None;
        assert_eq!(plan.rows.len(), 1);
        assert_eq!(plan.rows[0].1.id, "one");
        assert_eq!(plan.presence.source_token.as_deref(), Some("first"));
        assert!(plan
            .presence
            .status
            .as_ref()
            .is_some_and(|status| status.setup_complete));
    }

    #[test]
    fn presence_hints_explain_incomplete_setup_and_stale_read_with_write_retry_precedence() {
        let labels = PresenceLabels::default();

        // Incomplete setup explains why availability choices are disabled.
        let setup = crate::assistant_presence::View {
            source_token: Some("tok".into()),
            status: Some(crate::assistant_presence::Status {
                state: crate::assistant_presence::Presence::Present,
                setup_complete: false,
                assistant_name: None,
                choice: None,
            }),
            ..Default::default()
        };
        assert_eq!(
            presence_notice_labels(&setup, &labels),
            vec!["Finish Assistant setup"]
        );

        // Stale read (failed refresh with prior status) explains the disabled choices.
        let stale = crate::assistant_presence::View {
            source_token: Some("tok".into()),
            status: Some(crate::assistant_presence::Status {
                state: crate::assistant_presence::Presence::Present,
                setup_complete: true,
                assistant_name: None,
                choice: None,
            }),
            status_error: true,
            ..Default::default()
        };
        assert_eq!(
            presence_notice_labels(&stale, &labels),
            vec!["Could not refresh availability"]
        );

        // Write failure (which also sets status_error) keeps Not confirmed without read_failed.
        let mut write_failed = stale.clone();
        write_failed.write_error = true;
        write_failed.retry = Some(crate::assistant_presence::Choice::Away);
        assert_eq!(
            presence_notice_labels(&write_failed, &labels),
            vec!["Not confirmed"]
        );

        // Pending write retry keeps Updating… + Not confirmed without read_failed.
        let mut retrying = write_failed.clone();
        retrying.pending = true;
        assert_eq!(
            presence_notice_labels(&retrying, &labels),
            vec!["Updating…", "Not confirmed"]
        );

        // Ready status needs no hint.
        let mut ready = stale;
        ready.status_error = false;
        assert!(presence_notice_labels(&ready, &labels).is_empty());
    }

    #[test]
    fn owned_session_outranks_newer_history_and_host_summary() {
        let windows = BTreeMap::from([
            (
                "main".into(),
                vec![row("host-id", "host-id", SessionStatus::Active, false, 100)],
            ),
            (
                "session-window".into(),
                vec![row("local-id", "host-id", SessionStatus::Working, true, 10)],
            ),
        ]);
        let merged = merged_rows(&windows);
        assert_eq!(merged.len(), 1);
        assert_eq!(merged[0].0, "session-window");
        assert_eq!(merged[0].1.id, "local-id");
        assert_eq!(merged[0].1.status, SessionStatus::Working);
    }

    #[test]
    fn attention_then_working_then_recent_idle_and_closed_window_is_removed() {
        let mut windows = BTreeMap::from([
            (
                "main".into(),
                vec![
                    row("idle", "idle", SessionStatus::Active, false, 100),
                    row("done", "done", SessionStatus::Done, true, 40),
                ],
            ),
            (
                "other".into(),
                vec![
                    row("working", "working", SessionStatus::Working, true, 20),
                    row("input", "input", SessionStatus::Input, true, 10),
                ],
            ),
        ]);
        assert_eq!(
            merged_rows(&windows)
                .iter()
                .map(|(_, row)| row.id.as_str())
                .collect::<Vec<_>>(),
            vec!["input", "working", "done", "idle"]
        );
        windows.remove("other");
        assert_eq!(merged_rows(&windows).len(), 2);
    }

    #[test]
    fn menu_labels_have_no_control_characters_and_are_bounded_by_characters() {
        assert_eq!(compact_label("hello\n\tworld"), "helloworld");
        let long = compact_label(&"ş".repeat(200));
        assert_eq!(long.chars().count(), 100);
        assert!(long.ends_with('…'));
    }

    #[test]
    fn history_limit_never_hides_working_or_waiting_sessions() {
        let mut rows: Vec<_> = (0..15)
            .map(|index| {
                (
                    "main".into(),
                    row(
                        &format!("idle-{index}"),
                        &format!("idle-{index}"),
                        SessionStatus::Active,
                        false,
                        0,
                    ),
                )
            })
            .collect();
        rows.push((
            "main".into(),
            row("work", "work", SessionStatus::Working, true, 0),
        ));
        rows.push((
            "main".into(),
            row("input", "input", SessionStatus::Input, true, 0),
        ));
        let visible = visible_rows(rows);
        assert_eq!(visible.len(), 12);
        assert_eq!(visible[10].1.id, "work");
        assert_eq!(visible[11].1.id, "input");
    }
}
