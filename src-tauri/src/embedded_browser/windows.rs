//! The WebView2 page. The Host reaches it through DevTools calls on this object; no debugging port
//! is ever opened.

use super::{
    link, profiles,
    protocol::{self, Command, OpenPage, Profile},
    *,
};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
};
use tauri::AppHandle;
use webview2_com::{
    take_pwstr, CallDevToolsProtocolMethodCompletedHandler,
    DevToolsProtocolEventReceivedEventHandler, DownloadStartingEventHandler,
    FocusChangedEventHandler, Microsoft::Web::WebView2::Win32::*, NavigationCompletedEventHandler,
    ProcessFailedEventHandler, SourceChangedEventHandler, StateChangedEventHandler,
};
use windows::core::{Interface, HSTRING, PWSTR};
use wry::{WebContext, WebView, WebViewBuilderExtWindows, WebViewExtWindows};

pub(super) const SUPPORTED: bool = true;
/// How long a hidden page keeps painting after an agent last used it.
const AWAKE: Duration = Duration::from_secs(30);

pub(super) struct Native {
    view: WebView,
    core: ICoreWebView2_11,
    profile: Profile,
    profile_id: Option<String>,
    /// Known once the engine answered; the Host cannot use the page before that.
    identity: RefCell<Option<Identity>>,
    /// DevTools sessions the Host attached.
    sessions: RefCell<HashSet<String>>,
    casting: RefCell<HashSet<String>>,
    /// Where the Host wants files; without a Host downloads are refused.
    staging: RefCell<Option<PathBuf>>,
    downloads: RefCell<HashMap<String, Download>>,
    focused: Cell<bool>,
    asleep: Cell<bool>,
    used: Cell<Instant>,
}

struct Identity {
    target: String,
    context: String,
    product: String,
    user_agent: String,
}

struct Download {
    address: String,
    operation: ICoreWebView2DownloadOperation,
}

impl Native {
    pub(super) fn view(&self) -> &WebView {
        &self.view
    }

    pub(super) fn load(&self, url: &str) -> Result<(), String> {
        self.view.load_url(url).map_err(|_| FAILED.into())
    }

    pub(super) fn address(&self) -> Option<String> {
        self.view.url().ok()
    }

    pub(super) fn profile_id(&self) -> Option<&str> {
        self.profile_id.as_deref()
    }

    pub(super) fn store_downloads(&self, directory: Option<String>) {
        let directory = directory.map(PathBuf::from).filter(|path| path.is_dir());
        if let Some(path) = &directory {
            // The engine numbers a name that exists in the default folder; an empty one keeps it.
            let _ = unsafe {
                self.core
                    .cast::<ICoreWebView2_13>()
                    .and_then(|core| core.Profile())
                    .and_then(|profile| {
                        profile.SetDefaultDownloadFolderPath(&HSTRING::from(path.as_os_str()))
                    })
            };
        }
        self.staging.replace(directory);
    }

    /// One DevTools call. `done` gets the engine's JSON, or its error text.
    fn call(
        &self,
        session: &str,
        method: &str,
        params: &str,
        done: impl FnOnce(Result<String, String>) + 'static,
    ) {
        // `done` is shared because the engine may refuse the call without completing it.
        let done = Rc::new(Cell::new(Some(done)));
        let completed = done.clone();
        let handler =
            CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |status, answer| {
                if let Some(done) = completed.take() {
                    done(match status {
                        Ok(()) => Ok(answer),
                        Err(error) => Err(serde_json::from_str::<Value>(&answer)
                            .ok()
                            .and_then(|value| Some(value["message"].as_str()?.to_owned()))
                            .unwrap_or_else(|| error.message())),
                    });
                }
                Ok(())
            }));
        let sent = unsafe {
            self.core.CallDevToolsProtocolMethodForSession(
                &HSTRING::from(session),
                &HSTRING::from(method),
                &HSTRING::from(params),
                &handler,
            )
        };
        if let Err(error) = sent {
            if let Some(done) = done.take() {
                done(Err(error.message()));
            }
        }
    }

    fn viewport(&self, page: &Page) -> Value {
        let mut scale = 1.0;
        let _ = unsafe {
            self.view
                .controller()
                .cast::<ICoreWebView2Controller3>()
                .and_then(|controller| controller.RasterizationScale(&mut scale))
        };
        let (width, height) = page.size.get();
        let css = |pixels: u32| (f64::from(pixels) / scale.max(0.1)).round().max(1.0) as u32;
        json!({"width": css(width), "height": css(height)})
    }
}

fn send(page: &Page, message: impl Into<String>) {
    let mut link = page.link.borrow_mut();
    if link.as_ref().is_some_and(|link| !link.send(message.into())) {
        // The Host stopped reading. Dropping the sender ends the connection, which starts again.
        link.take();
    }
}

fn text(read: impl FnOnce(&mut PWSTR) -> windows::core::Result<()>) -> String {
    let mut value = PWSTR::null();
    match read(&mut value) {
        Ok(()) => take_pwstr(value),
        Err(_) => String::new(),
    }
}

pub(super) async fn check_profile(
    _app: &AppHandle,
    _id: Option<String>,
    _url: &Url,
) -> Result<(), String> {
    // The Host decides when the page connects.
    Ok(())
}

pub(super) fn start(page: &Rc<Page>, url: &Url, profile_id: Option<String>) {
    link::start(page, url, profile_id);
}

/// Creates the page, or replaces it when the Host asks for another profile.
pub(super) fn open(page: &Rc<Page>, options: OpenPage) -> Result<(), String> {
    let handle = page.window.app_handle().clone();
    let root = handle
        .path()
        .app_local_data_dir()
        .map_err(|_| FAILED)?
        .join("embedded-browser");
    drop(page.native.take());
    let environment = &page.scope.environment_id;
    if let Some(mut keep) = options.persistent_ids {
        keep.extend(open_profiles());
        profiles::prune(&root, environment, &keep);
    }
    let folder = profiles::folder(&root, environment, &options.profile).ok_or(FAILED)?;
    if let Some(address) = options.address.as_ref().or(options.url.as_ref()) {
        page.address.replace(address.clone());
    }
    let mut context = WebContext::new(Some(folder));
    let admit = Rc::downgrade(page);
    let mut builder = configure(WebViewBuilder::new_with_web_context(&mut context), page)
        .with_bounds(page.rect())
        .with_navigation_handler(move |address| {
            admit.upgrade().is_some_and(|page| page.admit(&address))
        });
    if options.profile == Profile::Private {
        // Each private page has its own in-memory profile, so two of them share nothing.
        builder = builder
            .with_incognito(true)
            .with_profile_name(format!("private-{}", Uuid::new_v4()));
    }
    let view = builder.build_as_child(&page.window).map_err(|error| {
        log::warn!("Embedded browser page could not start: {error}");
        FAILED
    })?;
    let core = view.webview().cast().map_err(|_| FAILED)?;
    let native = Rc::new(Native {
        view,
        core,
        profile: options.profile,
        profile_id: options.profile_id,
        identity: RefCell::default(),
        sessions: RefCell::default(),
        casting: RefCell::default(),
        staging: RefCell::default(),
        downloads: RefCell::default(),
        focused: Cell::new(false),
        asleep: Cell::new(false),
        used: Cell::new(Instant::now()),
    });
    listen(page, &native).map_err(|_| FAILED)?;
    native.store_downloads(options.downloads);
    page.native.replace(Some(native.clone()));
    lock(page, page.locked.get());
    identify(page, &native);
    if let Some(url) = &options.url {
        native.load(address::parse(url)?.as_str())?;
    }
    Ok(())
}

fn open_profiles() -> Vec<Uuid> {
    PAGES.with_borrow(|pages| {
        pages
            .values()
            .filter_map(|page| match page.native()?.profile {
                Profile::Persistent { id } => Some(id),
                Profile::Private => None,
            })
            .collect()
    })
}

/// Asks the engine who the page is, then tells the Host and the panel that it is ready.
fn identify(page: &Rc<Page>, native: &Rc<Native>) {
    let page = Rc::downgrade(page);
    let version_of = Rc::downgrade(native);
    native.call("", "Target.getTargetInfo", "{}", move |target| {
        let Some(native) = version_of.upgrade() else {
            return;
        };
        let weak = version_of.clone();
        native.call("", "Browser.getVersion", "{}", move |version| {
            let (Some(page), Some(native)) = (page.upgrade(), weak.upgrade()) else {
                return;
            };
            let read = |answer: Result<String, String>| {
                serde_json::from_str::<Value>(&answer.unwrap_or_default()).unwrap_or_default()
            };
            let (target, version) = (read(target), read(version));
            let field = |value: &Value| value.as_str().unwrap_or_default().to_owned();
            let info = &target["targetInfo"];
            let identity = Identity {
                target: field(&info["targetId"]),
                context: field(&info["browserContextId"]),
                product: field(&version["product"]),
                user_agent: field(&version["userAgent"]),
            };
            if identity.target.is_empty() {
                return link::failed(&page);
            }
            native.identity.replace(Some(identity));
            if let Some(mut opened) = describe(&page, &native) {
                opened["type"] = "opened".into();
                send(&page, opened.to_string());
            }
            let agent = page.link.borrow().is_some();
            page.ready.send_if_modified(|ready| {
                let first = ready.is_none();
                if first {
                    *ready = Some(Ok(agent));
                }
                first
            });
        });
    });
}

/// The page as the Host needs to know it; none until the engine named it.
pub(super) fn describe(page: &Page, native: &Native) -> Option<Value> {
    let identity = native.identity.borrow();
    let identity = identity.as_ref()?;
    // A page that has not started its first load is still the one that was asked for.
    let url = native
        .address()
        .filter(|address| address != "about:blank")
        .unwrap_or_else(|| page.address.borrow().clone());
    Some(json!({
        "url": url,
        "title": *page.title.borrow(),
        "targetId": identity.target,
        "browserContextId": identity.context,
        "product": identity.product,
        "userAgent": identity.user_agent,
        "viewport": native.viewport(page),
        "shown": page.bounds.get().is_some(),
        "profileId": native.profile_id,
    }))
}

fn listen(page: &Rc<Page>, native: &Rc<Native>) -> windows::core::Result<()> {
    let core = &native.core;
    let mut token = 0;
    for method in protocol::EVENTS {
        let page = Rc::downgrade(page);
        let forward =
            DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |_, args| {
                let (Some(page), Some(args)) = (page.upgrade(), args) else {
                    return Ok(());
                };
                if page.link.borrow().is_none() {
                    return Ok(());
                }
                let args = args.cast::<ICoreWebView2DevToolsProtocolEventReceivedEventArgs2>()?;
                let session = text(|value| unsafe { args.SessionId(value) });
                // The engine's own hold on the page has no session; the Host has nothing to do there.
                if !session.is_empty() {
                    let params = text(|value| unsafe { args.ParameterObjectAsJson(value) });
                    send(&page, protocol::event(method, &params, &session));
                }
                Ok(())
            }));
        unsafe {
            core.GetDevToolsProtocolEventReceiver(&HSTRING::from(*method))?
                .add_DevToolsProtocolEventReceived(&forward, &mut token)?;
        }
    }
    let on = |handle: fn(&Rc<Page>)| {
        let page = Rc::downgrade(page);
        move || {
            if let Some(page) = page.upgrade() {
                handle(&page);
            }
        }
    };
    let moved = on(source_changed);
    let got_focus = on(|page| focus_changed(page, true));
    let lost_focus = on(|page| focus_changed(page, false));
    let (completed, failed, downloading) = (
        Rc::downgrade(page),
        Rc::downgrade(page),
        Rc::downgrade(page),
    );
    unsafe {
        core.add_SourceChanged(
            &SourceChangedEventHandler::create(Box::new(move |_, _| {
                moved();
                Ok(())
            })),
            &mut token,
        )?;
        core.add_NavigationCompleted(
            &NavigationCompletedEventHandler::create(Box::new(move |_, args| {
                if let (Some(page), Some(args)) = (completed.upgrade(), args) {
                    let mut status = COREWEBVIEW2_WEB_ERROR_STATUS::default();
                    let mut success = Default::default();
                    args.IsSuccess(&mut success)?;
                    args.WebErrorStatus(&mut status)?;
                    let mut answer = 0;
                    if let Ok(args) = args.cast::<ICoreWebView2NavigationCompletedEventArgs2>() {
                        args.HttpStatusCode(&mut answer)?;
                    }
                    if let Some(reason) = (!success.as_bool())
                        .then(|| load_failure(status, answer))
                        .flatten()
                    {
                        page.emit("failed", reason);
                    }
                }
                Ok(())
            })),
            &mut token,
        )?;
        core.add_ProcessFailed(
            &ProcessFailedEventHandler::create(Box::new(move |_, args| {
                if let (Some(page), Some(args)) = (failed.upgrade(), args) {
                    let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                    args.ProcessFailedKind(&mut kind)?;
                    process_failed(&page, kind);
                }
                Ok(())
            })),
            &mut token,
        )?;
        core.add_DownloadStarting(
            &DownloadStartingEventHandler::create(Box::new(move |_, args| {
                if let (Some(page), Some(args)) = (downloading.upgrade(), args) {
                    start_download(&page, &args)?;
                }
                Ok(())
            })),
            &mut token,
        )?;
        let controller = native.view.controller();
        controller.add_GotFocus(
            &FocusChangedEventHandler::create(Box::new(move |_, _| {
                got_focus();
                Ok(())
            })),
            &mut token,
        )?;
        controller.add_LostFocus(
            &FocusChangedEventHandler::create(Box::new(move |_, _| {
                lost_focus();
                Ok(())
            })),
            &mut token,
        )?;
    }
    Ok(())
}

fn focus_changed(page: &Rc<Page>, focused: bool) {
    if let Some(native) = page.native() {
        native.focused.set(focused);
    }
}

fn source_changed(page: &Rc<Page>) {
    let Some(address) = page.native().and_then(|native| native.address()) else {
        return;
    };
    send(
        page,
        json!({"type": "location", "url": address}).to_string(),
    );
    if address != "about:blank" {
        page.moved(&address);
    }
}

pub(super) fn title_changed(page: &Page, title: &str) {
    send(page, json!({"type": "title", "title": title}).to_string());
}

/// Why a page did not load; none when it was only stopped or replaced, or when the server answered
/// with an error page of its own.
fn load_failure(status: COREWEBVIEW2_WEB_ERROR_STATUS, answer: i32) -> Option<&'static str> {
    Some(match status {
        _ if answer != 0 => return None,
        COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_ABORTED
        | COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED => return None,
        COREWEBVIEW2_WEB_ERROR_STATUS_HOST_NAME_NOT_RESOLVED => "name-not-resolved",
        COREWEBVIEW2_WEB_ERROR_STATUS_TIMEOUT => "timeout",
        COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT
        | COREWEBVIEW2_WEB_ERROR_STATUS_SERVER_UNREACHABLE => "cannot-connect",
        COREWEBVIEW2_WEB_ERROR_STATUS_DISCONNECTED
        | COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_RESET => "disconnected",
        COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_COMMON_NAME_IS_INCORRECT
        | COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_EXPIRED
        | COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_REVOKED
        | COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_IS_INVALID
        | COREWEBVIEW2_WEB_ERROR_STATUS_CLIENT_CERTIFICATE_CONTAINS_ERRORS => "certificate",
        _ => "load",
    })
}

fn process_failed(page: &Rc<Page>, kind: COREWEBVIEW2_PROCESS_FAILED_KIND) {
    match kind {
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED => {
            if let Some(native) = page.native() {
                native.casting.borrow_mut().clear();
            }
            send(page, json!({"type": "crashed"}).to_string());
            page.emit("crashed", ());
        }
        COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED => {
            // The view must not be destroyed inside its own event.
            let (window, key) = (page.window.clone(), page.key());
            tauri::async_runtime::spawn(async move {
                let _ = on_main(&window, move || {
                    close(&key, "crashed");
                    Ok(())
                })
                .await;
            });
        }
        _ => {}
    }
}

fn start_download(
    page: &Rc<Page>,
    args: &ICoreWebView2DownloadStartingEventArgs,
) -> windows::core::Result<()> {
    let operation = unsafe { args.DownloadOperation()? };
    let address = text(|value| unsafe { operation.Uri(value) });
    // The panel and the Host show downloads; the engine's own list stays closed.
    unsafe { args.SetHandled(true)? };
    let native = page.native();
    let staging = native
        .as_ref()
        .filter(|_| page.link.borrow().is_some())
        .and_then(|native| native.staging.borrow().clone());
    let (Some(native), Some(staging)) = (native, staging) else {
        unsafe { args.SetCancel(true)? };
        page.blocked("download", &address);
        return Ok(());
    };
    let suggested = text(|value| unsafe { args.ResultFilePath(value) });
    let filename = Path::new(&suggested)
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let guid = Uuid::new_v4().to_string();
    unsafe { args.SetResultFilePath(&HSTRING::from(staging.join(&guid).as_os_str()))? };
    let (ended, id) = (Rc::downgrade(page), guid.clone());
    let mut token = 0;
    unsafe {
        operation.add_StateChanged(
            &StateChangedEventHandler::create(Box::new(move |operation, _| {
                let (Some(page), Some(operation)) = (ended.upgrade(), operation) else {
                    return Ok(());
                };
                let mut state = COREWEBVIEW2_DOWNLOAD_STATE::default();
                operation.State(&mut state)?;
                if state != COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS {
                    finish_download(&page, &id, state == COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED);
                }
                Ok(())
            })),
            &mut token,
        )?;
    }
    send(
        page,
        json!({"type": "download", "guid": guid, "url": address, "filename": filename}).to_string(),
    );
    native
        .downloads
        .borrow_mut()
        .insert(guid, Download { address, operation });
    Ok(())
}

fn finish_download(page: &Page, guid: &str, completed: bool) {
    if let Some(native) = page.native() {
        native.downloads.borrow_mut().remove(guid);
    }
    send(
        page,
        json!({"type": "downloadEnded", "guid": guid, "completed": completed}).to_string(),
    );
}

/// The Host refused the file, for example its type or size.
pub(super) fn cancel_download(page: &Page, guid: &str) {
    let download = page
        .native()
        .and_then(|native| native.downloads.borrow_mut().remove(guid));
    if let Some(Download { address, operation }) = download {
        let _ = unsafe { operation.Cancel() };
        page.blocked("download", &address);
    }
}

/// Runs a DevTools command of the Host and answers it.
pub(super) fn command(page: &Rc<Page>, command: Command) {
    let id = command.id;
    let Some(native) = page.native() else {
        return send(page, protocol::result(id, Err("The page closed.")));
    };
    let allowed = native
        .identity
        .borrow()
        .as_ref()
        .is_some_and(|identity| protocol::command_allowed(&command, &identity.target));
    if !allowed {
        let refused = format!("{} is not available on this page.", command.method);
        return send(page, protocol::result(id, Err(&refused)));
    }
    native.used.set(Instant::now());
    if native.asleep.get() {
        // Hidden pages do not paint, and a command such as a screenshot would never answer.
        native.asleep.set(false);
        let _ = place(page);
    }
    let Command {
        method,
        params,
        session,
        ..
    } = command;
    match method.as_str() {
        "Page.startScreencast" => {
            native.casting.borrow_mut().insert(session.clone());
        }
        "Page.stopScreencast" => {
            native.casting.borrow_mut().remove(&session);
        }
        "Target.detachFromTarget" => {
            if let Some(ended) = field(&params, "sessionId") {
                native.casting.borrow_mut().remove(&ended);
                native.sessions.borrow_mut().remove(&ended);
            }
        }
        _ => {}
    }
    let attaching = method == "Target.attachToTarget";
    let (page, owner) = (Rc::downgrade(page), Rc::downgrade(&native));
    native.call(&session, &method, &params, move |answer| {
        let Some(page) = page.upgrade() else { return };
        if let (true, Ok(answer), Some(native)) = (attaching, &answer, owner.upgrade()) {
            if let Some(session) = field(answer, "sessionId") {
                native.sessions.borrow_mut().insert(session);
                // The Host left while the engine attached it.
                if page.link.borrow().is_none() {
                    detach_sessions(&native);
                }
            }
        }
        send(
            &page,
            protocol::result(id, answer.as_deref().map_err(String::as_str)),
        );
    });
}

fn field(json: &str, name: &str) -> Option<String> {
    let value: Value = serde_json::from_str(json).ok()?;
    Some(value[name].as_str()?.to_owned())
}

/// Ending a session also ends what it changed: emulation, page scripts and the frame stream.
fn detach_sessions(native: &Native) {
    native.casting.borrow_mut().clear();
    for session in native.sessions.take() {
        let params = json!({"sessionId": session}).to_string();
        native.call("", "Target.detachFromTarget", &params, |_| {});
    }
}

/// The Host is gone: the page is the person's alone again.
pub(super) fn release(page: &Rc<Page>) {
    lock(page, false);
    if let Some(native) = page.native() {
        detach_sessions(&native);
        native.staging.take();
        for (_, download) in native.downloads.take() {
            let _ = unsafe { download.operation.Cancel() };
        }
    }
}

/// A disabled window takes no mouse or keyboard input, while DevTools input still arrives.
pub(super) fn lock(page: &Rc<Page>, locked: bool) {
    page.locked.set(locked);
    let Some(native) = page.native() else { return };
    if locked && native.focused.get() {
        let _ = native.view.focus_parent();
    }
    unsafe {
        windows_sys::Win32::UI::Input::KeyboardAndMouse::EnableWindow(
            native.view.hwnd().0,
            i32::from(!locked),
        );
    }
}

/// Puts the view where the panel wants it, or outside the window.
pub(super) fn place(page: &Rc<Page>) -> Result<(), String> {
    let Some(native) = page.native() else {
        return Ok(());
    };
    let shown = page.bounds.get().is_some();
    if !shown && native.focused.get() {
        let _ = native.view.focus_parent();
    }
    if shown {
        native.asleep.set(false);
    }
    native
        .view
        .set_bounds(page.rect())
        .and_then(|()| native.view.set_visible(!native.asleep.get()))
        .map_err(|_| FAILED)?;
    if native.identity.borrow().is_some() {
        let mut viewport = native.viewport(page);
        viewport["type"] = "viewport".into();
        send(page, viewport.to_string());
        send(page, json!({"type": "shown", "shown": shown}).to_string());
    }
    Ok(())
}

pub(super) fn watched(page: &Page) -> bool {
    page.link.borrow().is_some()
}

/// Stops painting a hidden page that no agent used lately.
pub(super) fn rest(page: &Rc<Page>) {
    let Some(native) = page.native() else { return };
    if !native.asleep.get()
        && native.used.get().elapsed() > AWAKE
        && native.casting.borrow().is_empty()
        && native.view.set_visible(false).is_ok()
    {
        native.asleep.set(true);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stopped_load_is_not_a_failure() {
        for stopped in [
            COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED,
            COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_ABORTED,
        ] {
            assert_eq!(load_failure(stopped, 0), None);
        }
        // The server's own 404 page is shown like any other page.
        assert_eq!(
            load_failure(COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN, 404),
            None
        );
        assert_eq!(
            load_failure(COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT, 0),
            Some("cannot-connect")
        );
        assert_eq!(
            load_failure(COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN, 0),
            Some("load")
        );
    }
}
